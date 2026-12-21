//! Thin wrapper around the `git` CLI. Shelling out (rather than using libgit2) keeps behaviour
//! identical to the user's terminal: same config, attributes, hooks-free reads, and worktree semantics.

use crate::context::{self, Keep};
use crate::imports;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::UNIX_EPOCH;

pub type Result<T> = std::result::Result<T, String>;

/// How many of [`git`]'s commands run at once. Reading every worktree of every repository starts
/// many at a time, each with its pipes and the files it reads: without a cap they could use up
/// the app's open files, and commands then fail to start.
const MAX_RUNNING: usize = 8;

static RUNNING: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());

/// Waits for one of the [`MAX_RUNNING`] places, and gives it back when dropped.
struct Place;

impl Place {
    fn take() -> Self {
        let (count, freed) = &RUNNING;
        let mut running = freed.wait_while(count.lock().unwrap(), |n| *n >= MAX_RUNNING).unwrap();
        *running += 1;
        Place
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let (count, freed) = &RUNNING;
        *count.lock().unwrap() -= 1;
        freed.notify_one();
    }
}

pub fn git(cwd: &Path, args: &[&str]) -> Result<String> {
    let _place = Place::take();
    let out = Command::new("git")
        .current_dir(cwd)
        .args(["-c", "core.quotePath=false"])
        .args(args)
        // Read-only commands like `status` otherwise refresh the index and take its lock,
        // which can make an agent's concurrent `git commit` in the same worktree fail.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("git {}: {}", args.join(" "), stderr.trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

// ---------------------------------------------------------------------------------------------
// Worktrees

#[derive(Debug, Clone, PartialEq)]
pub struct WorktreeEntry {
    pub path: String,
    pub head: String,
    /// Short branch name; `None` when HEAD is detached.
    pub branch: Option<String>,
    pub bare: bool,
    /// Registered but its directory is gone (`git worktree prune` would remove it).
    pub prunable: bool,
}

/// All worktrees of the repository containing `path`. The first entry is always the main worktree.
pub fn list_worktrees(path: &Path) -> Result<Vec<WorktreeEntry>> {
    Ok(parse_worktree_list(&git(path, &["worktree", "list", "--porcelain", "-z"])?))
}

fn parse_worktree_list(out: &str) -> Vec<WorktreeEntry> {
    let mut entries = Vec::new();
    let mut current: Option<WorktreeEntry> = None;
    for token in out.split('\0') {
        if token.is_empty() {
            entries.extend(current.take());
            continue;
        }
        let (key, value) = token.split_once(' ').unwrap_or((token, ""));
        if key == "worktree" {
            entries.extend(current.take());
            current = Some(WorktreeEntry {
                path: value.to_string(),
                head: String::new(),
                branch: None,
                bare: false,
                prunable: false,
            });
            continue;
        }
        let Some(entry) = current.as_mut() else { continue };
        match key {
            "HEAD" => entry.head = value.to_string(),
            "branch" => entry.branch = Some(value.strip_prefix("refs/heads/").unwrap_or(value).to_string()),
            "bare" => entry.bare = true,
            "prunable" => entry.prunable = true,
            _ => {}
        }
    }
    entries.extend(current);
    entries
}

/// Fetches one `refspec` (`+<source>:<destination>`) from `remote`.
pub fn fetch_ref(repo: &Path, remote: &str, refspec: &str) -> Result<()> {
    remote_git(repo, &["fetch", "--quiet", "--end-of-options", remote, refspec])
}

/// Pushes the worktree's branch. One that isn't on the remote yet goes to a branch of the same
/// name there, which becomes its upstream; otherwise `git push`, so the user's push config applies.
pub fn push(wt: &Path) -> Result<()> {
    let branch = git(wt, &["symbolic-ref", "--quiet", "--short", "HEAD"]).map_err(|_| "HEAD is detached".to_string())?;
    if unpushed(wt).is_some() {
        return remote_git(wt, &["push", "--quiet"]);
    }
    let remote = push_remote(wt, branch.trim()).ok_or("The repository has no remote to push to")?;
    remote_git(wt, &["push", "--quiet", "--set-upstream", "--end-of-options", &remote, "HEAD"])
}

/// How many commits the worktree's branch has that its remote branch doesn't; `None` while the
/// branch isn't on the remote (never pushed, or deleted there) or HEAD is detached.
pub fn unpushed(wt: &Path) -> Option<u32> {
    git(wt, &["rev-list", "--count", "@{push}..HEAD"]).ok()?.trim().parse().ok()
}

/// What a repository's branches are at, from one `git for-each-ref`.
#[derive(Debug, Default)]
pub struct Branches {
    /// Each local branch's commit, by short name.
    pub tips: HashMap<String, String>,
    /// Each local branch's commits that its push destination doesn't have, as [`unpushed`] counts
    /// them: `None` while the branch isn't on the remote.
    pub unpushed: HashMap<String, Option<u32>>,
    /// The commit of `base`, the ref asked for besides the branches.
    pub base_head: Option<String>,
}

/// The repository's local branches, and the commit of `base` (a branch name such as `main` or
/// `origin/main`).
pub fn branches(repo: &Path, base: Option<&str>) -> Result<Branches> {
    let base_ref = base.map(|b| match b.strip_prefix("origin/") {
        Some(_) => format!("refs/remotes/{b}"),
        None => format!("refs/heads/{b}"),
    });
    let mut args = vec!["for-each-ref", "--format=%(refname)%00%(objectname)%00%(push)%00%(push:track,nobracket)", "refs/heads/"];
    args.extend(base_ref.as_deref());
    Ok(parse_branches(&git(repo, &args)?, base_ref.as_deref()))
}

fn parse_branches(out: &str, base_ref: Option<&str>) -> Branches {
    let mut branches = Branches::default();
    for line in out.lines() {
        let [name, sha, push, track] = line.splitn(4, '\0').collect::<Vec<_>>()[..] else { continue };
        if Some(name) == base_ref {
            branches.base_head = Some(sha.to_string());
        }
        let Some(short) = name.strip_prefix("refs/heads/") else { continue };
        branches.tips.insert(short.to_string(), sha.to_string());
        // No push destination, or it's gone from the remote: `@{push}` doesn't resolve.
        let ahead = (!push.is_empty() && !track.contains("gone")).then(|| {
            track.split(", ").find_map(|part| part.strip_prefix("ahead ")?.parse().ok()).unwrap_or(0)
        });
        branches.unpushed.insert(short.to_string(), ahead);
    }
    branches
}

/// Where `branch` is pushed to, as git would pick it, else `origin` or the only remote.
fn push_remote(wt: &Path, branch: &str) -> Option<String> {
    let config = |key: &str| git(wt, &["config", "--get", key]).ok().map(|s| s.trim().to_string());
    // `branch.<name>.remote` is "." for a branch tracking another local branch.
    let configured = [format!("branch.{branch}.pushRemote"), "remote.pushDefault".into(), format!("branch.{branch}.remote")]
        .iter()
        .find_map(|key| config(key).filter(|r| r != "."));
    configured.or_else(|| {
        let remotes = git(wt, &["remote"]).ok()?;
        let remotes: Vec<&str> = remotes.lines().collect();
        match remotes.as_slice() {
            [only] => Some(only.to_string()),
            _ => remotes.contains(&"origin").then(|| "origin".to_string()),
        }
    })
}

/// Runs a git command that talks to a remote.
fn remote_git(cwd: &Path, args: &[&str]) -> Result<()> {
    let out = Command::new("git")
        .current_dir(cwd)
        .args(args)
        // Credential helpers (e.g. `gh`) and hooks live on the user's PATH; never wait for a password prompt.
        .env("PATH", user_path())
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

/// Checks out the repository's default branch in `wt`, e.g. the main worktree once its branch is
/// merged, and returns its name. The local branch is created from the remote one if needed, and
/// brought up to date with it when that's a fast-forward (after fetching it; offline, from what
/// was fetched before). Refuses while there are uncommitted changes, which would come along.
pub fn switch_to_default(wt: &Path) -> Result<String> {
    let base = default_branch(wt).ok_or("No main or master branch found")?;
    if worktree_status(wt)?.dirty {
        return Err("Commit or stash the uncommitted changes first.".into());
    }
    let remote = base.strip_prefix("origin/");
    let name = remote.unwrap_or(&base).to_string();
    if remote.is_some() {
        let _ = remote_git(wt, &["fetch", "--quiet", "origin", "--end-of-options", &name]);
    }
    // Through `remote_git`: checking out runs the user's hooks, which need their PATH.
    if git(wt, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{name}")]).is_ok() {
        remote_git(wt, &["switch", "--quiet", "--end-of-options", &name])?;
        if remote.is_some() {
            // A local branch that went its own way stays as it is.
            let _ = remote_git(wt, &["merge", "--ff-only", "--quiet", "--end-of-options", &base]);
        }
    } else {
        remote_git(wt, &["switch", "--quiet", "--create", &name, "--track", "--end-of-options", &base])?;
    }
    Ok(name)
}

/// Checks out `branch` in a new worktree (or finds the one it's already checked out in) and
/// returns the worktree's path. A branch that only exists on a remote gets a local branch
/// tracking `remote_ref`.
///
/// Uses worktrunk's `wt switch` when it's installed, so the worktree lands where the user's other
/// worktrees do and the project's approved hooks run (e.g. installing dependencies). Hooks that
/// still need approval are skipped: the app can't ask. A branch new to this clone skips them all:
/// the hooks would run in its worktree, on its code (`package.json` scripts, `build.rs`…), which is
/// someone else's until reviewed. Without worktrunk, `git worktree add` into
/// `<repo>.<branch>` next to the repository, like worktrunk's default.
pub fn add_worktree(repo: &Path, branch: &str, remote_ref: &str) -> Result<String> {
    // Git refuses such branch names; one from elsewhere would be read as an option.
    if branch.starts_with('-') || remote_ref.starts_with('-') {
        return Err(format!("not a branch: {branch}"));
    }
    match crate::worktrunk::find() {
        Some(wt) => {
            let switch = |extra: &[&str]| run_worktrunk(&wt, repo, &[&["switch", branch, "--no-cd"], extra].concat());
            if !has_local_branch(repo, branch) {
                switch(&["--no-hooks"])?;
            } else if let Err(e) = switch(&[]) {
                if !e.contains("approval") {
                    return Err(e);
                }
                switch(&["--no-hooks"])?;
            }
        }
        None => git_add_worktree(repo, branch, remote_ref)?,
    }
    // Paths as `git worktree list` spells them, which the sidebar uses as ids.
    list_worktrees(repo)?
        .into_iter()
        .find(|e| e.branch.as_deref() == Some(branch))
        .map(|e| e.path)
        .ok_or_else(|| format!("{branch} wasn't checked out"))
}

fn has_local_branch(repo: &Path, branch: &str) -> bool {
    git(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok()
}

fn git_add_worktree(repo: &Path, branch: &str, remote_ref: &str) -> Result<()> {
    if list_worktrees(repo)?.iter().any(|e| e.branch.as_deref() == Some(branch)) {
        return Ok(());
    }
    let name = repo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let path = repo.with_file_name(format!("{name}.{}", branch.replace('/', "-")));
    let path = path_str(&path)?;
    if has_local_branch(repo, branch) {
        git(repo, &["worktree", "add", "--quiet", "--end-of-options", path, branch])?;
    } else {
        git(repo, &["worktree", "add", "--quiet", "--track", "-b", branch, "--end-of-options", path, remote_ref])?;
    }
    Ok(())
}

/// The branch reviews are compared against: the remote's default branch if known, else
/// `main`/`master`. Prefers `origin/<name>` since local branches go stale unless pulled, which
/// would show teammates' merged commits as part of the review; falls back to the local branch.
/// [`default_branch`], worked out once per repository while the app runs: it's asked on every
/// reading of the repositories and every lookup of their pull requests, and almost never changes.
/// Not kept while there's none (a repository not fetched yet).
pub fn known_default_branch(repo: &Path) -> Option<String> {
    static KNOWN: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    if let Some(branch) = known.lock().unwrap().get(repo) {
        return Some(branch.clone());
    }
    let branch = default_branch(repo)?;
    known.lock().unwrap().insert(repo.to_path_buf(), branch.clone());
    Some(branch)
}

pub fn default_branch(repo: &Path) -> Option<String> {
    let remote_head = git(repo, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
        .ok()
        .and_then(|s| s.trim().strip_prefix("origin/").map(str::to_string));
    let candidates: Vec<String> = remote_head
        .into_iter()
        .chain(["main".to_string(), "master".to_string()])
        .collect();

    let exists = |r: &str| git(repo, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]).is_ok();
    for name in &candidates {
        let remote = format!("origin/{name}");
        if exists(&format!("refs/remotes/{remote}")) {
            return Some(remote);
        }
    }
    candidates.into_iter().find(|name| exists(&format!("refs/heads/{name}")))
}

// ---------------------------------------------------------------------------------------------
// Status

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStatus {
    pub dirty: bool,
    /// Last time anything in the worktree changed (files or git state), epoch ms.
    pub updated_at: u64,
}

pub fn worktree_status(wt: &Path) -> Result<WorktreeStatus> {
    Ok(status_of(wt, &changed_paths(wt)?))
}

/// The worktree's files with uncommitted changes, untracked ones included: the slow part of its
/// status, which [`status_of`] completes without running git.
pub fn changed_paths(wt: &Path) -> Result<Vec<String>> {
    Ok(parse_status_paths(&git(wt, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])?))
}

/// The worktree's status, given its [`changed_paths`].
pub fn status_of(wt: &Path, paths: &[String]) -> WorktreeStatus {
    let mut updated_at = git_activity_time(wt);
    for path in paths {
        updated_at = updated_at.max(mtime_ms(&wt.join(path)));
    }
    WorktreeStatus { dirty: !paths.is_empty(), updated_at }
}

fn parse_status_paths(out: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let mut tokens = out.split('\0');
    while let Some(entry) = tokens.next() {
        if entry.len() < 4 {
            continue;
        }
        let (code, path) = entry.split_at(3);
        paths.push(path.to_string());
        // Renames and copies are followed by a token holding the original path.
        if code.starts_with('R') || code.starts_with('C') {
            tokens.next();
        }
    }
    paths
}

/// Most recent change to the worktree's git state: checkouts, staging, commits.
fn git_activity_time(wt: &Path) -> u64 {
    let Some(git_dir) = resolve_git_dir(wt) else { return 0 };
    ["HEAD", "index", "logs/HEAD"]
        .iter()
        .map(|f| mtime_ms(&git_dir.join(f)))
        .max()
        .unwrap_or(0)
}

/// `<wt>/.git` is a directory for the main worktree and a `gitdir: <path>` file for linked ones.
fn resolve_git_dir(wt: &Path) -> Option<PathBuf> {
    let dot_git = wt.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    let contents = fs::read_to_string(&dot_git).ok()?;
    let dir = Path::new(contents.trim().strip_prefix("gitdir:")?.trim());
    Some(if dir.is_absolute() { dir.to_path_buf() } else { wt.join(dir) })
}

fn mtime_ms(path: &Path) -> u64 {
    fs::symlink_metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

/// The directory git keeps shared state in (`.git` of the main worktree).
pub fn common_git_dir(repo: &Path) -> Result<PathBuf> {
    let out = git(repo, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    Ok(PathBuf::from(out.trim()))
}

// ---------------------------------------------------------------------------------------------
// Diffs

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    /// Everything since the branch forked from base, including uncommitted work.
    All,
    Committed,
    Uncommitted,
    /// What one commit changed, compared with its (first) parent. Sent as `{ "commit": "<sha>" }`.
    Commit(String),
    /// What the commits since the given one changed, such as those an agent made after it was asked
    /// to address comments. Sent as `{ "since": "<sha>" }`.
    Since(String),
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum FileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
    /// Marked `linguist-generated` in `.gitattributes`.
    pub generated: bool,
}

pub fn merge_base(wt: &Path, base: &str) -> Result<String> {
    Ok(git(wt, &["merge-base", "--end-of-options", base, "HEAD"])?.trim().to_string())
}

/// Whether HEAD's changes are already in `base`, however they got there: merged, squash-merged or
/// rebased. Merging HEAD into `base` would then leave `base` as it is. Changesets don't count:
/// releasing consumes them on `base` after the merge, so merging again would bring them back.
/// A branch without commits of its own is new, not merged.
pub fn is_merged(wt: &Path, base: &str) -> bool {
    let Ok(own) = git(wt, &["rev-list", "--max-count=1", "--end-of-options", &format!("{base}..HEAD")]) else { return false };
    if own.trim().is_empty() {
        return false;
    }
    // Exits non-zero when the merge conflicts, which means the branch has something new.
    let Ok(out) = git(wt, &["merge-tree", "--write-tree", "--end-of-options", base, "HEAD"]) else { return false };
    let tree = out.lines().next().unwrap_or_default().trim();
    git(wt, &["diff", "--quiet", "--end-of-options", base, tree, "--", ".", ":(exclude).changeset"]).is_ok()
}

/// Deletes a linked worktree. `force` also discards uncommitted changes; `repo` is any other
/// worktree of the same repository.
///
/// Uses worktrunk's `wt remove` when it's installed: it moves the folder aside and deletes it in
/// the background (a checkout with `node_modules` takes a while to delete), and deletes the branch
/// too once it's merged. Otherwise `git worktree remove`, which deletes before returning and
/// keeps the branch.
pub fn remove_worktree(repo: &Path, path: &str, force: bool) -> Result<()> {
    let Some(wt) = crate::worktrunk::find() else { return git_remove_worktree(repo, path, force) };
    let mut args = vec!["remove"];
    if force {
        args.push("--force");
    }
    args.push(path);
    run_worktrunk(&wt, repo, &args)
}

fn run_worktrunk(wt: &Path, repo: &Path, args: &[&str]) -> Result<()> {
    let out = Command::new(wt)
        .args(["-C", path_str(repo)?])
        .args(args)
        .env("PATH", user_path())
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("failed to run wt: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { stderr });
    }
    Ok(())
}

/// Apps started from the Dock get a minimal PATH; hooks and credential helpers need the user's tools.
fn user_path() -> String {
    format!("/opt/homebrew/bin:/usr/local/bin:{}", std::env::var("PATH").unwrap_or_default())
}

fn path_str(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| format!("not a UTF-8 path: {}", path.display()))
}

fn git_remove_worktree(repo: &Path, path: &str, force: bool) -> Result<()> {
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(path);
    git(repo, &args).map(drop)
}

/// A commit on the branch under review.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub author: String,
    /// Commit date, epoch ms.
    pub time: u64,
}

/// Commits on HEAD that aren't in `base`, newest first. Without a base there are none to list.
pub fn commits(wt: &Path, base: Option<&str>) -> Result<Vec<Commit>> {
    let Some(base) = base else { return Ok(Vec::new()) };
    let out = git(wt, &["log", "-z", "--max-count=500", "--format=%H%x00%h%x00%an%x00%ct%x00%s", "--end-of-options", &format!("{base}..HEAD"), "--"])?;
    Ok(parse_commits(&out))
}

fn parse_commits(out: &str) -> Vec<Commit> {
    // `-z` ends each commit with a NUL, so the fields of every commit are five NUL-separated tokens.
    let tokens: Vec<&str> = out.split('\0').collect();
    tokens
        .chunks_exact(5)
        .filter_map(|c| {
            Some(Commit {
                sha: c[0].trim().to_string(),
                short_sha: c[1].to_string(),
                author: c[2].to_string(),
                time: c[3].parse::<u64>().ok()? * 1000,
                subject: c[4].to_string(),
            })
        })
        .collect()
}

/// The two sides being compared. `new == None` means the working tree (including untracked files).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRange {
    pub old_rev: String,
    pub new_rev: Option<String>,
}

