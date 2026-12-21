//! The user's list of repositories and the Tauri commands the UI uses to read them.

use crate::comments::{self, Store, Target};
use crate::git::{self, ChangedFile, Commit, DiffOptions, DiffPatch, Result, Scope};
use crate::titles::auto_title;
use crate::watch::Watchers;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Instant;
use tauri::{AppHandle, State};
use tauri_plugin_store::StoreExt;

const STORE_FILE: &str = "settings.json";
const STORE_KEY: &str = "repos";

/// The repositories added to the app, read from its settings file, for the `piccolo` command
/// (which runs without the app).
pub fn saved_paths() -> Vec<String> {
    let file = crate::comments::app_data_dir().join(STORE_FILE);
    std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|settings| serde_json::from_value(settings.get(STORE_KEY)?.clone()).ok())
        .unwrap_or_default()
}

/// The repositories Piccolo looks in for worktrees: the ones added by hand (`added`), then those
/// of local pull requests (local_pulls.rs), which agents open with the `piccolo` command.
pub fn known_paths(added: &[String]) -> Vec<String> {
    let mut paths = added.to_vec();
    for repo in Store::open().and_then(|s| s.local_pull_repos()).unwrap_or_default() {
        if !paths.contains(&repo) {
            paths.push(repo);
        }
    }
    paths
}

/// Root paths of the main worktree of each added repository, in the order they were added.
pub struct Repos(Mutex<Vec<String>>);

impl Repos {
    pub fn load(app: &AppHandle) -> Self {
        let saved = app
            .store(STORE_FILE)
            .ok()
            .and_then(|store| store.get(STORE_KEY))
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default();
        Self(Mutex::new(saved))
    }

    pub fn paths(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }

    fn update(&self, app: &AppHandle, f: impl FnOnce(&mut Vec<String>)) -> Result<()> {
        let mut paths = self.0.lock().unwrap();
        f(&mut paths);
        let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
        store.set(STORE_KEY, serde_json::json!(*paths));
        store.save().map_err(|e| e.to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    /// The repository's root path doubles as its id.
    id: String,
    name: String,
    path: String,
    default_branch: Option<String>,
    /// The default branch's commit: whether a worktree is merged is asked again when it moves.
    default_branch_head: Option<String>,
    worktrees: Vec<WorktreeInfo>,
    /// Set when the repository can't be read, e.g. it was moved or deleted.
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    /// The worktree's path doubles as its id.
    id: String,
    repo_id: String,
    path: String,
    name: String,
    branch: Option<String>,
    /// Its name made from the branch, shown when it has no local pull request.
    auto_title: String,
    head: String,
    is_main: bool,
    dirty: bool,
    /// Commits its branch has that the remote branch doesn't; `None` while the branch isn't on the remote.
    unpushed: Option<u32>,
    updated_at: u64,
}

fn folder_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned())
}

/// The uncommitted changes last read for each worktree, by its path. A file edit can change
/// nothing else about a worktree, so its next reading needs only `git status` again, and the other
/// worktrees need none.
#[derive(Default)]
struct Statuses {
    read: HashMap<String, ReadStatus>,
    /// When each worktree's files last changed, as its watcher saw it.
    changed: HashMap<String, Instant>,
}

struct ReadStatus {
    /// The commit it was read at: a commit or a checkout changes it.
    head: String,
    paths: Vec<String>,
    /// When `git status` started.
    at: Instant,
}

fn statuses() -> &'static Mutex<Statuses> {
    static STATUSES: OnceLock<Mutex<Statuses>> = OnceLock::new();
    STATUSES.get_or_init(Default::default)
}

/// The worktree's files changed (watch.rs): its status is read again next time.
pub fn files_changed(worktree: &str) {
    statuses().lock().unwrap().changed.insert(worktree.to_string(), Instant::now());
}

impl Statuses {
    /// The changed paths read for `worktree` at `head`, unless its files changed since.
    fn get(&self, worktree: &str, head: &str) -> Option<Vec<String>> {
        let read = self.read.get(worktree).filter(|r| r.head == head)?;
        let changed_since = self.changed.get(worktree).is_some_and(|at| *at >= read.at);
        (!changed_since).then(|| read.paths.clone())
    }
}

