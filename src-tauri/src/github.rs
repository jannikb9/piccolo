//! Reading GitHub with the GitHub CLI (`gh`) and the account it's signed in to, so Piccolo needs no
//! token of its own. The UI holds the GraphQL queries; this only runs them. It changes nothing on
//! GitHub except through the few mutations in `src/pulls/lib/mutations.json`, which the UI asks for by
//! name: labelling, marking ready or draft, closing or reopening, updating the
//! branch, merging, commenting, replying in code threads and resolving them, and reacting; and, as
//! GraphQL can't, rerunning a GitHub Actions job or a workflow run's failed jobs, and merging a pull
//! request of a stack, which only the REST API's asynchronous merge can. Approving and
//! anything else stay out of reach. A pull request's diff isn't in GraphQL, so repository paths of
//! the REST API can be read too, with GET only, and so can a GitHub Actions job's log, to find its
//! failed tests. The `piccolo` command answers comments added to a review from GitHub (`reply`).

use crate::comments::GithubSource;
use crate::programs;
use serde_json::{Map, Value};
use std::io::Write;
use std::process::{Command, Stdio};

/// The changes the UI may make, by name. The dev server reads the same file.
const MUTATIONS: &str = include_str!("../../src/pulls/lib/mutations.json");

/// Runs the GraphQL `query` with `variables` and returns its `data`.
#[tauri::command]
pub async fn github_query(query: String, variables: Map<String, Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run(&query, &variables)).await.map_err(|e| e.to_string())?
}

/// Runs the mutation called `name` in `src/pulls/lib/mutations.json` with `variables`.
#[tauri::command]
pub async fn github_mutation(name: String, variables: Map<String, Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || mutate(&name, &variables)).await.map_err(|e| e.to_string())?
}

/// Reads the REST API's `path` ("repos/owner/name/pulls/1/files?page=2") and returns its JSON.
#[tauri::command]
pub async fn github_rest(path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || rest(&path)).await.map_err(|e| e.to_string())?
}

/// Reads the log of GitHub Actions job `job` in `repo` ("owner/name"), as plain text.
#[tauri::command]
pub async fn github_job_log(repo: String, job: u64) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || job_log(&repo, job)).await.map_err(|e| e.to_string())?
}

/// Reruns GitHub Actions job `job` in `repo` and the jobs that need it.
#[tauri::command]
pub async fn github_rerun_job(repo: String, job: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || post(&repo, &format!("actions/jobs/{job}/rerun"))).await.map_err(|e| e.to_string())?
}

/// Reruns the failed and cancelled jobs of workflow run `run` in `repo`, and the jobs that need them.
#[tauri::command]
pub async fn github_rerun_failed(repo: String, run: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || post(&repo, &format!("actions/runs/{run}/rerun-failed-jobs"))).await.map_err(|e| e.to_string())?
}

/// Asks GitHub to merge pull request `number` of `repo` in the background, as a pull request of a
/// stack must be (with the open ones below it): GraphQL's merge refuses them. `request` takes only
/// the asynchronous merge's own fields. Returns GitHub's answer: `status` (pending, merged, enqueued
/// or failed) and `details`, also when it refuses because one is already pending or it can't merge.
#[tauri::command]
pub async fn github_merge_async(repo: String, number: u64, request: Map<String, Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || merge_async(&repo, number, &request)).await.map_err(|e| e.to_string())?
}

/// The fields of an asynchronous merge, and what each may be.
fn is_merge_request(request: &Map<String, Value>) -> bool {
    request.iter().all(|(key, value)| match key.as_str() {
        "commit_title" | "commit_message" => value.is_string(),
        "sha" => value.as_str().is_some_and(|s| s.len() == 40 && s.chars().all(|c| c.is_ascii_hexdigit())),
        "merge_method" => matches!(value.as_str(), Some("merge" | "squash" | "rebase")),
        "merge_action" => matches!(value.as_str(), Some("default" | "direct_merge" | "merge_queue")),
        "bypass_rules" => value.is_boolean(),
        _ => false,
    })
}

