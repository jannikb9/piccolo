//! `piccolo://` links, which other apps open to show code in Piccolo.
//!
//! `piccolo://pull?url=<GitHub pull request URL, URL-encoded>` shows a pull request's code: the
//! repository is found among the ones added to Piccolo by its GitHub remote, the pull request's
//! branch is fetched and checked out in a worktree (or the worktree that has it already is used),
//! and the UI selects that worktree. Nothing is pushed or committed.
//!
//! Links reach the running app (`tauri-plugin-single-instance` stops a second one starting) and
//! wait in [`PendingLinks`] until the UI takes them, since one that launches the app arrives
//! before the UI listens. The UI then calls [`open_pull`], so it can show progress and errors.

use crate::git::{self, Result};
use crate::pulls;
use crate::repos::{blocking, Repos};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_deep_link::DeepLinkExt;

/// Tells the UI that links are waiting in [`PendingLinks`].
const LINKS_RECEIVED: &str = "links-received";

/// A pull request on GitHub, as `https://github.com/<owner>/<repo>/pull/<number>`.
#[derive(Debug, Clone, PartialEq)]
pub struct PullLink {
    pub owner: String,
    pub repo: String,
    pub number: u64,
}

impl PullLink {
    /// `<owner>/<repo>`.
    pub fn slug(&self) -> String {
        format!("{}/{}", self.owner, self.repo)
    }

    pub fn url(&self) -> String {
        format!("https://github.com/{}/pull/{}", self.slug(), self.number)
    }
}

/// The pull request a `piccolo://pull?url=…` link points at; `None` for any other link.
pub fn parse_link(link: &str) -> Option<PullLink> {
    let link = Url::parse(link).ok()?;
    if link.scheme() != "piccolo" || link.host_str() != Some("pull") || !matches!(link.path(), "" | "/") {
        return None;
    }
    let (_, url) = link.query_pairs().find(|(key, _)| key == "url")?;
    parse_pull_url(&url)
}

/// `https://github.com/<owner>/<repo>/pull/<number>` (a trailing slash, query or fragment is
/// fine); `None` for anything else.
pub fn parse_pull_url(url: &str) -> Option<PullLink> {
    let url = Url::parse(url).ok()?;
    if url.scheme() != "https" || url.host_str() != Some("github.com") || url.port().is_some() || !url.username().is_empty() {
        return None;
    }
    let path = url.path().strip_suffix('/').unwrap_or(url.path());
    let [owner, repo, "pull", number] = path.strip_prefix('/')?.split('/').collect::<Vec<_>>()[..] else { return None };
    // Digits only: `parse` would take "+1".
    if !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let number: u64 = number.parse().ok().filter(|n| *n > 0)?;
    (is_name(owner) && is_name(repo)).then(|| PullLink { owner: owner.into(), repo: repo.into(), number })
}

