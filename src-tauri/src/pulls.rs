//! The GitHub pull requests of worktrees' branches, read with the GitHub CLI (`gh`) and the account
//! it's signed in to: one request per repository. Without `gh` there are none.
//!
//! A pull request into another branch than the repository's default one (stacked on another pull
//! request) makes that branch the base its changes are shown against. The app passes it along;
//! for the `piccolo` command, the bases found are kept in the store.

use crate::comments::{sql, Store, Target};
use crate::git::{self, Result};
use crate::programs;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub state: PullState,
    pub url: String,
    /// Not ready for review yet.
    pub draft: bool,
    /// Approved by its reviewers, and no one's latest review asks for changes.
    pub approved: bool,
    /// The branch it goes into, as the ref to compare with (`origin/<name>`, else the local
    /// branch), when that isn't the repository's default branch; `None` otherwise or when neither
    /// ref is there.
    pub base: Option<String>,
    /// The branch's commit when this was read. A closed or merged pull request is only returned when
    /// it has this commit, so once the branch has a commit since, it no longer applies.
    pub tip: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all(serialize = "lowercase", deserialize = "UPPERCASE"))]
pub enum PullState {
    Open,
    Closed,
    Merged,
}

/// The newest pull request of each of `branches` in the GitHub repository at `repo` that is about
/// the branch as it is now, by branch; branches without one are left out.
#[tauri::command]
pub async fn pull_requests(repo: String, branches: Vec<String>) -> Result<HashMap<String, PullRequest>> {
    crate::repos::blocking(move || {
        let repo = Path::new(&repo);
        let pulls = find(repo, &branches)?;
        // The `piccolo` command's diffs follow; the pull requests are shown all the same.
        if let Err(e) = Store::open().and_then(|store| store.keep_bases(repo, &branches, &pulls)) {
            eprintln!("couldn't keep the pull requests' base branches: {e}");
        }
        Ok(pulls)
    })
    .await
}

fn find(repo: &Path, branches: &[String]) -> Result<HashMap<String, PullRequest>> {
    if branches.is_empty() {
        return Ok(HashMap::new());
    }
    // gh fills in `{owner}` and `{repo}` from the repository's remote. Branches go as raw strings
    // (`-f`): with `-F`, one starting with `@` would be read as a file.
    let query = format!("query={}", query(branches.len()));
    let mut args = vec!["api", "graphql", "-f", &query, "-F", "owner={owner}", "-F", "name={repo}"];
    let fields: Vec<String> = branches.iter().enumerate().map(|(i, branch)| format!("b{i}={branch}")).collect();
    args.extend(fields.iter().flat_map(|field| ["-f", field.as_str()]));
    let Some(out) = gh(repo, &args)? else { return Ok(HashMap::new()) };
    let default = git::default_branch(repo);
    let mut pulls = HashMap::new();
    for (branch, nodes) in parse(&out, branches)? {
        // A branch only in another worktree's checkout is still in the shared refs.
        let Ok(tip) = git::git(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}^{{commit}}")]) else { continue };
        let tip = tip.trim();
        let has_tip = |head: &str| head == tip || git::git(repo, &["merge-base", "--is-ancestor", tip, head]).is_ok();
        if let Some(node) = pick(nodes, has_tip) {
            let base = base_ref(repo, &node.base_ref_name, default.as_deref());
            pulls.insert(branch, node.into_pull(base, tip.to_string()));
        }
    }
    Ok(pulls)
}

/// The newest pull request that's about the branch as it is: an open one, or a closed or merged
/// one with the branch's commit. A merged pull request without it (the branch has commits that
/// weren't pushed in time, or got new ones since) would say the branch is merged when its newest
/// work isn't. Pull requests from forks don't count: theirs is another branch of the same name (a
/// fork's `main`, say).
fn pick(nodes: Vec<Node>, has_tip: impl Fn(&str) -> bool) -> Option<Node> {
    nodes
        .into_iter()
        .filter(|n| !n.is_cross_repository)
        .find(|n| n.state == PullState::Open || has_tip(&n.head_ref_oid))
}