fn merge_async(repo: &str, number: u64, request: &Map<String, Value>) -> Result<Value, String> {
    if !is_repo(repo) {
        return Err("Not a repository".into());
    }
    if !is_merge_request(request) {
        return Err("Not a merge".into());
    }
    let mut child = Command::new(gh()?)
        .args(["api", "--method", "PUT", &format!("repos/{repo}/pulls/{number}/merge-async"), "--input", "-"])
        .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to run gh: {e}"))?;
    child.stdin.take().ok_or("failed to write to gh")?.write_all(Value::Object(request.clone()).to_string().as_bytes()).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    merge_answer(&String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr), out.status.success())
}

/// GitHub answers a merge that's already pending (409) or can't merge (400) with a result too, which
/// `gh` takes as a failure.
fn merge_answer(stdout: &str, stderr: &str, success: bool) -> Result<Value, String> {
    match serde_json::from_str::<Value>(stdout) {
        Ok(json) if json["status"].is_string() => Ok(json),
        _ => parse_rest(stdout, stderr, success),
    }
}

/// POSTs nothing to `repos/{repo}/{action}`; the callers above build the only actions there are.
fn post(repo: &str, action: &str) -> Result<(), String> {
    if !is_repo(repo) {
        return Err("Not a repository".into());
    }
    let out = Command::new(gh()?)
        .args(["api", "--method", "POST", &format!("repos/{repo}/{action}")])
        .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run gh: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    parse_rest(&String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr), false).map(|_| ())
}

/// An "owner/name", which can't climb out of `repos/` or add to the path.
fn is_repo(repo: &str) -> bool {
    let parts: Vec<&str> = repo.split('/').collect();
    parts.len() == 2 && parts.iter().all(|p| !p.is_empty() && !p.starts_with('.') && p.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)))
}

/// Logs are colored, and `gh` refuses to print escape sequences unless allowed to. A `gh` older
/// than that flag doesn't know it, and prints them anyway.
fn job_log(repo: &str, job: u64) -> Result<String, String> {
    if !is_repo(repo) {
        return Err("Not a repository".into());
    }
    let path = format!("repos/{repo}/actions/jobs/{job}/logs");
    let gh = gh()?;
    let read = |allow: bool| {
        let mut args = vec!["api", "--method", "GET"];
        if allow {
            args.push("--allow-escape-sequences");
        }
        args.push(&path);
        Command::new(&gh)
            .args(args)
            .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
            .env("GH_PROMPT_DISABLED", "1")
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("failed to run gh: {e}"))
    };
    let mut out = read(true)?;
    if !out.status.success() && String::from_utf8_lossy(&out.stderr).contains("unknown flag") {
        out = read(false)?;
    }
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() {
        return Ok(stdout);
    }
    parse_rest(&stdout, &String::from_utf8_lossy(&out.stderr), false).map(|_| String::new())
}

/// A repository's path with a plain query: no flags, placeholders or climbing out of `repos/`.
/// File paths in it are percent-encoded, but never as dots or slashes, which could climb too.
fn is_rest_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    path.starts_with("repos/")
        && path.chars().all(|c| c.is_ascii_alphanumeric() || "/._-?=&%".contains(c))
        && !path.split(['/', '?', '&']).any(|part| part == ".." || part == ".")
        && !lower.contains("%2e")
        && !lower.contains("%2f")
}

/// `gh api` reads with GET as long as no fields are given; the method is set anyway.
fn rest(path: &str) -> Result<Value, String> {
    if !is_rest_path(path) {
        return Err("Only repository reads can be run".into());
    }
    let out = Command::new(gh()?)
        .args(["api", "--method", "GET", path])
        .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run gh: {e}"))?;
    parse_rest(&String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr), out.status.success())
}