/// What GitHub allows in owner and repository names. They end up in `gh` arguments, so nothing
/// that could read as an option.
fn is_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(['-', '.'])
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// The `<owner>/<repo>` of a GitHub remote URL, lowercase as GitHub ignores case: HTTPS
/// (`https://github.com/o/r.git`), `ssh://git@github.com/o/r.git` or `git@github.com:o/r.git`.
/// SSH remotes may use a host alias from `~/.ssh/config` (`git@github-work:o/r.git`), so their
/// host isn't checked.
pub fn github_slug(remote: &str) -> Option<String> {
    let remote = remote.trim();
    let path = if let Some((scheme, rest)) = remote.split_once("://") {
        let (host, path) = rest.split_once('/')?;
        let host = host.rsplit('@').next()?.split(':').next()?.to_ascii_lowercase();
        match scheme {
            "ssh" | "git+ssh" => path,
            "https" | "http" | "git" if host == "github.com" || host == "www.github.com" => path,
            _ => return None,
        }
    } else {
        // scp-like: `[user@]host:path`, where the host has no slash.
        let (host, path) = remote.split_once(':')?;
        if host.is_empty() || host.contains('/') {
            return None;
        }
        path
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let [owner, repo] = path.split('/').collect::<Vec<_>>()[..] else { return None };
    (is_name(owner) && is_name(repo)).then(|| format!("{owner}/{repo}").to_ascii_lowercase())
}

/// The remotes in `git config --get-regexp '^remote\..*\.url$'` output, as (name, URL).
fn parse_remote_urls(out: &str) -> Vec<(String, String)> {
    out.lines()
        .filter_map(|line| {
            let (key, url) = line.split_once(' ')?;
            let name = key.strip_prefix("remote.")?.strip_suffix(".url")?;
            Some((name.to_string(), url.to_string()))
        })
        .collect()
}

/// The added repository (its path) with a remote on GitHub's repository `slug` ("owner/name"),
/// and that remote's name.
///
/// A repository renamed or moved on GitHub keeps working under its old name, so a clone's remote
/// may still have that one. Without a remote on `slug`, `current_slug` says what the remotes'
/// repositories are called now.
fn find_repo(
    paths: &[String],
    slug: &str,
    current_slug: impl Fn(&Path, &str) -> Result<Option<String>>,
) -> Result<Option<(String, String)>> {
    let mut remotes = Vec::new();
    for path in paths {
        let Ok(out) = git::git(Path::new(path), &["config", "--get-regexp", r"^remote\..*\.url$"]) else { continue };
        for (remote, url) in parse_remote_urls(&out) {
            if let Some(remote_slug) = github_slug(&url) {
                remotes.push((path, remote, remote_slug));
            }
        }
    }
    let found = |(path, remote, _): &(&String, String, String)| Some((path.to_string(), remote.clone()));
    if let Some(named) = remotes.iter().find(|(_, _, s)| s.eq_ignore_ascii_case(slug)) {
        return Ok(found(named));
    }
    for renamed in &remotes {
        if current_slug(Path::new(renamed.0), &renamed.2)?.is_some_and(|s| s.eq_ignore_ascii_case(slug)) {
            return Ok(found(renamed));
        }
    }
    Ok(None)
}

/// What GitHub calls the repository `slug` now, which differs once it was renamed or moved; `None`
/// when it can't be read there (or without `gh`). Asked once per repository while the app runs.
/// An error, e.g. while offline, means it isn't known.
fn github_current_slug(cwd: &Path, slug: &str) -> Result<Option<String>> {
    static KNOWN: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
    // Held while asking, so lookups at the same time don't ask the same.
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(current) = known.get(slug) {
        return Ok(Some(current.clone()));
    }
    // `gh` follows GitHub's redirect from the old name.
    match pulls::gh(cwd, &["api", "--hostname", "github.com", &format!("repos/{slug}"), "--jq", ".full_name"]) {
        Ok(Some(out)) => {
            let current = out.trim().to_string();
            known.insert(slug.to_string(), current.clone());
            Ok(Some(current))
        }
        Ok(None) => Ok(None),
        // Deleted, or not for this account.
        Err(e) if e.contains("(HTTP 403)") || e.contains("(HTTP 404)") => Ok(None),
        Err(e) => Err(format!("Couldn't look up {slug} on GitHub: {e}")),
    }
}

/// [`find_repo`], asking GitHub about renamed repositories.
pub fn find_known_repo(paths: &[String], slug: &str) -> Result<Option<(String, String)>> {
    find_repo(paths, slug, github_current_slug)
}

/// The GitHub repository of the clone at `repo`: its `origin`'s, else its first GitHub remote's.
pub fn repo_slug(repo: &Path) -> Option<String> {
    let out = git::git(repo, &["config", "--get-regexp", r"^remote\..*\.url$"]).ok()?;
    let mut remotes = parse_remote_urls(&out);
    remotes.sort_by_key(|(name, _)| name != "origin");
    remotes.iter().find_map(|(_, url)| github_slug(url))
}

/// The path of the known repository (see `repos::known_paths`) whose remote is GitHub's repository `slug` ("owner/name"), so
/// a pull request listed from GitHub can be shown in the worktree with its branch.
#[tauri::command]
pub async fn github_repo_path(repos: State<'_, Repos>, slug: String) -> Result<Option<String>> {
    let added = repos.paths();
    blocking(move || Ok(find_repo(&crate::repos::known_paths(&added), &slug, github_current_slug)?.map(|(path, _)| path))).await
}

/// Links that arrived and the UI hasn't taken yet.
#[derive(Default)]
pub struct PendingLinks(Mutex<Vec<String>>);

/// Starts listening for links. Pull request links are kept for the UI and the window comes to the
/// front; any other link is ignored.
pub fn listen(app: &tauri::App) {
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| received(&handle, event.urls()));
    // On Windows and Linux, a link that launched the app is in its arguments instead.
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        received(app.handle(), urls);
    }
}