impl DiffRange {
    /// Without a base, only uncommitted changes are compared.
    pub fn resolve(wt: &Path, base: Option<&str>, scope: &Scope) -> Result<Self> {
        if let Scope::Commit(rev) = scope {
            return Self::of_commit(wt, rev);
        }
        let head = git(wt, &["rev-parse", "HEAD"])?.trim().to_string();
        if let Scope::Since(rev) = scope {
            let since = git(wt, &["rev-parse", "--verify", "--end-of-options", &format!("{rev}^{{commit}}")])?;
            return Ok(Self { old_rev: since.trim().to_string(), new_rev: Some(head) });
        }
        let fork_point = match base {
            Some(base) => merge_base(wt, base)?,
            None => head.clone(),
        };
        Ok(match scope {
            Scope::All => Self { old_rev: fork_point, new_rev: None },
            Scope::Committed => Self { old_rev: fork_point, new_rev: Some(head) },
            Scope::Uncommitted => Self { old_rev: head, new_rev: None },
            Scope::Commit(_) | Scope::Since(_) => unreachable!(),
        })
    }

    /// One commit against its first parent; a root commit against the empty tree.
    fn of_commit(wt: &Path, rev: &str) -> Result<Self> {
        let sha = git(wt, &["rev-parse", "--verify", "--end-of-options", &format!("{rev}^{{commit}}")])?.trim().to_string();
        let parent = match git(wt, &["rev-parse", "--verify", "--quiet", &format!("{sha}^")]) {
            Ok(parent) => parent.trim().to_string(),
            Err(_) => git(wt, &["hash-object", "-t", "tree", "/dev/null"])?.trim().to_string(),
        };
        Ok(Self { old_rev: parent, new_rev: Some(sha) })
    }