/// REST answers its errors as `{ "message": … }`, with gh exiting non-zero.
fn parse_rest(stdout: &str, stderr: &str, success: bool) -> Result<Value, String> {
    let json: Option<Value> = serde_json::from_str(stdout).ok();
    if success {
        return json.ok_or_else(|| "GitHub didn't answer".into());
    }
    let message = json.as_ref().and_then(|j| j["message"].as_str().map(String::from)).unwrap_or_else(|| stderr.trim().to_string());
    if message.contains("auth login") {
        return Err("gh isn't signed in to GitHub. Run `gh auth login` in a terminal.".into());
    }
    Err(if message.is_empty() { "GitHub didn't answer".into() } else { message })
}

/// Answers the comment `source` on GitHub, from the account `gh` is signed in to.
pub fn reply(source: &GithubSource, body: &str) -> Result<(), String> {
    let (name, variables) = reply_mutation(source, body);
    mutate(name, &variables).map(|_| ())
}

/// A code thread is answered in the thread. GitHub has no replies to other comments, so those are
/// answered with a comment on the pull request that links the one it's about.
fn reply_mutation(source: &GithubSource, body: &str) -> (&'static str, Map<String, Value>) {
    let (name, variables) = match &source.thread {
        Some(thread) => ("replyToThread", [("thread", thread.clone()), ("body", body.to_string())]),
        None => ("comment", [("id", source.pull.clone()), ("body", format!("> In reply to {}\n\n{body}", source.url))]),
    };
    (name, variables.into_iter().map(|(k, v)| (k.to_string(), Value::String(v))).collect())
}

fn mutation(name: &str) -> Option<String> {
    let all: Map<String, Value> = serde_json::from_str(MUTATIONS).ok()?;
    all.get(name)?.as_str().map(String::from)
}

fn gh() -> Result<std::path::PathBuf, String> {
    programs::find("gh").ok_or_else(|| "The GitHub CLI (gh) isn't installed. Install it with `brew install gh`, then run `gh auth login`.".into())
}

/// Mutations take lists (label ids), which `gh`'s `-f` can't pass, so the request goes as JSON on
/// stdin. Unlike a query, a mutation that reports any error failed.
fn mutate(name: &str, variables: &Map<String, Value>) -> Result<Value, String> {
    let document = mutation(name).ok_or_else(|| format!("Unknown change: {name}"))?;
    let body = serde_json::json!({ "query": document, "variables": variables }).to_string();
    let mut child = Command::new(gh()?)
        .args(["api", "graphql", "--input", "-"])
        .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to run gh: {e}"))?;
    child.stdin.take().ok_or("failed to write to gh")?.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if let Some(message) = serde_json::from_str::<Value>(&stdout).ok().and_then(|j| j["errors"][0]["message"].as_str().map(String::from)) {
        return Err(message);
    }
    parse(&stdout, &String::from_utf8_lossy(&out.stderr), out.status.success())
}

fn run(query: &str, variables: &Map<String, Value>) -> Result<Value, String> {
    if !is_read_only(query) {
        return Err("Only queries can be run".into());
    }
    let gh = gh()?;
    let out = Command::new(gh)
        .args(args(query, variables))
        .env("PATH", std::env::join_paths(programs::search_path()).unwrap_or_default())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run gh: {e}"))?;
    parse(&String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr), out.status.success())
}

/// `gh api graphql` arguments. Strings go as raw strings (`-f`): with `-F`, one starting with `@`
/// would be read as a file. Numbers and booleans go typed (`-F`).
fn args(query: &str, variables: &Map<String, Value>) -> Vec<String> {
    let mut args = vec!["api".into(), "graphql".into(), "-f".into(), format!("query={query}")];
    for (name, value) in variables {
        match value {
            Value::String(s) => args.extend(["-f".into(), format!("{name}={s}")]),
            Value::Number(_) | Value::Bool(_) => args.extend(["-F".into(), format!("{name}={value}")]),
            _ => {}
        }
    }
    args
}