fn received(app: &AppHandle, urls: Vec<Url>) {
    let links: Vec<String> = urls.iter().filter_map(|url| parse_link(url.as_str())).map(|link| link.url()).collect();
    if links.is_empty() {
        return;
    }
    app.state::<PendingLinks>().0.lock().unwrap().extend(links);
    let _ = app.emit(LINKS_RECEIVED, ());
    show_window(app);
}

/// Brings the main window to the front, e.g. when the app is opened again while running.
pub fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The pull request URLs from links that arrived since the last call, oldest first.
#[tauri::command]
pub fn take_pull_links(pending: State<'_, PendingLinks>) -> Vec<String> {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenedPull {
    /// The worktree with the pull request's branch; its path is its id.
    Worktree { path: String },
    /// None of the added repositories has the pull request's repository (`<owner>/<repo>`) as a remote.
    MissingRepo { repo: String },
}

/// The pull request's branch, from `gh pr view --json headRefName,isCrossRepository`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Head {
    head_ref_name: String,
    /// From a fork, so its branch isn't on the repository's remote.
    is_cross_repository: bool,
}

impl Head {
    /// The local branch the pull request is checked out as.
    pub fn branch(&self, number: u64) -> String {
        if self.is_cross_repository { format!("pr/{number}") } else { self.head_ref_name.clone() }
    }
}

/// Asks GitHub for the branch of pull request `number` of `slug`, from the clone at `repo`.
pub fn pull_head(repo: &Path, slug: &str, number: u64) -> Result<Head> {
    let out = pulls::gh(repo, &["pr", "view", &number.to_string(), "--repo", slug, "--json", "headRefName,isCrossRepository"])?
        .ok_or("Opening pull requests needs the GitHub CLI (gh), signed in to GitHub")?;
    serde_json::from_str(&out).map_err(|e| format!("Unexpected answer from gh: {e}"))
}