    fn args(&self) -> Vec<&str> {
        std::iter::once(self.old_rev.as_str()).chain(self.new_rev.as_deref()).collect()
    }

    fn includes_untracked(&self) -> bool {
        self.new_rev.is_none()
    }
}

/// Changes the reviewer chose to leave out of the diff.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOptions {
    pub ignore_whitespace: bool,
    /// Leave out hunks that only change import statements.
    pub hide_imports: bool,
}

fn diff_flags(ignore_whitespace: bool) -> Vec<&'static str> {
    let mut flags = vec!["diff", "-M", "--no-ext-diff", "--no-color"];
    if ignore_whitespace {
        flags.push("--ignore-all-space");
    }
    flags
}

/// Files changed in the worktree relative to where it forked from `base`.
pub fn changed_files(wt: &Path, base: Option<&str>, scope: Scope, options: DiffOptions) -> Result<Vec<ChangedFile>> {
    let range = DiffRange::resolve(wt, base, &scope)?;
    let diff = |format: &str| {
        let mut args = diff_flags(options.ignore_whitespace);
        args.extend(["-z", format]);
        args.extend(range.args());
        args.push("--");
        git(wt, &args)
    };

    let counts = parse_numstat(&diff("--numstat")?);
    let mut files: Vec<ChangedFile> = parse_name_status(&diff("--name-status")?)
        .into_iter()
        .map(|(path, status, old_path)| {
            let (additions, deletions, binary) = counts.get(&path).copied().unwrap_or_default();
            ChangedFile { path, old_path, status, additions, deletions, binary, generated: false }
        })
        // Files whose only changes were whitespace have no lines left.
        .filter(|f| {
            !options.ignore_whitespace
                || f.binary
                || f.additions + f.deletions > 0
                || f.status != FileStatus::Modified
        })
        .collect();

    if range.includes_untracked() {
        for path in untracked_files(wt)? {
            let (additions, binary) = count_lines(&wt.join(&path));
            files.push(ChangedFile {
                path,
                old_path: None,
                status: FileStatus::Added,
                additions,
                deletions: 0,
                binary,
                generated: false,
            });
        }
    }

    let generated = generated_paths(wt, files.iter().map(|f| f.path.as_str()))?;
    for file in &mut files {
        file.generated = generated.contains(&file.path);
    }
    Ok(files)
}

