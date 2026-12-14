//! Local pull requests: a branch an agent asked to have reviewed, with a title and a description,
//! before anything goes to GitHub. An agent opens one with `piccolo pr create` in the branch's
//! worktree; Piccolo lists it with the GitHub pull requests. One per branch of a repository.
//!
//! The repositories of local pull requests are also the ones Piccolo looks in for worktrees,
//! besides those added by hand (repos.rs): opening one is how a repository becomes known.

use crate::comments::{blocking, now_ms as now, sql, Store, Target};
use crate::git::{self, Result};
use crate::sessions::{self, Session};
use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;
use std::path::Path;

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS local_pulls (
        id INTEGER PRIMARY KEY,
        repo TEXT NOT NULL,
        branch TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        author_name TEXT,
        session_id TEXT,
        closed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (repo, branch)
    );";

const COLUMNS: &str = "id, repo, branch, title, body, author_name, closed, created_at, updated_at, session_id";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalPull {
    pub id: i64,
    /// The repository's main worktree, as the app identifies repositories.
    pub repo: String,
    pub branch: String,
    pub title: String,
    /// Markdown.
    pub body: String,
    /// The agent that opened it, by the name it gave.
    pub author_name: Option<String>,
    /// The agent session that opened it, when its environment said (sessions.rs's `Caller`): the
    /// one told when the pull request moves to GitHub.
    pub session_id: Option<String>,
    pub closed: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

impl LocalPull {
    fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            repo: r.get(1)?,
            branch: r.get(2)?,
            title: r.get(3)?,
            body: r.get(4)?,
            author_name: r.get(5)?,
            closed: r.get(6)?,
            created_at: r.get(7)?,
            updated_at: r.get(8)?,
            session_id: r.get(9)?,
        })
    }
}