/// Reads the repository at `path`. Its worktree list and branches are read every time (one
/// command each); `git status` only for worktrees that changed, among the `watched` ones (those
/// whose changes are seen, see watch.rs).
fn load_repo(path: &str, watched: &HashSet<String>) -> RepoInfo {
    let mut repo = RepoInfo {
        id: path.to_string(),
        name: folder_name(path),
        path: path.to_string(),
        default_branch: None,
        default_branch_head: None,
        worktrees: Vec::new(),
        error: None,
    };
    if !Path::new(path).is_dir() {
        repo.error = Some("Folder not found".into());
        return repo;
    }
    let entries = match git::list_worktrees(Path::new(path)) {
        Ok(entries) => entries,
        Err(e) => {
            repo.error = Some(e);
            return repo;
        }
    };
    repo.default_branch = git::known_default_branch(Path::new(path));
    let branches = git::branches(Path::new(path), repo.default_branch.as_deref()).unwrap_or_default();
    repo.default_branch_head = branches.base_head.clone();

    let usable: Vec<_> = entries
        .into_iter()
        .enumerate()
        .filter(|(_, e)| !e.bare && !e.prunable)
        .collect();
    let known: Vec<Option<Vec<String>>> = {
        let statuses = statuses().lock().unwrap();
        usable.iter().map(|(_, e)| if watched.contains(&e.path) { statuses.get(&e.path, &e.head) } else { None }).collect()
    };
    // `git status` is the slow part; run it for the worktrees that need it at once.
    let paths: Vec<Option<Vec<String>>> = thread::scope(|s| {
        let reads: Vec<_> = usable
            .iter()
            .zip(&known)
            .map(|((_, e), known)| {
                known.is_none().then(|| {
                    s.spawn(|| {
                        let at = Instant::now();
                        let paths = git::changed_paths(Path::new(&e.path)).ok()?;
                        if watched.contains(&e.path) {
                            let read = ReadStatus { head: e.head.clone(), paths: paths.clone(), at };
                            statuses().lock().unwrap().read.insert(e.path.clone(), read);
                        }
                        Some(paths)
                    })
                })
            })
            .collect();
        reads
            .into_iter()
            .zip(known)
            .map(|(read, known)| known.or_else(|| read.and_then(|r| r.join().ok().flatten())))
            .collect()
    });
    repo.worktrees = usable
        .iter()
        .zip(paths)
        .map(|((index, e), paths)| {
            let status = paths.map(|p| git::status_of(Path::new(&e.path), &p));
            let target = Target { repo: path.to_string(), branch: e.branch.clone(), worktree: e.path.clone() };
            WorktreeInfo {
                id: e.path.clone(),
                repo_id: path.to_string(),
                path: e.path.clone(),
                name: folder_name(&e.path),
                branch: e.branch.clone(),
                auto_title: auto_title(&target),
                head: e.head.chars().take(7).collect(),
                is_main: *index == 0,
                dirty: status.as_ref().is_some_and(|s| s.dirty),
                unpushed: e.branch.as_ref().and_then(|b| branches.unpushed.get(b).copied().flatten()),
                updated_at: status.map_or(0, |s| s.updated_at),
            }
        })
        .collect();
    repo
}

pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// The added repositories and those of local pull requests (see [`known_paths`]); one first seen
/// here is watched from now on.
#[tauri::command]
pub async fn list_repos(app: AppHandle, repos: State<'_, Repos>, watchers: State<'_, Watchers>) -> Result<Vec<RepoInfo>> {
    let added = repos.paths();
    let paths = blocking(move || Ok(known_paths(&added))).await?;
    for path in &paths {
        watchers.watch_new(&app, path);
    }
    let watched = watchers.watched_trees();
    blocking(move || {
        Ok(thread::scope(|s| {
            let handles: Vec<_> = paths.iter().map(|p| s.spawn(|| load_repo(p, &watched))).collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        }))
    })
    .await
}

#[tauri::command]
pub async fn add_repo(
    app: AppHandle,
    repos: State<'_, Repos>,
    watchers: State<'_, Watchers>,
    path: String,
) -> Result<String> {
    // Any folder inside any worktree resolves to the repository's main worktree.
    let root = blocking(move || {
        let entries = git::list_worktrees(Path::new(&path))
            .map_err(|_| format!("{path} is not inside a git repository"))?;
        entries.first().map(|e| e.path.clone()).ok_or_else(|| "No worktrees found".to_string())
    })
    .await?;

    if !repos.paths().contains(&root) {
        repos.update(&app, |paths| paths.push(root.clone()))?;
        watchers.watch(&app, &root);
    }
    Ok(root)
}

/// Whether the worktree's commits are in the base branch, so it can go.
#[tauri::command]
pub async fn worktree_merged(path: String, base: Option<String>) -> Result<bool> {
    blocking(move || Ok(base.is_some_and(|base| git::is_merged(Path::new(&path), &base)))).await
}

#[tauri::command]
pub async fn changed_files(
    path: String,
    base: Option<String>,
    scope: Scope,
    options: DiffOptions,
) -> Result<Vec<ChangedFile>> {
    blocking(move || git::changed_files(Path::new(&path), base.as_deref(), scope, options)).await
}

#[tauri::command]
/// `reveal`: resolved threads whose lines the diff shows too.
pub async fn diff_patch(
    path: String,
    base: Option<String>,
    scope: Scope,
    options: DiffOptions,
    reveal: Vec<i64>,
) -> Result<DiffPatch> {
    blocking(move || {
        let wt = Path::new(&path);
        git::diff_patch(wt, base.as_deref(), scope, options, |range| comments::thread_lines(wt, range, &reveal))
    })
    .await
}

/// The branch's own commits, newest first.
#[tauri::command]
pub async fn commits(path: String, base: Option<String>) -> Result<Vec<Commit>> {
    blocking(move || git::commits(Path::new(&path), base.as_deref())).await
}

/// Pushes the worktree's branch, see [`git::push`].
#[tauri::command]
pub async fn push_worktree(path: String) -> Result<()> {
    blocking(move || git::push(Path::new(&path))).await
}

/// Checks out the default branch in the worktree, see [`git::switch_to_default`]; resolves to its name.
#[tauri::command]
pub async fn switch_to_default(path: String) -> Result<String> {
    blocking(move || git::switch_to_default(Path::new(&path))).await
}

#[tauri::command]
pub async fn remove_worktree(repo: String, path: String, force: bool) -> Result<()> {
    blocking(move || git::remove_worktree(Path::new(&repo), &path, force)).await
}

/// Full contents of one file on both sides of a diff, for expanding unchanged lines.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersions {
    old: Option<String>,
    new: Option<String>,
}

#[tauri::command]
pub async fn file_versions(
    path: String,
    old_rev: String,
    new_rev: Option<String>,
    old_path: String,
    new_path: String,
) -> Result<FileVersions> {
    blocking(move || {
        let wt = Path::new(&path);
        Ok(FileVersions {
            old: git::file_contents(wt, Some(&old_rev), &old_path)?,
            new: git::file_contents(wt, new_rev.as_deref(), &new_path)?,
        })
    })
    .await
}