fn untracked_files(wt: &Path) -> Result<Vec<String>> {
    let out = git(wt, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    Ok(out.split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect())
}

/// Paths marked `linguist-generated` in `.gitattributes`, the convention GitHub uses to collapse
/// generated files in reviews.
fn generated_paths<'a>(wt: &Path, paths: impl Iterator<Item = &'a str>) -> Result<std::collections::HashSet<String>> {
    let input: String = paths.map(|p| format!("{p}\0")).collect();
    if input.is_empty() {
        return Ok(Default::default());
    }
    let out = git_with_input(wt, &["check-attr", "-z", "--stdin", "linguist-generated"], &input)?;
    // Output: `path\0attribute\0value\0` per path.
    let tokens: Vec<&str> = out.split('\0').collect();
    Ok(tokens
        .chunks(3)
        .filter(|c| c.len() == 3 && matches!(c[2], "set" | "true"))
        .map(|c| c[0].to_string())
        .collect())
}

/// Of `paths` (inside the worktree `root`), the ones git ignores: untracked and matching a
/// `.gitignore`. A tracked file never counts, whatever the patterns say. When git can't tell,
/// none are reported, so the caller treats everything as a change.
pub fn ignored_paths(root: &Path, paths: &[PathBuf]) -> HashSet<PathBuf> {
    let input: String = paths.iter().map(|p| format!("{}\0", p.to_string_lossy())).collect();
    // Exits with 1 when nothing is ignored, which reads as an error here too.
    let Ok(out) = git_bytes_with_input(root, &["check-ignore", "-z", "--stdin"], &input) else { return HashSet::new() };
    out.split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| PathBuf::from(String::from_utf8_lossy(p).into_owned()))
        .collect()
}

fn git_with_input(cwd: &Path, args: &[&str], input: &str) -> Result<String> {
    Ok(String::from_utf8_lossy(&git_bytes_with_input(cwd, args, input)?).into_owned())
}

fn git_bytes_with_input(cwd: &Path, args: &[&str], input: &str) -> Result<Vec<u8>> {
    use std::io::Write;
    use std::process::Stdio;
    let mut child = Command::new("git")
        .current_dir(cwd)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to run git: {e}"))?;
    // Written from a thread so a large input can't deadlock against a full stdout pipe.
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let input = input.to_string();
    let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let _ = writer.join();
    if !out.status.success() {
        return Err(format!("git {}: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(out.stdout)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffPatch {
    #[serde(flatten)]
    pub range: DiffRange,
    /// Unified diff of every changed file, including untracked text files.
    pub patch: String,
}

/// `keep` names the lines to show besides the changes, for the range compared (see context.rs).
pub fn diff_patch(
    wt: &Path,
    base: Option<&str>,
    scope: Scope,
    options: DiffOptions,
    keep: impl FnOnce(&DiffRange) -> Keep,
) -> Result<DiffPatch> {
    let range = DiffRange::resolve(wt, base, &scope)?;
    let mut raw = git(wt, &patch_args(&range, options))?;

    if range.includes_untracked() {
        for path in untracked_files(wt)? {
            if let Some(contents) = read_text(&wt.join(&path)) {
                raw.push_str(&new_file_patch(&path, &contents));
            }
        }
    }
    let shown = if options.hide_imports { imports::filter_patch(wt, &range, &raw)? } else { raw.clone() };
    let patch = context::keep_lines(wt, &range, &raw, &shown, &keep(&range))?;
    Ok(DiffPatch { range, patch })
}

/// Arguments for `git diff` of tracked files.
fn patch_args<'a>(range: &'a DiffRange, options: DiffOptions) -> Vec<&'a str> {
    let mut args = diff_flags(options.ignore_whitespace);
    // Explicit prefixes override `diff.noprefix` / `diff.mnemonicPrefix` in the user's config.
    args.extend(["--src-prefix=a/", "--dst-prefix=b/"]);
    args.extend(range.args());
    args.push("--");
    args
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Context,
    Add,
    Del,
}

/// One row of a diff, with its line number on each side it exists on.
#[derive(Debug, Clone, PartialEq)]
pub struct DiffLine {
    pub kind: LineKind,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
}

/// Every line of one file across `range`: a diff with unlimited context, so unchanged lines the
/// reviewer expanded are included too. `old_path` differs from `path` for renames.
pub fn full_file_diff(wt: &Path, range: &DiffRange, old_path: &str, path: &str) -> Result<Vec<DiffLine>> {
    let mut args = diff_flags(false);
    args.extend(["--unified=100000000", "--src-prefix=a/", "--dst-prefix=b/"]);
    args.extend(range.args());
    args.push("--");
    args.push(path);
    if old_path != path {
        args.push(old_path);
    }
    let rows = parse_file_diff(&git(wt, &args)?, path);
    if !rows.is_empty() {
        return Ok(rows);
    }
    // No textual diff: untracked (all added) or unchanged (all context).
    let contents = match &range.new_rev {
        None => worktree_file(wt, path).and_then(|p| read_text(&p)),
        rev => file_contents(wt, rev.as_deref(), path)?,
    };
    let Some(contents) = contents else { return Ok(Vec::new()) };
    let untracked = file_contents(wt, Some(&range.old_rev), old_path)?.is_none();
    Ok(contents
        .lines()
        .enumerate()
        .map(|(i, text)| {
            let n = i as u32 + 1;
            if untracked {
                DiffLine { kind: LineKind::Add, old: None, new: Some(n), text: text.to_string() }
            } else {
                DiffLine { kind: LineKind::Context, old: Some(n), new: Some(n), text: text.to_string() }
            }
        })
        .collect())
}

/// Rows of the file entry for `path` in a unified diff.
fn parse_file_diff(patch: &str, path: &str) -> Vec<DiffLine> {
    let header_suffix = format!(" b/{path}");
    let mut rows = Vec::new();
    let (mut in_file, mut in_hunk) = (false, false);
    let (mut old, mut new) = (0u32, 0u32);
    for line in patch.lines() {
        if line.starts_with("diff --git ") {
            if in_file {
                break;
            }
            in_file = line.ends_with(&header_suffix);
            in_hunk = false;
            continue;
        }
        if !in_file {
            continue;
        }
        if let Some(header) = line.strip_prefix("@@ ") {
            // `@@ -12,5 +12,7 @@`
            let mut starts = header.split(' ').take(2).map(|part| {
                part[1..].split(',').next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(1)
            });
            old = starts.next().unwrap_or(1);
            new = starts.next().unwrap_or(1);
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        let (kind, text) = match line.split_at_checked(1) {
            Some(("+", text)) => (LineKind::Add, text),
            Some(("-", text)) => (LineKind::Del, text),
            Some((" ", text)) => (LineKind::Context, text),
            _ => continue, // `\ No newline at end of file`
        };
        let row = DiffLine {
            kind,
            old: (kind != LineKind::Add).then_some(old),
            new: (kind != LineKind::Del).then_some(new),
            text: text.to_string(),
        };
        old += u32::from(row.old.is_some());
        new += u32::from(row.new.is_some());
        rows.push(row);
    }
    rows
}

/// The patch `git diff` would print for a new file, for untracked files git doesn't diff.
fn new_file_patch(path: &str, contents: &str) -> String {
    let mut out = format!("diff --git a/{path} b/{path}\nnew file mode 100644\n");
    if contents.is_empty() {
        return out;
    }
    let lines: Vec<&str> = contents.split_inclusive('\n').collect();
    out.push_str(&format!("--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{} @@\n", lines.len()));
    for line in &lines {
        out.push('+');
        out.push_str(line);
    }
    if !contents.ends_with('\n') {
        out.push_str("\n\\ No newline at end of file\n");
    }
    out
}

/// Contents of `path` at `rev`, or in the working tree when `rev` is `None`.
/// `None` if the file doesn't exist there or isn't text.
pub fn file_contents(wt: &Path, rev: Option<&str>, path: &str) -> Result<Option<String>> {
    match rev {
        None => Ok(worktree_file(wt, path).and_then(|p| read_text(&p))),
        Some(rev) => {
            let spec = format!("{rev}:{path}");
            if git(wt, &["cat-file", "-e", "--end-of-options", &spec]).is_err() {
                return Ok(None);
            }
            let out = Command::new("git")
                .current_dir(wt)
                .args(["cat-file", "blob", "--end-of-options", &spec])
                .output()
                .map_err(|e| e.to_string())?;
            Ok(text_from_bytes(out.stdout))
        }
    }
}

/// Contents of each `rev:path` in `specs`, read with one `git cat-file`. `None` for paths that
/// don't exist there or aren't text.
pub fn blobs(wt: &Path, specs: &[String]) -> Result<Vec<Option<String>>> {
    if specs.is_empty() {
        return Ok(Vec::new());
    }
    let input: String = specs.iter().map(|s| format!("{s}\n")).collect();
    let out = git_bytes_with_input(wt, &["cat-file", "--batch"], &input)?;
    let mut rest = out.as_slice();
    let mut blobs = Vec::with_capacity(specs.len());
    while blobs.len() < specs.len() {
        let Some(eol) = rest.iter().position(|&b| b == b'\n') else { break };
        // `<oid> <type> <size>\n<contents>\n`, or `<spec> missing\n`.
        let header = String::from_utf8_lossy(&rest[..eol]).into_owned();
        rest = &rest[eol + 1..];
        let mut fields = header.rsplitn(3, ' ');
        let size = fields.next().and_then(|s| s.parse::<usize>().ok());
        match (size, fields.next()) {
            (Some(size), Some(kind)) if rest.len() > size => {
                blobs.push(if kind == "blob" { text_from_bytes(rest[..size].to_vec()) } else { None });
                rest = &rest[size + 1..];
            }
            _ => blobs.push(None),
        }
    }
    blobs.resize(specs.len(), None);
    Ok(blobs)
}

/// `path` in the worktree `wt`. `None` for an absolute path, one with `..` or one through a
/// symlinked folder, none of which git reports: they could point outside the worktree.
pub fn worktree_file(wt: &Path, path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    if !path.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)) {
        return None;
    }
    let mut dir = wt.to_path_buf();
    for component in path.parent().into_iter().flat_map(Path::components) {
        dir.push(component);
        if fs::symlink_metadata(&dir).ok()?.is_symlink() {
            return None;
        }
    }
    Some(wt.join(path))
}