/// The ref to compare a branch with for a pull request into `name`: `origin/<name>`, else the
/// local branch. `None` for the repository's default branch, which is compared with anyway, or a
/// branch that isn't there (deleted after it was merged, say).
fn base_ref(repo: &Path, name: &str, default: Option<&str>) -> Option<String> {
    let exists = |r: &str| git::git(repo, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]).is_ok();
    if name.is_empty() || name.starts_with('-') || default.is_some_and(|d| d == name || d == format!("origin/{name}")) {
        return None;
    }
    let remote = format!("origin/{name}");
    if exists(&format!("refs/remotes/{remote}")) {
        Some(remote)
    } else if exists(&format!("refs/heads/{name}")) {
        Some(name.to_string())
    } else {
        None
    }
}

impl Store {
    /// Remembers the base branches of `branches`' pull requests (forgetting those without one).
    /// Writes only what changed: the app watches the store's file.
    fn keep_bases(&self, repo: &Path, branches: &[String], pulls: &HashMap<String, PullRequest>) -> Result<()> {
        let repo = Target::of(repo)?.repo;
        for branch in branches {
            let base = pulls.get(branch).and_then(|p| p.base.clone());
            if self.kept_base(&repo, branch)? == base {
                continue;
            }
            match base {
                Some(base) => sql(self.conn.execute(
                    "INSERT INTO pull_bases (repo, branch, base) VALUES (?1, ?2, ?3)
                     ON CONFLICT (repo, branch) DO UPDATE SET base = excluded.base",
                    params![repo, branch, base],
                ))?,
                None => sql(self.conn.execute("DELETE FROM pull_bases WHERE repo = ?1 AND branch = ?2", params![repo, branch]))?,
            };
        }
        Ok(())
    }

    fn kept_base(&self, repo: &str, branch: &str) -> Result<Option<String>> {
        sql(self
            .conn
            .query_row("SELECT base FROM pull_bases WHERE repo = ?1 AND branch = ?2", params![repo, branch], |r| r.get(0))
            .optional())
    }

    /// The branch `target`'s changes are compared with, as the app shows them: the base of its pull
    /// request when that goes into another branch than the default one, else the default branch.
    pub fn review_base(&self, target: &Target) -> Option<String> {
        let repo = Path::new(&target.repo);
        let kept = target.branch.as_deref().and_then(|b| self.kept_base(&target.repo, b).ok().flatten());
        let exists = |r: &str| git::git(repo, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]).is_ok();
        kept.filter(|base| exists(base)).or_else(|| git::default_branch(repo))
    }
}

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS pull_bases (
        repo TEXT NOT NULL,
        branch TEXT NOT NULL,
        base TEXT NOT NULL,
        PRIMARY KEY (repo, branch)
    );";

/// Runs `gh` in `cwd` and returns its output; `None` when it isn't installed.
pub fn gh(cwd: &Path, args: &[&str]) -> Result<Option<String>> {
    let Some(gh) = programs::find("gh") else { return Ok(None) };
    let out = Command::new(gh)
        .current_dir(cwd)
        .args(args)
        .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run gh: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()))
}

/// One field per branch, `b0`, `b1`…, each with its branch's newest pull requests.
fn query(branches: usize) -> String {
    let vars: String = (0..branches).map(|i| format!(", $b{i}: String!")).collect();
    let fields: String = (0..branches)
        .map(|i| {
            format!(
                " b{i}: pullRequests(headRefName: $b{i}, first: 5, orderBy: {{field: CREATED_AT, direction: DESC}}) \
                 {{ nodes {{ number state url isDraft isCrossRepository headRefOid baseRefName reviewDecision latestReviews(first: 20) {{ nodes {{ state }} }} }} }}"
            )
        })
        .collect();
    format!("query($owner: String!, $name: String!{vars}) {{ repository(owner: $owner, name: $name) {{{fields} }} }}")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    number: u64,
    state: PullState,
    url: String,
    is_draft: bool,
    is_cross_repository: bool,
    /// Its newest commit.
    head_ref_oid: String,
    /// The branch it goes into.
    base_ref_name: String,
    /// `None` where the repository doesn't require reviews.
    review_decision: Option<String>,
    latest_reviews: Option<Reviews>,
}