/// A title on one line, without the spaces around it.
fn one_line(title: &str) -> String {
    title.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The branch a local pull request can be opened for: not a detached HEAD.
fn branch_of(target: &Target) -> Result<&str> {
    target.branch.as_deref().ok_or_else(|| "The worktree has no branch checked out (detached HEAD), so it can't have a pull request.".to_string())
}

impl Store {
    /// Every local pull request, newest first.
    pub fn local_pulls(&self) -> Result<Vec<LocalPull>> {
        let mut stmt = sql(self.conn.prepare(&format!("SELECT {COLUMNS} FROM local_pulls ORDER BY created_at DESC")))?;
        let rows = sql(stmt.query_map([], LocalPull::from_row))?;
        sql(rows.collect())
    }

    /// The local pull request of `target`'s branch, if it has one.
    pub fn local_pull(&self, target: &Target) -> Result<Option<LocalPull>> {
        let Some(branch) = target.branch.as_deref() else { return Ok(None) };
        sql(self
            .conn
            .query_row(&format!("SELECT {COLUMNS} FROM local_pulls WHERE repo = ?1 AND branch = ?2"), params![target.repo, branch], LocalPull::from_row)
            .optional())
    }

    fn local_pull_by_id(&self, id: i64) -> Result<LocalPull> {
        sql(self.conn.query_row(&format!("SELECT {COLUMNS} FROM local_pulls WHERE id = ?1"), [id], LocalPull::from_row))
    }

    /// Opens a pull request for `target`'s branch. A closed one is opened again with the new text;
    /// an open one is left as it is (an error says so).
    pub fn create_local_pull(&self, target: &Target, title: &str, body: &str, author_name: Option<&str>, session: Option<&str>) -> Result<LocalPull> {
        let branch = branch_of(target)?;
        let title = one_line(title);
        if title.is_empty() {
            return Err("A pull request needs a title.".into());
        }
        if let Some(existing) = self.local_pull(target)? {
            if !existing.closed {
                return Err(format!("{branch} already has a pull request: \"{}\". Change it with `piccolo pr edit`.", existing.title));
            }
            sql(self.conn.execute(
                "UPDATE local_pulls SET title = ?2, body = ?3, author_name = ?4, session_id = ?5, closed = 0, updated_at = ?6 WHERE id = ?1",
                params![existing.id, title, body.trim(), author_name, session, now()],
            ))?;
            return self.local_pull_by_id(existing.id);
        }
        let at = now();
        sql(self.conn.execute(
            "INSERT INTO local_pulls (repo, branch, title, body, author_name, session_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![target.repo, branch, title, body.trim(), author_name, session, at],
        ))?;
        self.local_pull_by_id(self.conn.last_insert_rowid())
    }

    /// Changes the title and/or the description; `None` keeps it.
    pub fn edit_local_pull(&self, id: i64, title: Option<&str>, body: Option<&str>) -> Result<LocalPull> {
        let current = self.local_pull_by_id(id)?;
        let title = title.map(one_line).unwrap_or(current.title);
        if title.is_empty() {
            return Err("A pull request needs a title.".into());
        }
        let body = body.map_or(current.body, |b| b.trim().to_string());
        sql(self.conn.execute("UPDATE local_pulls SET title = ?2, body = ?3, updated_at = ?4 WHERE id = ?1", params![id, title, body, now()]))?;
        self.local_pull_by_id(id)
    }

    pub fn set_local_pull_closed(&self, id: i64, closed: bool) -> Result<LocalPull> {
        sql(self.conn.execute("UPDATE local_pulls SET closed = ?2, updated_at = ?3 WHERE id = ?1", params![id, closed, now()]))?;
        self.local_pull_by_id(id)
    }

    /// The repositories that have local pull requests, in the order their first one was opened.
    pub fn local_pull_repos(&self) -> Result<Vec<String>> {
        let mut stmt = sql(self.conn.prepare("SELECT repo FROM local_pulls GROUP BY repo ORDER BY MIN(created_at)"))?;
        let rows = sql(stmt.query_map([], |r| r.get(0)))?;
        sql(rows.collect())
    }
}

#[tauri::command]
pub async fn list_local_pulls() -> Result<Vec<LocalPull>> {
    blocking(|| Store::open()?.local_pulls()).await
}

#[tauri::command]
pub async fn edit_local_pull(id: i64, title: Option<String>, body: Option<String>) -> Result<LocalPull> {
    blocking(move || Store::open()?.edit_local_pull(id, title.as_deref(), body.as_deref())).await
}

#[tauri::command]
pub async fn set_local_pull_closed(id: i64, closed: bool) -> Result<LocalPull> {
    blocking(move || Store::open()?.set_local_pull_closed(id, closed)).await
}

/**
 * Moves a local pull request to GitHub: pushes the branch from the worktree at `path`, opens a
 * draft pull request into `base` (the repository's default branch when `None`) with the same title
 * and description, closes the local one, and tells its agent (`tell_agents`). Resolves to the new
 * pull request's URL.
 */
#[tauri::command]
pub async fn create_github_pull(id: i64, path: String, base: Option<String>) -> Result<String> {
    blocking(move || {
        let store = Store::open()?;
        let pull = store.local_pull_by_id(id)?;
        let wt = Path::new(&path);
        let checked_out = git::git(wt, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default();
        if checked_out.trim() != pull.branch {
            return Err(format!("The worktree doesn't have {} checked out any more.", pull.branch));
        }
        git::push(wt)?;
        // `--x=value`, so a title or description starting with `-` isn't read as an option.
        let mut args = vec!["--draft".to_string(), format!("--head={}", pull.branch), format!("--title={}", pull.title), format!("--body={}", pull.body)];
        args.extend(base.map(|b| format!("--base={b}")));
        let args: Vec<&str> = ["pr", "create"].into_iter().chain(args.iter().map(String::as_str)).collect();
        let out = crate::pulls::gh(wt, &args)?
            .ok_or_else(|| "The GitHub CLI (gh) isn't installed. Install it with `brew install gh`, then run `gh auth login`.".to_string())?;
        let url = pull_url(&out).ok_or_else(|| format!("gh didn't say where the pull request is: {}", out.trim()))?;
        store.set_local_pull_closed(id, true)?;
        tell_agents(&store, &path, &pull, &url);
        Ok(url)
    })
    .await
}

/**
 * Tells the agent that opened the pull request that it's on GitHub now, so it doesn't push or
 * open one itself: the session that ran `piccolo pr create` when it can be reached, else the
 * sessions working in the worktree. In the background, as a Codex queue can take a while, and
 * as a courtesy: a session that can't be reached isn't told.
 */
fn tell_agents(store: &Store, path: &str, pull: &LocalPull, url: &str) {
    let Ok(sessions) = sessions::sessions_of(store, path) else { return };
    let told = sessions_to_tell(sessions, pull.session_id.as_deref());
    let text = moved_message(pull, url);
    std::thread::spawn(move || {
        for session in told {
            if let Err(e) = sessions::deliver(&session, &text) {
                eprintln!("Couldn't tell {} about the pull request: {e}", session.id);
            }
        }
    });
}

/// The sessions to tell: `author` if it's among the reachable ones, else those in the worktree itself.
fn sessions_to_tell(sessions: Vec<Session>, author: Option<&str>) -> Vec<Session> {
    let reachable: Vec<Session> = sessions.into_iter().filter(|s| s.reachable && s.running != Some(false)).collect();
    if let Some(author) = reachable.iter().find(|s| Some(s.id.as_str()) == author) {
        return vec![author.clone()];
    }
    reachable.into_iter().filter(|s| s.in_worktree).collect()
}

fn moved_message(pull: &LocalPull, url: &str) -> String {
    format!(
        "Piccolo: the reviewer pushed {} and opened the pull request \"{}\" on GitHub as a draft, with the same title and description: {url}. \
         The local pull request is closed. There's no need to push the branch or open a pull request yourself.",
        pull.branch, pull.title
    )
}

/// The pull request's URL in `gh pr create`'s output: its last line.
fn pull_url(out: &str) -> Option<String> {
    out.lines().map(str::trim).rev().find(|l| l.starts_with("https://") && l.contains("/pull/")).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::comments::tests::fixture;

    fn target(repo: &str, branch: Option<&str>) -> Target {
        Target { repo: repo.into(), branch: branch.map(str::to_string), worktree: format!("{repo}.wt") }
    }

    #[test]
    fn finds_the_new_pull_requests_url() {
        let out = "Warning: 1 uncommitted change\nhttps://github.com/o/r/pull/12\n";
        assert_eq!(pull_url(out).as_deref(), Some("https://github.com/o/r/pull/12"));
        assert_eq!(pull_url("nothing\n"), None);
    }

    #[test]
    fn tells_the_session_that_opened_it_or_those_in_the_worktree() {
        let ids = |sessions: Vec<Session>| sessions.into_iter().map(|s| s.id).collect::<Vec<_>>();
        let sessions = || {
            vec![
                Session::for_test("author", true, Some(true), false),
                Session::for_test("here", true, Some(true), true),
                Session::for_test("ended", true, Some(false), true),
                Session::for_test("unreachable", false, Some(true), true),
                Session::for_test("codex", true, None, true),
            ]
        };
        assert_eq!(ids(sessions_to_tell(sessions(), Some("author"))), ["author"]);
        assert_eq!(ids(sessions_to_tell(sessions(), Some("gone"))), ["here", "codex"]);
        assert_eq!(ids(sessions_to_tell(sessions(), None)), ["here", "codex"]);
    }

    #[test]
    fn opens_one_pull_request_per_branch() {
        let (root, _, store) = fixture("local-pulls");
        let feat = target("/src/app", Some("feat/x"));

        let pull = store.create_local_pull(&feat, "  Add   search ", "\nWhat it does\n", Some("codex"), Some("thread-1")).unwrap();
        assert_eq!((pull.title.as_str(), pull.body.as_str(), pull.author_name.as_deref(), pull.closed), ("Add search", "What it does", Some("codex"), false));
        assert_eq!(pull.session_id.as_deref(), Some("thread-1"));
        assert_eq!(store.local_pull(&feat).unwrap(), Some(pull.clone()));

        // A second one for the branch is refused while the first is open.
        assert!(store.create_local_pull(&feat, "Again", "", None, None).unwrap_err().contains("already has a pull request"));
        assert!(store.create_local_pull(&target("/src/app", None), "Detached", "", None, None).is_err());
        assert!(store.create_local_pull(&target("/src/app", Some("feat/y")), "  ", "", None, None).is_err());

        let edited = store.edit_local_pull(pull.id, None, Some("New text")).unwrap();
        assert_eq!((edited.title.as_str(), edited.body.as_str()), ("Add search", "New text"));
        assert!(store.edit_local_pull(pull.id, Some(" "), None).is_err());

        // Closed, it can be opened again, with new text.
        assert!(store.set_local_pull_closed(pull.id, true).unwrap().closed);
        let reopened = store.create_local_pull(&feat, "Search", "", None, None).unwrap();
        assert_eq!((reopened.id, reopened.title.as_str(), reopened.closed), (pull.id, "Search", false));

        store.create_local_pull(&target("/src/lib", Some("fix")), "Fix", "", None, None).unwrap();
        assert_eq!(store.local_pull_repos().unwrap(), ["/src/app", "/src/lib"]);
        assert_eq!(store.local_pulls().unwrap().len(), 2);

        std::fs::remove_dir_all(&root).unwrap();
    }
}