/// Large files are left out of patches; their diffs aren't reviewable line by line anyway.
const MAX_TEXT_BYTES: u64 = 4 * 1024 * 1024;

/// A symlink reads as where it points, as git stores it: following it could show any file on the
/// machine, say a contributor's link to `~/.aws/credentials`.
pub fn read_text(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.is_symlink() {
        return Some(fs::read_link(path).ok()?.to_string_lossy().into_owned());
    }
    if !meta.is_file() || meta.len() > MAX_TEXT_BYTES {
        return None;
    }
    text_from_bytes(fs::read(path).ok()?)
}

fn text_from_bytes(bytes: Vec<u8>) -> Option<String> {
    if bytes[..bytes.len().min(8000)].contains(&0) {
        return None;
    }
    Some(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

/// `git diff --numstat -z`: `add\tdel\tpath\0`, or `add\tdel\t\0old\0new\0` for renames.
/// Binary files report `-` for both counts.
fn parse_numstat(out: &str) -> HashMap<String, (u32, u32, bool)> {
    let mut map = HashMap::new();
    let mut tokens = out.split('\0');
    while let Some(token) = tokens.next() {
        if token.is_empty() {
            continue;
        }
        let mut parts = token.splitn(3, '\t');
        let (add, del, path) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let path = if path.is_empty() {
            tokens.next(); // old path
            tokens.next().unwrap_or("")
        } else {
            path
        };
        map.insert(path.to_string(), (add.parse().unwrap_or(0), del.parse().unwrap_or(0), add == "-"));
    }
    map
}

/// `git diff --name-status -z`: `M\0path\0`, or `R087\0old\0new\0` for renames and copies.
fn parse_name_status(out: &str) -> Vec<(String, FileStatus, Option<String>)> {
    let mut entries = Vec::new();
    let mut tokens = out.split('\0');
    while let Some(code) = tokens.next() {
        let Some(kind) = code.chars().next() else { continue };
        match kind {
            'R' | 'C' => {
                let old = tokens.next().unwrap_or("").to_string();
                let new = tokens.next().unwrap_or("").to_string();
                if kind == 'R' {
                    entries.push((new, FileStatus::Renamed, Some(old)));
                } else {
                    entries.push((new, FileStatus::Added, None));
                }
            }
            _ => {
                let path = tokens.next().unwrap_or("").to_string();
                let status = match kind {
                    'A' => FileStatus::Added,
                    'D' => FileStatus::Deleted,
                    _ => FileStatus::Modified,
                };
                entries.push((path, status, None));
            }
        }
    }
    entries
}

/// Line count and binary flag for an untracked file, using git's heuristic (a NUL byte in the
/// first 8000 bytes means binary). Very large files are not counted.
fn count_lines(path: &Path) -> (u32, bool) {
    const MAX_BYTES: u64 = 8 * 1024 * 1024;
    let Ok(file) = fs::File::open(path) else { return (0, false) };
    let mut bytes = Vec::new();
    if file.take(MAX_BYTES).read_to_end(&mut bytes).is_err() {
        return (0, false);
    }
    if bytes[..bytes.len().min(8000)].contains(&0) {
        return (0, true);
    }
    let newlines = bytes.iter().filter(|&&b| b == b'\n').count();
    let trailing = usize::from(bytes.last().is_some_and(|&b| b != b'\n'));
    ((newlines + trailing) as u32, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_keep(_: &DiffRange) -> Keep {
        Keep::new()
    }

    #[test]
    fn parses_branches() {
        let out = "refs/heads/main\0aaa\0refs/remotes/origin/main\0\n\
                   refs/heads/feat\0bbb\0refs/remotes/origin/feat\0ahead 2, behind 1\n\
                   refs/heads/local\0ccc\0\0\n\
                   refs/heads/merged\0ddd\0refs/remotes/origin/merged\0gone\n\
                   refs/remotes/origin/main\0eee\0\0\n";
        let b = parse_branches(out, Some("refs/remotes/origin/main"));
        assert_eq!(b.base_head.as_deref(), Some("eee"));
        assert_eq!(b.tips["feat"], "bbb");
        assert_eq!((b.unpushed["main"], b.unpushed["feat"], b.unpushed["local"], b.unpushed["merged"]), (Some(0), Some(2), None, None));
        assert!(!b.tips.contains_key("origin/main"));
    }

    #[test]
    fn parses_worktree_list() {
        let out = "worktree /repo\0HEAD aaa\0branch refs/heads/main\0\0\
                   worktree /wt/feat\0HEAD bbb\0branch refs/heads/feat/x\0\0\
                   worktree /wt/detached\0HEAD ccc\0detached\0\0\
                   worktree /wt/gone\0HEAD ddd\0branch refs/heads/old\0prunable gitdir file points to non-existent location\0\0";
        let list = parse_worktree_list(out);
        assert_eq!(list.len(), 4);
        assert_eq!(list[0].path, "/repo");
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert_eq!(list[1].branch.as_deref(), Some("feat/x"));
        assert_eq!(list[2].branch, None);
        assert_eq!(list[2].head, "ccc");
        assert!(list[3].prunable);
    }

    /// Without worktrunk: a remote-only branch gets a tracking branch in a sibling folder.
    #[test]
    fn adds_worktrees_for_remote_branches() {
        let root = std::env::temp_dir().join(format!("review-git-add-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let upstream = root.join("upstream");
        fs::create_dir_all(&upstream).unwrap();
        let run = |cwd: &Path, args: &[&str]| git(cwd, args).unwrap();
        run(&upstream, &["init", "-q", "-b", "main"]);
        run(&upstream, &["config", "user.email", "t@example.com"]);
        run(&upstream, &["config", "user.name", "Test"]);
        run(&upstream, &["commit", "-q", "--allow-empty", "-m", "init"]);
        run(&upstream, &["checkout", "-q", "-b", "feat/rows"]);
        run(&upstream, &["commit", "-q", "--allow-empty", "-m", "Make rows clickable"]);
        run(&upstream, &["checkout", "-q", "main"]);
        run(&root, &["clone", "-q", "upstream", "app"]);
        let repo = root.join("app");

        git_add_worktree(&repo, "feat/rows", "origin/feat/rows").unwrap();
        let wt = root.join("app.feat-rows");
        assert!(wt.join(".git").exists());
        assert_eq!(run(&wt, &["rev-parse", "--abbrev-ref", "@{upstream}"]).trim(), "origin/feat/rows");
        // Already checked out: nothing to do.
        git_add_worktree(&repo, "feat/rows", "origin/feat/rows").unwrap();
        assert_eq!(list_worktrees(&repo).unwrap().len(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    /// A new branch goes to a same-named one on the remote and tracks it, even when it was
    /// branched off (and tracks) the remote's main; later pushes go there too.
    #[test]
    fn pushes_branches() {
        let root = std::env::temp_dir().join(format!("review-git-push-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let run = |cwd: &Path, args: &[&str]| git(cwd, args).unwrap();
        run(&root, &["init", "-q", "--bare", "-b", "main", "remote.git"]);
        run(&root, &["clone", "-q", "remote.git", "app"]);
        let repo = root.join("app");
        run(&repo, &["config", "user.email", "t@example.com"]);
        run(&repo, &["config", "user.name", "Test"]);
        run(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
        run(&repo, &["push", "-q", "origin", "main"]);
        run(&repo, &["checkout", "-q", "-b", "feat/rows", "--track", "origin/main"]);
        run(&repo, &["commit", "-q", "--allow-empty", "-m", "Make rows clickable"]);
        // One `for-each-ref` for all branches counts as `unpushed` does for the checked-out one.
        let check = |expected: Option<u32>| {
            assert_eq!(unpushed(&repo), expected);
            let all = branches(&repo, Some("origin/main")).unwrap();
            assert_eq!(all.unpushed.get("feat/rows").copied().flatten(), expected);
            assert_eq!(all.tips["feat/rows"], run(&repo, &["rev-parse", "HEAD"]).trim());
            assert_eq!(all.base_head.as_deref(), Some(run(&repo, &["rev-parse", "origin/main"]).trim()));
        };
        check(None);

        push(&repo).unwrap();
        assert_eq!(run(&repo, &["rev-parse", "--abbrev-ref", "@{upstream}"]).trim(), "origin/feat/rows");
        check(Some(0));
        run(&repo, &["commit", "-q", "--allow-empty", "-m", "Add hover"]);
        check(Some(1));
        push(&repo).unwrap();
        check(Some(0));
        assert_eq!(run(&root.join("remote.git"), &["log", "-1", "--format=%s", "feat/rows"]).trim(), "Add hover");

        run(&repo, &["checkout", "-q", "--detach"]);
        assert_eq!(unpushed(&repo), None);
        assert!(push(&repo).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    /// Revisions, paths and branch names come from the webview: none of them may act as a git
    /// option or reach outside the worktree.
    #[test]
    fn refuses_options_and_paths_outside_the_worktree() {
        let root = std::env::temp_dir().join(format!("review-git-hostile-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let run = |args: &[&str]| git(&repo, args).unwrap();
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "Test"]);
        fs::write(repo.join("a.txt"), "one\n").unwrap();
        fs::write(root.join("secret.txt"), "secret\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-q", "-m", "init"]);

        let written = root.join("written");
        let output = format!("--output={}", written.display());
        assert!(commits(&repo, Some(&output)).is_err());
        assert!(merge_base(&repo, &output).is_err());
        assert!(!is_merged(&repo, &output));
        assert!(!root.join("written..HEAD").exists() && !written.exists());

        let touched = root.join("touched");
        let pager = format!("--open-files-in-pager=touch {}", touched.display());
        assert!(crate::navigate::search(&repo, Some(&pager), "one", "a.txt").is_err());
        assert!(!touched.exists());

        assert_eq!(file_contents(&repo, None, "a.txt").unwrap().as_deref(), Some("one\n"));
        assert_eq!(file_contents(&repo, None, "../secret.txt").unwrap(), None);
        let absolute = root.join("secret.txt");
        assert_eq!(file_contents(&repo, None, absolute.to_str().unwrap()).unwrap(), None);

        // A contributor's symlinks to files outside: the link reads as its target, as git has it,
        // and nothing is read through a linked folder.
        std::os::unix::fs::symlink(&absolute, repo.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(&root, repo.join("linked")).unwrap();
        assert_eq!(file_contents(&repo, None, "link.txt").unwrap(), Some(absolute.display().to_string()));
        assert_eq!(file_contents(&repo, None, "linked/secret.txt").unwrap(), None);

        assert!(add_worktree(&repo, "--help", "origin/main").is_err());
        assert!(add_worktree(&repo, "feat", "--force").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_status_paths_with_renames() {
        let out = " M src/a.ts\0R  new.ts\0old.ts\0?? notes.md\0";
        assert_eq!(parse_status_paths(out), vec!["src/a.ts", "new.ts", "notes.md"]);
    }

    #[test]
    fn parses_numstat_with_renames_and_binary() {
        let out = "3\t1\tsrc/a.ts\0-\t-\tlogo.png\0\
                   2\t0\t\0old/name.ts\0new/name.ts\0";
        let map = parse_numstat(out);
        assert_eq!(map["src/a.ts"], (3, 1, false));
        assert_eq!(map["logo.png"], (0, 0, true));
        assert_eq!(map["new/name.ts"], (2, 0, false));
    }

    /// End-to-end against a real repository with a linked worktree.
    #[test]
    fn reads_changes_from_real_worktree() {
        let root = std::env::temp_dir().join(format!("review-git-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("repo");
        let wt = root.join("feat");
        fs::create_dir_all(&repo).unwrap();
        let run = |cwd: &Path, args: &[&str]| git(cwd, args).unwrap();

        run(&repo, &["init", "-q", "-b", "main"]);
        run(&repo, &["config", "user.email", "t@example.com"]);
        run(&repo, &["config", "user.name", "Test"]);
        fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        fs::write(repo.join("old.txt"), "keep\nthese\nlines\n").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["commit", "-q", "-m", "init"]);
        run(&repo, &["worktree", "add", "-q", "-b", "feat/x", wt.to_str().unwrap()]);

        // Committed on the branch: a rename.
        run(&wt, &["mv", "old.txt", "new.txt"]);
        run(&wt, &["commit", "-q", "-m", "rename"]);
        // Uncommitted: a modification and an untracked file.
        fs::write(wt.join("a.txt"), "one\n2\nthree\n").unwrap();
        fs::write(wt.join("untracked.md"), "hello\nworld").unwrap();

        let list = list_worktrees(&repo).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].branch.as_deref(), Some("feat/x"));
        assert_eq!(default_branch(&repo).as_deref(), Some("main"));
        assert!(worktree_status(&wt).unwrap().dirty);
        assert!(!worktree_status(&repo).unwrap().dirty);

        let find = |files: &[ChangedFile], p: &str| files.iter().find(|f| f.path == p).cloned();
        let all = changed_files(&wt, Some("main"), Scope::All, DiffOptions::default()).unwrap();
        assert_eq!(all.len(), 3);
        let renamed = find(&all, "new.txt").unwrap();
        assert_eq!(renamed.status, FileStatus::Renamed);
        assert_eq!(renamed.old_path.as_deref(), Some("old.txt"));
        let modified = find(&all, "a.txt").unwrap();
        assert_eq!((modified.additions, modified.deletions), (2, 1));
        assert_eq!(find(&all, "untracked.md").unwrap().additions, 2);

        let committed = changed_files(&wt, Some("main"), Scope::Committed, DiffOptions::default()).unwrap();
        assert_eq!(committed.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["new.txt"]);
        let uncommitted = changed_files(&wt, Some("main"), Scope::Uncommitted, DiffOptions::default()).unwrap();
        assert_eq!(uncommitted.len(), 2);

        // Patch covers tracked changes and the untracked file; revs identify both sides.
        let diff = diff_patch(&wt, Some("main"), Scope::All, DiffOptions::default(), no_keep).unwrap();
        assert!(diff.patch.contains("diff --git a/a.txt b/a.txt"));
        assert!(diff.patch.contains("rename from old.txt"));
        assert!(diff.patch.contains("+++ b/untracked.md\n@@ -0,0 +1,2 @@\n+hello\n+world\n\\ No newline at end of file\n"));
        assert_eq!(diff.range.new_rev, None);
        assert_eq!(file_contents(&wt, Some(&diff.range.old_rev), "a.txt").unwrap().as_deref(), Some("one\ntwo\n"));
        assert_eq!(file_contents(&wt, None, "a.txt").unwrap().as_deref(), Some("one\n2\nthree\n"));
        assert_eq!(file_contents(&wt, Some(&diff.range.old_rev), "new.txt").unwrap(), None);

        // Whitespace-only edits disappear when whitespace is ignored.
        fs::write(wt.join("a.txt"), "one\ntwo  \n").unwrap();
        let ws = changed_files(&wt, Some("main"), Scope::Uncommitted, DiffOptions { ignore_whitespace: true, ..Default::default() }).unwrap();
        assert!(ws.iter().all(|f| f.path != "a.txt"));

        // Import changes are left out of the patch but still counted.
        let src = |imports: &str, body: &str| format!("import {{\n  a,\n{imports}}} from \"x\";\n\n{body}");
        // The code change is far enough below the imports to be its own hunk.
        let body = "run(a);\n".repeat(12);
        fs::write(wt.join("app.ts"), src("", &body)).unwrap();
        fs::write(wt.join("util.ts"), src("", &body)).unwrap();
        run(&wt, &["add", "app.ts", "util.ts"]);
        run(&wt, &["commit", "-q", "-m", "ts"]);
        fs::write(wt.join("app.ts"), src("  b,\n", &format!("{}run(b);\n", "run(a);\n".repeat(11)))).unwrap();
        fs::write(wt.join("util.ts"), src("  b,\n", &body)).unwrap();
        let hide = DiffOptions { hide_imports: true, ..Default::default() };
        let files = changed_files(&wt, Some("main"), Scope::Uncommitted, hide).unwrap();
        let (app, util) = (find(&files, "app.ts").unwrap(), find(&files, "util.ts").unwrap());
        assert_eq!((app.additions, app.deletions, util.additions), (2, 1, 1));
        let patch = diff_patch(&wt, Some("main"), Scope::Uncommitted, hide, no_keep).unwrap().patch;
        assert!(!patch.contains("+  b,") && patch.contains("+run(b);") && !patch.contains("util.ts"), "{patch}");
        let shown = changed_files(&wt, Some("main"), Scope::Uncommitted, DiffOptions::default()).unwrap();
        assert_eq!((find(&shown, "app.ts").unwrap().additions, find(&shown, "util.ts").unwrap().additions), (2, 1));

        // `linguist-generated` files are flagged.
        fs::write(wt.join(".gitattributes"), "*.md linguist-generated\n").unwrap();
        let all = changed_files(&wt, Some("main"), Scope::All, DiffOptions::default()).unwrap();
        assert!(find(&all, "untracked.md").unwrap().generated);
        assert!(!find(&all, "new.txt").unwrap().generated);

        // The branch's commits, newest first, each viewable on its own.
        let log = commits(&wt, Some("main")).unwrap();
        assert_eq!(log.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["ts", "rename"]);
        assert_eq!(log[1].author, "Test");
        assert!(log[1].sha.starts_with(&log[1].short_sha) && log[1].time > 0);
        let only = |sha: &str| {
            let files = changed_files(&wt, Some("main"), Scope::Commit(sha.into()), DiffOptions::default()).unwrap();
            files.into_iter().map(|f| f.path).collect::<Vec<_>>()
        };
        assert_eq!(only(&log[0].sha), vec!["app.ts", "util.ts"]);
        assert_eq!(only(&log[1].short_sha), vec!["new.txt"]);
        let diff = diff_patch(&wt, Some("main"), Scope::Commit(log[1].sha.clone()), DiffOptions::default(), no_keep).unwrap();
        assert_eq!(diff.range.new_rev.as_deref(), Some(log[1].sha.as_str()));
        assert!(diff.patch.contains("rename from old.txt") && !diff.patch.contains("untracked.md"));
        // The repository's first commit is compared with the empty tree.
        let root_commit = git(&wt, &["rev-list", "--max-parents=0", "HEAD"]).unwrap();
        assert_eq!(only(root_commit.trim()), vec!["a.txt", "old.txt"]);
        // The commits since one, without uncommitted changes.
        let since = changed_files(&wt, Some("main"), Scope::Since(log[1].sha.clone()), DiffOptions::default()).unwrap();
        assert_eq!(since.into_iter().map(|f| f.path).collect::<Vec<_>>(), vec!["app.ts", "util.ts"]);
        assert!(changed_files(&wt, Some("main"), Scope::Since(log[0].sha.clone()), DiffOptions::default()).unwrap().is_empty());
        assert!(commits(&wt, None).unwrap().is_empty());

        fs::remove_dir_all(&root).unwrap();
    }

    /// A stale local `main` must not be the base: merging `origin/main` would otherwise make
    /// every upstream commit look like part of the branch.
    #[test]
    fn prefers_remote_default_branch() {
        let root = std::env::temp_dir().join(format!("review-git-base-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let run = |args: &[&str]| git(&repo, args).unwrap();
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "Test"]);
        run(&["commit", "-q", "--allow-empty", "-m", "init"]);
        assert_eq!(default_branch(&repo).as_deref(), Some("main"));

        // Upstream moves ahead of the local branch; the feature branch merges it.
        run(&["checkout", "-q", "-b", "feat"]);
        run(&["checkout", "-q", "main"]);
        fs::write(repo.join("upstream.txt"), "x").unwrap();
        run(&["add", "."]);
        run(&["commit", "-q", "-m", "upstream"]);
        run(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        run(&["reset", "-q", "--hard", "HEAD~1"]);
        run(&["checkout", "-q", "feat"]);
        run(&["merge", "-q", "--no-edit", "origin/main"]);

        assert_eq!(default_branch(&repo).as_deref(), Some("origin/main"));
        let files = changed_files(&repo, Some("origin/main"), Scope::All, DiffOptions::default()).unwrap();
        assert!(files.is_empty(), "{files:?}");
        let files = changed_files(&repo, Some("main"), Scope::All, DiffOptions::default()).unwrap();
        assert_eq!(files.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    /// A squash merge, followed by a release that consumes the branch's changeset.
    #[test]
    fn detects_squash_merges_and_removes_worktrees() {
        let root = std::env::temp_dir().join(format!("review-git-merged-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("repo");
        let wt = root.join("feat");
        fs::create_dir_all(&repo).unwrap();
        let run = |cwd: &Path, args: &[&str]| git(cwd, args).unwrap();
        run(&repo, &["init", "-q", "-b", "main"]);
        run(&repo, &["config", "user.email", "t@example.com"]);
        run(&repo, &["config", "user.name", "Test"]);
        fs::write(repo.join("a.txt"), "one\n").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["commit", "-q", "-m", "init"]);
        run(&repo, &["worktree", "add", "-q", "-b", "feat", wt.to_str().unwrap()]);
        // Nothing of its own yet.
        assert!(!is_merged(&wt, "main"));

        // Two commits on the branch, one adding a changeset.
        fs::write(wt.join("a.txt"), "one\ntwo\n").unwrap();
        run(&wt, &["commit", "-qam", "two"]);
        fs::create_dir_all(wt.join(".changeset")).unwrap();
        fs::write(wt.join(".changeset/two.md"), "patch\n").unwrap();
        run(&wt, &["add", "."]);
        run(&wt, &["commit", "-qm", "changeset"]);
        // Meanwhile on main.
        fs::write(repo.join("b.txt"), "b\n").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["commit", "-qm", "other"]);
        assert!(!is_merged(&wt, "main"));

        // Squash-merged, then released.
        run(&repo, &["merge", "-q", "--squash", "feat"]);
        run(&repo, &["commit", "-qm", "two (#1)"]);
        run(&repo, &["rm", "-q", ".changeset/two.md"]);
        run(&repo, &["commit", "-qm", "Update versions"]);
        assert!(is_merged(&wt, "main"));

        // New work on the branch makes it unmerged again.
        fs::write(wt.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        run(&wt, &["commit", "-qam", "three"]);
        assert!(!is_merged(&wt, "main"));

        // Uncommitted changes need `force`.
        fs::write(wt.join("a.txt"), "dirty\n").unwrap();
        assert!(git_remove_worktree(&repo, wt.to_str().unwrap(), false).is_err());
        git_remove_worktree(&repo, wt.to_str().unwrap(), true).unwrap();
        assert!(!wt.exists());
        assert_eq!(list_worktrees(&repo).unwrap().len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn switches_back_to_the_default_branch() {
        let root = std::env::temp_dir().join(format!("review-git-switch-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let origin = root.join("origin");
        let repo = root.join("repo");
        fs::create_dir_all(&origin).unwrap();
        let run = |cwd: &Path, args: &[&str]| git(cwd, args).unwrap();
        run(&origin, &["init", "-q", "-b", "main"]);
        run(&origin, &["config", "user.email", "t@example.com"]);
        run(&origin, &["config", "user.name", "Test"]);
        fs::write(origin.join("a.txt"), "one\n").unwrap();
        run(&origin, &["add", "."]);
        run(&origin, &["commit", "-q", "-m", "init"]);
        run(&root, &["clone", "-q", origin.to_str().unwrap(), repo.to_str().unwrap()]);
        run(&repo, &["config", "user.email", "t@example.com"]);
        run(&repo, &["config", "user.name", "Test"]);
        run(&repo, &["switch", "-q", "-c", "feat"]);
        fs::write(repo.join("a.txt"), "two\n").unwrap();
        run(&repo, &["commit", "-qam", "two"]);
        // Meanwhile, main moves on.
        fs::write(origin.join("b.txt"), "b\n").unwrap();
        run(&origin, &["add", "."]);
        run(&origin, &["commit", "-qm", "other"]);
        let origin_main = run(&origin, &["rev-parse", "main"]);

        // Not with uncommitted changes.
        fs::write(repo.join("a.txt"), "dirty\n").unwrap();
        assert!(switch_to_default(&repo).is_err());
        run(&repo, &["checkout", "--", "a.txt"]);

        assert_eq!(switch_to_default(&repo).unwrap(), "main");
        assert_eq!(run(&repo, &["symbolic-ref", "--short", "HEAD"]).trim(), "main");
        assert_eq!(run(&repo, &["rev-parse", "HEAD"]), origin_main);
        assert!(git(&repo, &["rev-parse", "--verify", "--quiet", "refs/heads/feat"]).is_ok());

        // Without a local main, it's created from the remote one.
        run(&repo, &["switch", "-q", "feat"]);
        run(&repo, &["branch", "-q", "-D", "main"]);
        assert_eq!(switch_to_default(&repo).unwrap(), "main");
        assert_eq!(run(&repo, &["rev-parse", "HEAD"]), origin_main);
        assert_eq!(run(&repo, &["rev-parse", "--abbrev-ref", "main@{upstream}"]).trim(), "origin/main");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_name_status() {
        let out = "M\0src/a.ts\0A\0b.ts\0D\0c.ts\0R090\0old.ts\0new.ts\0";
        let entries = parse_name_status(out);
        assert_eq!(
            entries,
            vec![
                ("src/a.ts".into(), FileStatus::Modified, None),
                ("b.ts".into(), FileStatus::Added, None),
                ("c.ts".into(), FileStatus::Deleted, None),
                ("new.ts".into(), FileStatus::Renamed, Some("old.ts".into())),
            ]
        );
    }

    /// Commented lines stay in the patch as context, also around hidden import changes.
    #[test]
    fn keeps_commented_lines_in_the_patch() {
        use crate::comments::{LineRange, Side};
        let repo = std::env::temp_dir().join(format!("review-git-keep-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        let run = |args: &[&str]| git(&repo, args).unwrap();
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "Test"]);
        // `run(n)` is on line n + 3, and n + 4 after the import.
        let body: String = (1..=40).map(|n| format!("run({n});\n")).collect();
        fs::write(repo.join("app.ts"), format!("import {{\n  a,\n}} from \"x\";\n{body}")).unwrap();
        run(&["add", "app.ts"]);
        run(&["commit", "-q", "-m", "app"]);
        fs::write(repo.join("app.ts"), format!("import {{\n  a,\n  b,\n}} from \"x\";\n{}", body.replace("run(30);", "run(b);"))).unwrap();

        let at = |side, line| LineRange { start_side: side, start_line: line, end_side: side, end_line: line };
        // `run(15)`, apart from the change, and `run(23)` on the old side, which runs into it.
        let keep = |_: &DiffRange| Keep::from([("app.ts".to_string(), vec![at(Side::Additions, 19), at(Side::Deletions, 26)])]);
        let hide = DiffOptions { hide_imports: true, ..Default::default() };
        let patch = diff_patch(&repo, None, Scope::Uncommitted, hide, keep).unwrap().patch;
        let headers: Vec<&str> = patch.lines().filter(|l| l.starts_with("@@")).map(|l| &l[..l.rfind("@@").unwrap() + 2]).collect();
        assert_eq!(headers, ["@@ -15,7 +16,7 @@", "@@ -23,14 +24,14 @@"], "{patch}");
        assert!(patch.contains("@@\n run(12);\n") && patch.contains(" run(26);\n run(27);\n") && !patch.contains("  b,"), "{patch}");

        // With every change shown, git takes the patch back out of the worktree as it is: the added
        // lines are the files'. (`--recount`, as git refuses hunks without changes otherwise.)
        let patch = diff_patch(&repo, None, Scope::Uncommitted, DiffOptions::default(), keep).unwrap().patch;
        assert_eq!(patch.matches("\n@@ ").count(), 3, "{patch}");
        fs::write(repo.join("keep.patch"), &patch).unwrap();
        run(&["apply", "--check", "--reverse", "--recount", "keep.patch"]);
        fs::remove_dir_all(&repo).unwrap();
    }
}