/// A query document, not a mutation or subscription. Comments and whitespace may come first.
fn is_read_only(query: &str) -> bool {
    let body: String = query.lines().map(|l| l.split('#').next().unwrap_or("")).collect::<Vec<_>>().join("\n");
    let body = body.trim_start();
    !body.is_empty() && !body.starts_with("mutation") && !body.starts_with("subscription") && !body.contains("mutation ") && !body.contains("mutation{")
}

/// GitHub answers partial data with `errors` for things like a deleted repository; those are kept
/// as long as there's data. gh exits non-zero then, too.
fn parse(stdout: &str, stderr: &str, success: bool) -> Result<Value, String> {
    let json: Option<Value> = serde_json::from_str(stdout).ok();
    if let Some(data) = json.as_ref().map(|j| &j["data"]).filter(|d| d.is_object()) {
        return Ok(data.clone());
    }
    let message = json
        .as_ref()
        .and_then(|j| j["errors"][0]["message"].as_str().map(String::from))
        .unwrap_or_else(|| stderr.trim().to_string());
    if !success && message.contains("auth login") {
        return Err("gh isn't signed in to GitHub. Run `gh auth login` in a terminal.".into());
    }
    Err(if message.is_empty() { "GitHub didn't answer".into() } else { message })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn refuses_mutations() {
        assert!(is_read_only("query($n: Int!) { viewer { login } }"));
        assert!(is_read_only("{ viewer { login } }"));
        assert!(is_read_only("# a comment\nquery Q { viewer { login } }"));
        assert!(!is_read_only("mutation { addComment(input: {}) { clientMutationId } }"));
        assert!(!is_read_only("  mutation M { x }"));
        assert!(!is_read_only("query { a } mutation { b }"));
        assert!(!is_read_only(""));
    }

    #[test]
    fn knows_only_its_own_mutations() {
        for name in ["addLabels", "removeLabels", "markReady", "convertToDraft", "close", "reopen", "updateBranch", "comment", "replyToThread", "resolveThread", "unresolveThread", "addReaction", "removeReaction", "merge"] {
            assert!(mutation(name).is_some_and(|m| m.starts_with("mutation(")), "{name}");
        }
        assert_eq!(mutation("mergePullRequest"), None);
        assert_eq!(mutation("addPullRequestReview"), None);
        assert!(mutate("closePullRequest", &Map::new()).unwrap_err().contains("Unknown change"));
    }

    #[test]
    fn answers_threads_in_place_and_other_comments_with_a_link() {
        let mut source = GithubSource { pull: "PR_1".into(), thread: Some("PRRT_1".into()), url: "https://github.com/o/r/pull/1#c".into() };
        let (name, variables) = reply_mutation(&source, "Fixed");
        assert_eq!((name, Value::Object(variables)), ("replyToThread", json!({ "thread": "PRRT_1", "body": "Fixed" })));
        source.thread = None;
        let (name, variables) = reply_mutation(&source, "Fixed");
        let body = "> In reply to https://github.com/o/r/pull/1#c\n\nFixed";
        assert_eq!((name, Value::Object(variables)), ("comment", json!({ "id": "PR_1", "body": body })));
    }

    #[test]
    fn reads_only_repository_paths() {
        assert!(is_rest_path("repos/o/r/pulls/12/files?per_page=100&page=2"));
        assert!(is_rest_path("repos/o/r.js/commits/abc123"));
        assert!(is_rest_path("repos/o/r/contents/docs/My%20Notes..md?ref=abc"));
        assert!(!is_rest_path("repos/o/r/contents/%2E%2E/%2e%2e/user"));
        assert!(!is_rest_path("repos/o/r/contents/a%2Fb"));
        assert!(!is_rest_path("repos/o/r/./x"));
        assert!(!is_rest_path("user"));
        assert!(!is_rest_path("repos/o/r/../../user"));
        assert!(!is_rest_path("repos/{owner}/{repo}"));
        assert!(!is_rest_path("repos/o/r --method POST"));
        assert!(rest("graphql").unwrap_err().contains("Only repository reads"));
        assert_eq!(parse_rest(r#"{"message":"Not Found"}"#, "gh: Not Found (HTTP 404)", false), Err("Not Found".into()));
        assert_eq!(parse_rest("[1]", "", true), Ok(serde_json::json!([1])));
    }

    #[test]
    fn reads_logs_of_repositories_only() {
        assert!(is_repo("acme/web-apps"));
        assert!(is_repo("o/r.js"));
        assert!(!is_repo("o"));
        assert!(!is_repo("o/r/actions"));
        assert!(!is_repo("../r"));
        assert!(!is_repo("o/.."));
        assert!(!is_repo("o/r?x=1"));
        assert!(job_log("o/../../user", 1).unwrap_err().contains("Not a repository"));
        assert!(post("o/../../user", "actions/jobs/1/rerun").unwrap_err().contains("Not a repository"));
    }

    #[test]
    fn merges_asynchronously_with_its_own_fields_only() {
        let request = |v: Value| v.as_object().unwrap().clone();
        let sha = "0123456789abcdef0123456789abcdef01234567";
        assert!(is_merge_request(&request(json!({}))));
        assert!(is_merge_request(&request(json!({
            "merge_method": "squash", "merge_action": "direct_merge", "sha": sha, "bypass_rules": true, "commit_title": "Fix (#1)", "commit_message": ""
        }))));
        assert!(!is_merge_request(&request(json!({ "merge_method": "octopus" }))));
        assert!(!is_merge_request(&request(json!({ "sha": "HEAD" }))));
        assert!(!is_merge_request(&request(json!({ "bypass_rules": "true" }))));
        assert!(!is_merge_request(&request(json!({ "base": "main" }))));
        assert!(merge_async("o/../../user", 1, &Map::new()).unwrap_err().contains("Not a repository"));
        assert!(merge_async("o/r", 1, &request(json!({ "state": "closed" }))).unwrap_err().contains("Not a merge"));
        // A merge already pending, or one that can't be, is GitHub's answer, not a failure.
        let pending = r#"{"status":"pending","details":{"message":"Already pending","uuid":"u"}}"#;
        assert_eq!(merge_answer(pending, "gh: Conflict (HTTP 409)", false).unwrap()["details"]["uuid"], "u");
        assert_eq!(merge_answer(r#"{"message":"Not Found"}"#, "gh: Not Found (HTTP 404)", false), Err("Not Found".into()));
    }

    #[test]
    fn passes_strings_raw_and_numbers_typed() {
        let vars = json!({ "owner": "@me", "number": 12, "skip": null }).as_object().unwrap().clone();
        let args = args("query { x }", &vars);
        assert_eq!(args[..4], ["api", "graphql", "-f", "query=query { x }"].map(String::from));
        assert!(args.windows(2).any(|w| w == ["-F", "number=12"]));
        assert!(args.windows(2).any(|w| w == ["-f", "owner=@me"]));
        assert_eq!(args.len(), 8);
    }

    #[test]
    fn keeps_partial_data_and_reports_errors() {
        assert_eq!(parse(r#"{"data":{"a":1},"errors":[{"message":"x"}]}"#, "", false), Ok(json!({ "a": 1 })));
        assert_eq!(parse(r#"{"data":null,"errors":[{"message":"Not found"}]}"#, "", false), Err("Not found".into()));
        assert!(parse("", "To get started with GitHub CLI, please run:  gh auth login", false).unwrap_err().contains("gh auth login"));
    }

    /// Asks GitHub for real, through the `gh` found on the login shell's PATH: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn asks_github() {
        let vars = json!({ "owner": "cli", "name": "cli" }).as_object().unwrap().clone();
        let data = run("query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { name } }", &vars).unwrap();
        assert_eq!(data["repository"]["name"], "cli");
        assert!(data["viewer"]["login"].is_string());
    }
}