#[derive(Deserialize)]
struct Reviews {
    nodes: Vec<Review>,
}

#[derive(Deserialize)]
struct Review {
    state: String,
}

impl Node {
    fn into_pull(self, base: Option<String>, tip: String) -> PullRequest {
        let approved = self.approved();
        PullRequest { number: self.number, state: self.state, url: self.url, draft: self.is_draft, approved, base, tip }
    }

    /// GitHub's review decision; without one (reviews aren't required), each reviewer's latest
    /// review: an approval, and nobody asking for changes.
    fn approved(&self) -> bool {
        match self.review_decision.as_deref() {
            Some(decision) => decision == "APPROVED",
            None => {
                let states = self.latest_reviews.iter().flat_map(|r| &r.nodes).map(|r| r.state.as_str());
                let states: Vec<&str> = states.collect();
                states.contains(&"APPROVED") && !states.contains(&"CHANGES_REQUESTED")
            }
        }
    }
}

/// Each branch's pull requests, newest first.
fn parse(out: &str, branches: &[String]) -> Result<Vec<(String, Vec<Node>)>> {
    let json: serde_json::Value = serde_json::from_str(out).map_err(|e| e.to_string())?;
    let repository = &json["data"]["repository"];
    Ok(branches
        .iter()
        .enumerate()
        .map(|(i, branch)| {
            let nodes = serde_json::from_value(repository[format!("b{i}")]["nodes"].clone()).unwrap_or_default();
            (branch.clone(), nodes)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_each_branch() {
        let q = query(2);
        assert!(q.starts_with("query($owner: String!, $name: String!, $b0: String!, $b1: String!)"), "{q}");
        assert!(q.contains("b1: pullRequests(headRefName: $b1, first: 5"), "{q}");
    }

    /// The pull requests `find` would return, with `has_tip` saying which heads have the branch's commit.
    fn picked(out: &str, branches: &[String], has_tip: impl Fn(&str) -> bool) -> HashMap<String, PullRequest> {
        let parsed = parse(out, branches).unwrap();
        parsed.into_iter().filter_map(|(b, nodes)| pick(nodes, &has_tip).map(|n| (b, n.into_pull(None, "tip".into())))).collect()
    }

    fn node(number: u64, state: &str, head: &str, fork: bool) -> String {
        format!(r#"{{"number":{number},"state":"{state}","url":"u{number}","isDraft":false,"isCrossRepository":{fork},"headRefOid":"{head}","baseRefName":"main"}}"#)
    }

    #[test]
    fn takes_the_newest_pull_request_not_from_a_fork() {
        let out = format!(
            r#"{{"data":{{"repository":{{"b0":{{"nodes":[{},{}]}},"b1":{{"nodes":[]}},"b2":{{"nodes":[{}]}}}}}}}}"#,
            node(9, "OPEN", "h9", true),
            node(7, "CLOSED", "h7", false).replace(r#""isDraft":false"#, r#""isDraft":true"#),
            node(3, "MERGED", "h3", false),
        );
        let branches = ["feat/a", "feat/b", "feat/c"].map(String::from);
        let pulls = picked(&out, &branches, |_| true);
        assert_eq!(pulls.len(), 2);
        let closed = PullRequest { number: 7, state: PullState::Closed, url: "u7".into(), draft: true, approved: false, base: None, tip: "tip".into() };
        assert_eq!(pulls["feat/a"], closed);
        assert_eq!(pulls["feat/c"].state, PullState::Merged);
        assert_eq!(serde_json::to_string(&PullState::Closed).unwrap(), "\"closed\"");
    }

    #[test]
    fn skips_merged_pull_requests_without_the_branchs_commit() {
        // a: merged, but the branch has a commit that wasn't pushed in time. b: the same, with an
        // older open pull request. c: an open one counts whatever the branch has.
        let out = format!(
            r#"{{"data":{{"repository":{{"b0":{{"nodes":[{}]}},"b1":{{"nodes":[{},{}]}},"b2":{{"nodes":[{}]}}}}}}}}"#,
            node(5, "MERGED", "old", false),
            node(4, "MERGED", "old", false),
            node(2, "OPEN", "other", false),
            node(1, "OPEN", "old", false),
        );
        let branches = ["a", "b", "c"].map(String::from);
        let pulls = picked(&out, &branches, |head| head != "old");
        assert!(!pulls.contains_key("a"));
        assert_eq!(pulls["b"].number, 2);
        assert_eq!(pulls["c"].number, 1);
    }

    #[test]
    fn compares_stacked_branches_with_their_base() {
        let (root, wt, store) = crate::comments::tests::fixture("pull-bases");
        let repo = root.join("repo");
        let run = |args: &[&str]| assert!(std::process::Command::new("git").current_dir(&repo).args(args).status().unwrap().success());
        run(&["branch", "parent"]);
        assert_eq!(base_ref(&repo, "main", Some("main")), None);
        assert_eq!(base_ref(&repo, "main", Some("origin/main")), None);
        assert_eq!(base_ref(&repo, "parent", Some("main")).as_deref(), Some("parent"));
        assert_eq!(base_ref(&repo, "gone", Some("main")), None);

        let target = Target::of(&wt).unwrap();
        let branches = ["feat/x".to_string()];
        let pull = |base: Option<&str>| PullRequest { number: 1, state: PullState::Open, url: "u".into(), draft: false, approved: false, base: base.map(String::from), tip: "t".into() };
        store.keep_bases(&wt, &branches, &HashMap::from([("feat/x".to_string(), pull(Some("parent")))])).unwrap();
        assert_eq!(store.review_base(&target).as_deref(), Some("parent"));
        // Retargeted to the default branch, or the base branch is gone: back to the default branch.
        store.keep_bases(&wt, &branches, &HashMap::from([("feat/x".to_string(), pull(None))])).unwrap();
        assert_eq!(store.review_base(&target).as_deref(), Some("main"));
        store.keep_bases(&wt, &branches, &HashMap::from([("feat/x".to_string(), pull(Some("parent")))])).unwrap();
        run(&["branch", "-D", "parent"]);
        assert_eq!(store.review_base(&target).as_deref(), Some("main"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn reads_approval() {
        let pull = |review: &str| node(1, "OPEN", "h", false).replace('}', &format!(",{review}}}"));
        let out = format!(
            r#"{{"data":{{"repository":{{"b0":{{"nodes":[{}]}},"b1":{{"nodes":[{}]}},"b2":{{"nodes":[{}]}},"b3":{{"nodes":[{}]}}}}}}}}"#,
            pull(r#""reviewDecision":"APPROVED","latestReviews":{"nodes":[]}"#),
            pull(r#""reviewDecision":"REVIEW_REQUIRED","latestReviews":{"nodes":[{"state":"APPROVED"}]}"#),
            // Reviews not required: the reviewers' latest reviews decide.
            pull(r#""reviewDecision":null,"latestReviews":{"nodes":[{"state":"COMMENTED"},{"state":"APPROVED"}]}"#),
            pull(r#""reviewDecision":null,"latestReviews":{"nodes":[{"state":"APPROVED"},{"state":"CHANGES_REQUESTED"}]}"#),
        );
        let branches = ["a", "b", "c", "d"].map(String::from);
        let pulls = picked(&out, &branches, |_| true);
        let approved: Vec<bool> = branches.iter().map(|b| pulls[b].approved).collect();
        assert_eq!(approved, [true, false, true, false]);
    }
}