/// Checks out the pull request at `url` (`https://github.com/<owner>/<repo>/pull/<number>`) in a
/// worktree of the known repository it belongs to, or finds the worktree that has it already.
///
/// A branch of the repository itself is fetched from its remote and checked out (see
/// [`git::add_worktree`]): pushing from it updates the pull request. A pull request from a fork
/// is fetched from GitHub's `refs/pull/<number>/head` into a local branch `pr/<number>` without
/// an upstream, so a push can't land on a branch nobody meant. No worktrunk hooks run on a branch
/// new to this clone.
#[tauri::command]
pub async fn open_pull(repos: State<'_, Repos>, url: String) -> Result<OpenedPull> {
    let link = parse_pull_url(&url).ok_or_else(|| format!("Not a GitHub pull request: {url}"))?;
    let added = repos.paths();
    blocking(move || {
        let Some((repo, remote)) = find_repo(&crate::repos::known_paths(&added), &link.slug(), github_current_slug)? else {
            return Ok(OpenedPull::MissingRepo { repo: link.slug() });
        };
        let head = pull_head(Path::new(&repo), &link.slug(), link.number)?;
        let branch = head.branch(link.number);
        let source = if head.is_cross_repository { format!("refs/pull/{}/head", link.number) } else { format!("refs/heads/{branch}") };
        let refspec = format!("+{source}:refs/remotes/{remote}/{branch}");
        let repo_path = Path::new(&repo);

        if let Some(existing) = git::list_worktrees(repo_path)?.into_iter().find(|e| e.branch.as_deref() == Some(&branch)) {
            // Only so the remote branch is current (e.g. for the unpushed count); the worktree stays as it is.
            let _ = git::fetch_ref(repo_path, &remote, &refspec);
            return Ok(OpenedPull::Worktree { path: existing.path });
        }
        git::fetch_ref(repo_path, &remote, &refspec)
            .map_err(|e| format!("Couldn't fetch {branch} of pull request #{}: {e}", link.number))?;
        let path = git::add_worktree(repo_path, &branch, &format!("{remote}/{branch}"))?;
        if head.is_cross_repository {
            let _ = git::git(repo_path, &["branch", "--unset-upstream", "--end-of-options", &branch]);
        }
        Ok(OpenedPull::Worktree { path })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pull(owner: &str, repo: &str, number: u64) -> Option<PullLink> {
        Some(PullLink { owner: owner.into(), repo: repo.into(), number })
    }

    #[test]
    fn parses_pull_links() {
        let link = "piccolo://pull?url=https%3A%2F%2Fgithub.com%2Facme%2Fbackend-services%2Fpull%2F4697";
        assert_eq!(parse_link(link), pull("acme", "backend-services", 4697));
        assert_eq!(parse_link(link).unwrap().url(), "https://github.com/acme/backend-services/pull/4697");
        // Unencoded works too, as does a trailing slash or a link to a comment.
        assert_eq!(parse_link("piccolo://pull/?url=https://github.com/o/r.js/pull/1/"), pull("o", "r.js", 1));
        assert_eq!(parse_link("piccolo://pull?x=1&url=https://github.com/o/r/pull/2%23issuecomment-3"), pull("o", "r", 2));

        for link in [
            "piccolo://pulls?url=https://github.com/o/r/pull/1",
            "piccolo://pull/x?url=https://github.com/o/r/pull/1",
            "piccolo://pull",
            "other://pull?url=https://github.com/o/r/pull/1",
            "not a url",
        ] {
            assert_eq!(parse_link(link), None, "{link}");
        }
    }

    #[test]
    fn accepts_only_github_pull_request_urls() {
        assert_eq!(parse_pull_url("https://GitHub.com/o/r/pull/7"), pull("o", "r", 7));
        for url in [
            "http://github.com/o/r/pull/1",
            "https://gitlab.com/o/r/pull/1",
            "https://github.com.evil.dev/o/r/pull/1",
            "https://user@github.com/o/r/pull/1",
            "https://github.com:8443/o/r/pull/1",
            "https://github.com/o/r/issues/1",
            "https://github.com/o/r/pull/1/files",
            "https://github.com/o/r/pull/0",
            "https://github.com/o/r/pull/+1",
            "https://github.com/o/r/pull/x",
            "https://github.com/-o/r/pull/1",
            "https://github.com/o/r%20x/pull/1",
            "https://github.com/o/pull/1",
        ] {
            assert_eq!(parse_pull_url(url), None, "{url}");
        }
    }

    #[test]
    fn reads_github_remotes() {
        for remote in [
            "git@github.com:acme/backend-services.git",
            "git@github-work:acme/backend-services.git",
            "https://github.com/acme/backend-services",
            "https://github.com/Acme/Backend-Services.git/",
            "https://token@github.com/acme/backend-services.git",
            "ssh://git@github.com/acme/backend-services.git",
            "ssh://git@github.com:22/acme/backend-services",
        ] {
            assert_eq!(github_slug(remote).as_deref(), Some("acme/backend-services"), "{remote}");
        }
        for remote in [
            "https://gitlab.com/acme/backend-services.git",
            "/Users/me/clones/backend-services",
            "../backend-services",
            "git@github.com:acme/backend-services/extra.git",
        ] {
            assert_eq!(github_slug(remote), None, "{remote}");
        }
    }

    #[test]
    fn parses_remote_urls() {
        let out = "remote.origin.url git@github.com:o/r.git\nremote.my.fork.url https://github.com/me/r\n";
        assert_eq!(
            parse_remote_urls(out),
            [("origin".to_string(), "git@github.com:o/r.git".to_string()), ("my.fork".into(), "https://github.com/me/r".into())]
        );
    }

    #[test]
    fn finds_the_repository_by_its_remote() {
        let dir = std::env::temp_dir().join(format!("piccolo-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = |name: &str, remotes: &[(&str, &str)]| {
            let path = dir.join(name);
            std::fs::create_dir_all(&path).unwrap();
            git::git(&path, &["init", "--quiet"]).unwrap();
            for (remote, url) in remotes {
                git::git(&path, &["remote", "add", remote, url]).unwrap();
            }
            path.to_string_lossy().into_owned()
        };
        let paths = [
            repo("other", &[("origin", "git@github.com:o/other.git")]),
            repo("clone", &[("origin", "git@github.com:me/r.git"), ("upstream", "https://github.com/O/R")]),
        ];
        let found = |path: &String, remote: &str| Ok(Some((path.clone(), remote.to_string())));
        // A remote with the name is found without asking GitHub.
        assert_eq!(find_repo(&paths, "o/r", |_, _| panic!("asked")), found(&paths[1], "upstream"));
        // `o/other` was renamed to `o/New`, which its clone's remote doesn't say.
        let renamed = |_: &Path, slug: &str| Ok(Some(if slug == "o/other" { "o/New" } else { slug }.to_string()));
        assert_eq!(find_repo(&paths, "o/new", renamed), found(&paths[0], "origin"));
        assert_eq!(find_repo(&paths, "x/r", renamed), Ok(None));
        assert_eq!(find_repo(&paths, "x/r", |_, _| Ok(None)), Ok(None));
        assert!(find_repo(&paths, "x/r", |_, _| Err("offline".into())).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
