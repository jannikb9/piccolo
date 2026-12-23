//! The `piccolo` command: lets an agent open pull requests, and read, answer and write review comments on them.
//! It's the app binary itself, run with a subcommand (the app links it onto the PATH).

use crate::comments::{self, Author, By, ExcerptRow, GithubSource, LineRange, NewThread, Side, Store, Target, Thread};
use crate::git::{self, DiffOptions, DiffRange, LineKind, Result, Scope};
use crate::github;
use crate::local_pulls::LocalPull;
use crate::links;
use crate::pulls;
use crate::repos;
use crate::requests::Kind;
use crate::sessions::{shell_quote, Caller};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const HELP: &str = "\
piccolo — open a pull request for the current branch in Piccolo, and read, answer and write
review comments on it

Usage:
  piccolo pr create --title <title> <description>
                                     Open a local pull request for the branch, so it shows in
                                     Piccolo to be reviewed: a title on one line, and a description
                                     in Markdown (- reads it from stdin). It stays on this computer
  piccolo pr edit [--title <title>] [<description>]
                                     Change the branch's pull request
  piccolo pr view [--json]           Show the branch's pull request
  piccolo pr close                   Close the branch's pull request (`pr create` opens it again)
  piccolo comments [<id>...] [--all] [--json]
                                     Open comments on this branch (--all includes resolved ones),
                                     or only the ones whose ids are given
  piccolo reply [--github] <id> <message>
                                     Reply to a comment (--github: one that came from GitHub is
                                     answered there, too, from the user's account)
  piccolo thumbs-up <id>             Give the user's latest message in a comment a thumbs up:
                                     you agree and have nothing to add
  piccolo comment <file>:<line>[-<end>] [--removed] <message>
                                     Comment on lines of a file as it is now (--removed: lines the
                                     branch removed, numbered as in the base version)
  piccolo comment --general <message>
                                     Comment on the branch as a whole, not on particular lines
  piccolo done [--implement]         Say you've finished reviewing the branch (--implement:
                                     addressing comments on it)
  piccolo resolve <id>               Mark a comment resolved
  piccolo reopen <id>                Reopen a resolved comment
  piccolo guide                      How to review this branch as an agent
  piccolo guide --request <id>       How to do what Piccolo asked you for, which you take on
  piccolo guide --implement [<id>...]
                                     How to address the open comments on this branch (or only
                                     the ones whose ids are given)

Commands work on the pull request of the branch checked out in the current folder. From elsewhere,
`--pr <pull request>` names it by its branch, its link on GitHub, or its number there (in its
repository), and `--request <id>` is the one Piccolo asked you about; file paths are then relative
to its worktree. Comment ids are enough by themselves.

A message of `-` (or none) is read from stdin. `--as <name>` signs a reply, comment or review with
the agent's name (e.g. codex); without it, PICCOLO_AUTHOR is used, or `claude` inside Claude Code
and `codex` inside Codex. Agents other than those set PICCOLO_SESSION to a name for their session,
so Piccolo can tell what it has seen and send it comments.

Comments are shown in Piccolo, on the branch's pull request.";

/// Runs the command line if the process was started with a subcommand; returns its exit code.
pub fn run_if_command() -> Option<i32> {
    let args = std::env::args().skip(1).collect();
    let (on, args) = match On::take(args) {
        Ok(taken) => taken,
        Err(e) => {
            eprintln!("piccolo: {e}");
            return Some(1);
        }
    };
    let command = args.first().map(String::as_str).unwrap_or_default();
    if !matches!(command, "pr" | "comments" | "reply" | "thumbs-up" | "comment" | "done" | "resolve" | "reopen" | "guide" | "help" | "--help" | "-h") {
        // Those options only belong to the command line; without a command it's the app being launched.
        if on == On::Here && !is_short_option(command) {
            return None;
        }
        eprintln!("piccolo: missing command\n\n{HELP}");
        return Some(1);
    }
    let caller = Caller::from_env();
    let result = Folder::resolve(on, command, &args[1..]).and_then(|folder| {
        note_session(&folder, caller.as_ref());
        run(command, &args[1..], &folder, caller.as_ref())
    });
    Some(match result {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("piccolo: {e}");
            1
        }
    })
}

/// Run inside an agent's session, records that the session works on this worktree, so the app
/// lists it with the worktree's sessions even when it runs in a folder above it. Best effort: the
/// command itself doesn't depend on it.
fn note_session(folder: &Folder, caller: Option<&Caller>) {
    let Some(caller) = caller else { return };
    if let (Ok(target), Ok(store)) = (folder.target(), Store::open()) {
        let _ = store.note_session(caller, &target.worktree);
    }
}

/// What a command is about, as its options say.
#[derive(Debug, Clone, PartialEq)]
enum On {
    /// The branch checked out in the current folder.
    Here,
    /// `--pr <branch, link or number>`
    Pull(String),
    /// `--request <id>`: the pull request Piccolo asked about.
    Request(i64),
}

impl On {
    /// Removes `--pr <pull request>` and `--request <id>` from anywhere in the arguments.
    fn take(args: Vec<String>) -> Result<(Self, Vec<String>)> {
        let mut on = Self::Here;
        let mut rest = Vec::new();
        let mut iter = args.into_iter();
        while let Some(arg) = iter.next() {
            if arg != "--pr" && arg != "--request" {
                rest.push(arg);
                continue;
            }
            let value = iter.next().ok_or_else(|| format!("{arg} needs a value"))?;
            if on != Self::Here {
                return Err("give one --pr or --request".into());
            }
            on = if arg == "--pr" { Self::Pull(value) } else { Self::Request(request_id(&value)?) };
        }
        Ok((on, rest))
    }
}

/// The folder a command works in: the current one, or the worktree of the pull request it names.
struct Folder {
    path: PathBuf,
    on: On,
}

impl Folder {
    fn resolve(on: On, command: &str, args: &[String]) -> Result<Self> {
        let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
        let path = match &on {
            On::Pull(name) => find_pull(&cwd, name)?,
            On::Request(id) => checkout(&Store::open()?.request_target(*id)?)?,
            On::Here => match commented_target(command, args) {
                // Answering a comment needs no checkout, reading the code it's on does.
                Some(target) if matches!(command, "comments" | "guide") => checkout(&target)?,
                Some(target) => checkout(&target).unwrap_or(cwd),
                None => cwd,
            },
        };
        Ok(Self { path, on })
    }

    fn target(&self) -> Result<Target> {
        Target::of(&self.path).map_err(|_| {
            format!("{} isn't inside a git repository; name the pull request with --pr <branch or link>", self.path.display())
        })
    }

    fn request(&self) -> Option<i64> {
        if let On::Request(id) = self.on { Some(id) } else { None }
    }

    /// How a suggested `piccolo` command names this pull request, or nothing in its own folder.
    fn option(&self) -> String {
        match &self.on {
            On::Here => String::new(),
            On::Pull(name) => format!(" --pr {}", shell_quote(name)),
            On::Request(id) => format!(" --request {id}"),
        }
    }
}

/// The branch of the first comment whose id is given to `command`, if it takes ids.
fn commented_target(command: &str, args: &[String]) -> Option<Target> {
    if !matches!(command, "comments" | "guide" | "reply" | "thumbs-up" | "resolve" | "reopen") {
        return None;
    }
    let args = Args::parse(args, &["--as", "--all", "--json", "--implement", "--github"]).ok()?;
    let count = if matches!(command, "comments" | "guide") { args.positional.len() } else { 1 };
    let ids = args.positional.iter().take(count).filter_map(|id| thread_id(std::slice::from_ref(id)).ok());
    let store = Store::open().ok()?;
    ids.into_iter().find_map(|id| store.thread_target(id).ok())
}

/// The worktree that has `target`'s branch now: the one it had, or another it's checked out in since.
fn checkout(target: &Target) -> Result<PathBuf> {
    let worktree = PathBuf::from(&target.worktree);
    let Some(branch) = target.branch.as_deref() else {
        return if worktree.is_dir() { Ok(worktree) } else { Err(format!("the worktree {} is gone", target.worktree)) };
    };
    let mut found = worktrees_on(&target.repo, branch);
    let at = found.iter().position(|path| *path == worktree).unwrap_or(0);
    if found.is_empty() {
        return Err(format!("{branch} isn't checked out in a worktree of {}; check it out first", target.repo));
    }
    Ok(found.swap_remove(at))
}

/// The worktrees of the repository at `repo` that have `branch` checked out.
fn worktrees_on(repo: &str, branch: &str) -> Vec<PathBuf> {
    let entries = git::list_worktrees(Path::new(repo)).unwrap_or_default();
    entries.into_iter().filter(|e| !e.bare && !e.prunable && e.branch.as_deref() == Some(branch)).map(|e| e.path.into()).collect()
}

/// The worktree of the pull request `name`: its link on GitHub, its number there in the current
/// folder's repository, or its branch, there or else in another repository Piccolo knows.
fn find_pull(cwd: &Path, name: &str) -> Result<PathBuf> {
    let here = Target::of(cwd).ok().map(|t| t.repo);
    let known = || repos::known_paths(&repos::saved_paths());
    let number = name.trim_start_matches('#').parse::<u64>().ok();
    if let Some(link) = links::parse_pull_url(name) {
        let paths: Vec<String> = here.into_iter().chain(known()).collect();
        let (repo, _) = links::find_known_repo(&paths, &link.slug())?.ok_or_else(|| format!("Piccolo doesn't know a repository for {}", link.slug()))?;
        let branch = links::pull_head(Path::new(&repo), &link.slug(), link.number)?.branch(link.number);
        return worktree_of(&repo, &branch);
    }
    if let Some(number) = number {
        let repo = here.ok_or("a pull request's number only says which one in its repository; give its link or its branch")?;
        let slug = links::repo_slug(Path::new(&repo)).ok_or_else(|| format!("{repo} has no GitHub remote; name the pull request by its branch"))?;
        let branch = links::pull_head(Path::new(&repo), &slug, number)?.branch(number);
        return worktree_of(&repo, &branch);
    }
    find_branch(here.as_deref(), &known(), name)
}

fn worktree_of(repo: &str, branch: &str) -> Result<PathBuf> {
    checkout(&Target { repo: repo.into(), branch: Some(branch.into()), worktree: String::new() })
}

/// The worktree on `branch` in the repository `here`, else in one of `repos`.
fn find_branch(here: Option<&str>, repos: &[String], branch: &str) -> Result<PathBuf> {
    if let Some(path) = here.and_then(|repo| worktrees_on(repo, branch).into_iter().next()) {
        return Ok(path);
    }
    let mut found: Vec<PathBuf> = repos.iter().flat_map(|repo| worktrees_on(repo, branch)).collect();
    found.sort();
    found.dedup();
    match found.len() {
        1 => Ok(found.remove(0)),
        0 => Err(format!("no pull request {branch}: it isn't a branch checked out in a repository Piccolo knows, nor a link to a pull request on GitHub")),
        _ => Err(format!("{branch} is a branch in several repositories; run this in the one you mean")),
    }
}

/// Reviews are of pull requests: without one, nobody would see the comments. When GitHub can't be
/// asked, the branch gets the benefit of the doubt.
fn need_pull(store: &Store, target: &Target) -> Result<()> {
    let Some(branch) = target.branch.as_deref() else {
        return Err(format!("{} has no pull request: check out a branch first", target.label()));
    };
    // Pull requests from forks are checked out as `pr/<number>` (links.rs).
    let fork = branch.strip_prefix("pr/").is_some_and(|n| n.parse::<u64>().is_ok());
    if fork || store.local_pull(target)?.is_some() {
        return Ok(());
    }
    let repo = Path::new(&target.repo);
    if links::repo_slug(repo).is_none() {
        return Err(no_pull(target));
    }
    match pulls::find(repo, &[branch.to_string()]) {
        Ok(found) if found.is_empty() => Err(no_pull(target)),
        _ => Ok(()),
    }
}

fn no_pull(target: &Target) -> String {
    format!("{} has no pull request yet; open one from its worktree with `piccolo pr create --title <title> <description>`", target.label())
}

/// The comments `ids` name have to be on `target`'s branch; ones deleted since are passed over.
fn same_pull(store: &Store, target: &Target, ids: &[i64]) -> Result<()> {
    let on = store.threads(target, true)?;
    match ids.iter().find(|id| !on.iter().any(|t| t.id == **id) && store.thread(**id).is_ok()) {
        Some(id) => Err(format!("#{id} isn't on {}; ask for the comments of one pull request at a time", target.label())),
        None => Ok(()),
    }
}

fn run(command: &str, args: &[String], folder: &Folder, caller: Option<&Caller>) -> Result<()> {
    let session = caller.map(|c| c.id.as_str());
    match command {
        "pr" => pull_request(args, folder),
        "comments" => {
            let args = Args::parse(args, &["--all", "--json"])?;
            let only = args.positional.iter().map(|id| thread_id(std::slice::from_ref(id))).collect::<Result<Vec<_>>>()?;
            list(folder, &only, args.has("--all"), args.has("--json"), session)
        }
        "reply" => {
            let args = Args::parse(args, &["--as", "--github"])?;
            let id = thread_id(&args.positional)?;
            let body = message(&args.positional[1..])?;
            let name = agent_name(args.value("--as"))?;
            let by = By { author: Author::Agent, name: name.as_deref(), session };
            let mut store = Store::open()?;
            if args.has("--github") {
                reply_on_github(&mut store, id, by, &body, github::reply)?;
                println!("Replied to #{id}, on GitHub too.");
            } else {
                store.reply(id, by, &body, &[])?;
                println!("Replied to #{id}.");
            }
            Ok(())
        }
        "thumbs-up" => {
            let args = Args::parse(args, &["--as"])?;
            let id = thread_id(&args.positional)?;
            let name = agent_name(args.value("--as"))?.ok_or("say who you are: --as <your name>")?;
            Store::open()?.agent_thumbs_up(id, &name)?;
            println!("Gave the user's comment on #{id} a thumbs up.");
            Ok(())
        }
        "comment" => {
            let args = Args::parse(args, &["--as", "--removed", "--general"])?;
            let name = agent_name(args.value("--as"))?;
            let by = By { author: Author::Agent, name: name.as_deref(), session };
            if args.has("--general") {
                if args.has("--removed") {
                    return Err("a general comment isn't on lines, so it can't be on removed ones".into());
                }
                let body = message(&args.positional)?;
                let target = folder.target()?;
                let mut store = Store::open()?;
                if folder.request().is_none() {
                    need_pull(&store, &target)?;
                }
                let id = store.add_general_thread(&target, by, &body, &[])?;
                println!("Commented on {} (#{id}).", target.label());
                return Ok(());
            }
            let location = args.positional.first().ok_or_else(|| format!("missing <file>:<line>\n\n{HELP}"))?;
            let body = message(&args.positional[1..])?;
            let side = if args.has("--removed") { Side::Deletions } else { Side::Additions };
            let mut store = Store::open()?;
            if folder.request().is_none() {
                need_pull(&store, &folder.target()?)?;
            }
            println!("{}", add_comment(&mut store, &folder.path, location, side, &body, by)?);
            Ok(())
        }
        "done" => {
            let args = Args::parse(args, &["--as", "--implement"])?;
            if !args.positional.is_empty() {
                return Err("`done` takes no message: post anything left to say as a comment first".into());
            }
            let name = agent_name(args.value("--as"))?.ok_or("say who you are: --as <your name>")?;
            let kind = if args.has("--implement") { Kind::Implement } else { Kind::Review };
            let target = folder.target()?;
            let done = Store::open()?.finish_request(&target, kind, &name, session, folder.request())?;
            let count = |one: &str, many: &str| match done.comments {
                0 => format!("no {many}"),
                1 => format!("1 {one}"),
                n => format!("{n} {many}"),
            };
            match done.kind {
                Kind::Review => println!("Finished your review of {} with {}.", target.label(), count("comment", "comments")),
                Kind::Implement => println!("Finished addressing the comments on {}, with {}.", target.label(), count("reply", "replies")),
                Kind::Describe => println!("Finished with the description of {}.", target.label()),
            }
            Ok(())
        }
        "resolve" | "reopen" => {
            let id = thread_id(args)?;
            Store::open()?.set_resolved(id, command == "resolve")?;
            println!("{} #{id}.", if command == "resolve" { "Resolved" } else { "Reopened" });
            Ok(())
        }
        "guide" => {
            let args = Args::parse(args, &["--implement"])?;
            let target = folder.target()?;
            let via = folder.option();
            let store = Store::open()?;
            let base = store.review_base(&target);
            let known = agent_name(None)?.is_some();
            if let Some(id) = folder.request() {
                let request = store.start_request(&target, id, caller)?;
                if request.kind == Kind::Implement {
                    let github = from_github(&store.threads(&target, false)?, &request.threads);
                    print!("{}", implement_guide(&target, &via, &request.threads, &github, known));
                    return Ok(());
                }
                if request.kind == Kind::Describe {
                    print!("{}", describe_guide(&target, base.as_deref(), &via, request.pull.as_deref(), known)?);
                    return Ok(());
                }
                let previous = store.previous_review(&target, &request.agent, request.session_id.as_deref(), request.id)?;
                print!("{}", guide(&target, base.as_deref(), &via, previous.and_then(|p| p.head).as_deref(), known)?);
                return Ok(());
            }
            if args.has("--implement") {
                let only = args.positional.iter().map(|id| thread_id(std::slice::from_ref(id))).collect::<Result<Vec<_>>>()?;
                if only.is_empty() {
                    need_pull(&store, &target)?;
                }
                same_pull(&store, &target, &only)?;
                let github = from_github(&store.threads(&target, false)?, &only);
                print!("{}", implement_guide(&target, &via, &only, &github, known));
            } else {
                need_pull(&store, &target)?;
                print!("{}", guide(&target, base.as_deref(), &via, None, known)?);
            }
            Ok(())
        }
        _ => {
            println!("{HELP}");
            Ok(())
        }
    }
}

/// Answers thread `id` on GitHub with `post`, then in Piccolo, so nothing is recorded as said when
/// GitHub didn't take it.
fn reply_on_github(store: &mut Store, id: i64, by: By, body: &str, post: impl Fn(&GithubSource, &str) -> Result<()>) -> Result<()> {
    let source = store.thread(id)?.github.ok_or_else(|| format!("#{id} didn't come from GitHub; reply without --github"))?;
    let body = body.trim();
    if body.is_empty() {
        return Err("A reply can't be empty".into());
    }
    post(&source, body).map_err(|e| format!("couldn't reply on GitHub, so nothing was posted: {e}"))?;
    store.reply(id, by, body, &[]).map_err(|e| format!("replied on GitHub, but not in Piccolo (reply again without --github): {e}"))
}

/// The ids of `threads` that came from GitHub, among `only` (all of them when empty).
fn from_github(threads: &[Thread], only: &[i64]) -> Vec<i64> {
    threads.iter().filter(|t| t.github.is_some() && (only.is_empty() || only.contains(&t.id))).map(|t| t.id).collect()
}

fn hashes(ids: &[i64]) -> String {
    ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(", ")
}

/// `piccolo pr <create|edit|view|close>`: the local pull request of the folder's branch.
fn pull_request(args: &[String], folder: &Folder) -> Result<()> {
    let (sub, rest) = args.split_first().ok_or_else(|| format!("missing pr command: create, edit, view or close\n\n{HELP}"))?;
    let target = folder.target()?;
    let store = Store::open()?;
    let existing = || -> Result<LocalPull> {
        store.local_pull(&target)?.ok_or_else(|| format!("{} has no local pull request; open one with `piccolo pr create{} --title <title> <description>`", target.label(), folder.option()))
    };
    // A description is only read from stdin when asked for with `-`: waiting on a terminal would hang.
    let description = |words: &[String]| -> Result<Option<String>> {
        match words {
            [] => Ok(None),
            [dash] if dash == "-" => message(words).map(Some),
            _ => Ok(Some(words.join(" "))),
        }
    };
    match sub.as_str() {
        "create" => {
            let args = Args::parse(rest, &["--title", "--as"])?;
            let title = args.value("--title").ok_or("say what the pull request is: --title <title>")?;
            let body = description(&args.positional)?
                .ok_or("describe the pull request after the title: what changed and why, in Markdown (- reads it from stdin)")?;
            let base = git::default_branch(Path::new(&target.repo));
            if let (Some(branch), Some(base)) = (target.branch.as_deref(), base.as_deref()) {
                if branch == base.trim_start_matches("origin/") {
                    return Err(format!("{branch} is the repository's default branch, which pull requests go into; open one from the branch with the changes"));
                }
            }
            let name = agent_name(args.value("--as"))?;
            let pull = store.create_local_pull(&target, &title, &body, name.as_deref(), Caller::from_env().map(|c| c.id).as_deref())?;
            println!("Opened the pull request \"{}\" for {}. It shows in Piccolo, to be reviewed there.", pull.title, target.label());
        }
        "edit" => {
            let args = Args::parse(rest, &["--title"])?;
            let body = description(&args.positional)?;
            let title = args.value("--title");
            if title.is_none() && body.is_none() {
                return Err("nothing to change: give --title <title>, a description, or both".into());
            }
            let pull = store.edit_local_pull(existing()?.id, title.as_deref(), body.as_deref())?;
            println!("Changed the pull request \"{}\".", pull.title);
        }
        "view" => {
            let args = Args::parse(rest, &["--json"])?;
            let pull = existing()?;
            if args.has("--json") {
                println!("{}", serde_json::to_string_pretty(&pull).map_err(|e| e.to_string())?);
            } else {
                let state = if pull.closed { "closed" } else { "open" };
                println!("{}\n{} · {state}\n\n{}", pull.title, pull.branch, pull.body);
            }
        }
        "close" => {
            let pull = store.set_local_pull_closed(existing()?.id, true)?;
            println!("Closed the pull request \"{}\".", pull.title);
        }
        other => return Err(format!("unknown pr command {other}: create, edit, view or close")),
    }
    Ok(())
}

/// Options that take a value.
const VALUED: &[&str] = &["--as", "--title"];

/// A command's arguments: the options it takes, and the rest in order.
struct Args {
    positional: Vec<String>,
    flags: Vec<String>,
    /// Values of options in `VALUED`.
    values: HashMap<String, String>,
}

impl Args {
    fn parse(args: &[String], allowed: &[&str]) -> Result<Self> {
        let mut parsed = Self { positional: Vec::new(), flags: Vec::new(), values: HashMap::new() };
        let mut iter = args.iter();
        while let Some(arg) = iter.next() {
            if is_short_option(arg) {
                return Err(format!("unknown option {arg}\n\n{HELP}"));
            }
            if arg.starts_with("--") && arg.len() > 2 {
                if !allowed.contains(&arg.as_str()) {
                    return Err(format!("unknown option {arg}\n\n{HELP}"));
                }
                if VALUED.contains(&arg.as_str()) {
                    let value = iter.next().ok_or_else(|| format!("{arg} needs a value"))?;
                    parsed.values.insert(arg.clone(), value.clone());
                } else {
                    parsed.flags.push(arg.clone());
                }
            } else {
                parsed.positional.push(arg.clone());
            }
        }
        Ok(parsed)
    }

    fn has(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f == flag)
    }

    fn value(&self, option: &str) -> Option<String> {
        self.values.get(option).cloned()
    }
}

/// `-x`: `piccolo` has none, so one isn't taken for text to post.
fn is_short_option(arg: &str) -> bool {
    matches!(arg.as_bytes(), [b'-', letter] if letter.is_ascii_alphabetic())
}

fn request_id(arg: &str) -> Result<i64> {
    arg.trim_start_matches('#').parse().map_err(|_| format!("not a review request id: {arg}"))
}

fn thread_id(args: &[String]) -> Result<i64> {
    let arg = args.first().ok_or_else(|| format!("missing comment id\n\n{HELP}"))?;
    arg.trim_start_matches('#').parse().map_err(|_| format!("not a comment id: {arg}"))
}

/// The message given after the other arguments, or read from stdin when it's `-` or missing.
fn message(words: &[String]) -> Result<String> {
    let mut body = words.join(" ");
    if body.is_empty() || body == "-" {
        body.clear();
        std::io::stdin().read_to_string(&mut body).map_err(|e| e.to_string())?;
    }
    Ok(body)
}

/// The agent's name: `--as`, else `PICCOLO_AUTHOR`, else `claude` when run by Claude Code and
/// `codex` by Codex.
fn agent_name(given: Option<String>) -> Result<Option<String>> {
    let name = given
        .or_else(|| std::env::var("PICCOLO_AUTHOR").ok().filter(|n| !n.trim().is_empty()))
        .or_else(|| std::env::var_os("CLAUDECODE").map(|_| "claude".to_string()))
        .or_else(|| std::env::var_os("CODEX_THREAD_ID").map(|_| "codex".to_string()));
    let Some(name) = name else { return Ok(None) };
    let name = name.trim().to_lowercase();
    let valid = (1..=32).contains(&name.len())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !valid {
        return Err(format!("not a usable name: {name} (letters, digits, - _ . and at most 32 characters)"));
    }
    Ok(Some(name))
}

/// How a message's author is shown: `User`, or the agent's name (`Codex`), or `Agent`.
fn author_label(author: Author, name: Option<&str>) -> String {
    match (author, name) {
        (Author::Reviewer, _) => "User".into(),
        (Author::Agent, Some(name)) => {
            let mut chars = name.chars();
            chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
        }
        (Author::Agent, None) => "Agent".into(),
    }
}

/// Prints the comments; a session that lists them has seen them.
fn list(folder: &Folder, only: &[i64], include_resolved: bool, json: bool, session: Option<&str>) -> Result<()> {
    let target = folder.target()?;
    let store = Store::open()?;
    same_pull(&store, &target, only)?;
    let mut threads = store.threads(&target, include_resolved || !only.is_empty())?;
    if !only.is_empty() {
        threads.retain(|t| only.contains(&t.id));
    }
    if let Some(session) = session {
        store.mark_seen(session, &threads.iter().map(|t| t.id).collect::<Vec<_>>())?;
    }
    comments::locate_in_worktree(&mut threads, Path::new(&target.worktree));
    if json {
        println!("{}", serde_json::to_string_pretty(&threads).map_err(|e| e.to_string())?);
    } else {
        print!("{}", format_threads(&target, &threads, include_resolved));
    }
    Ok(())
}

/// Starts a thread on `<file>:<line>[-<end>]`, against the same diff the app shows by default:
/// everything since the branch forked from its base, uncommitted work included.
fn add_comment(store: &mut Store, cwd: &Path, location: &str, side: Side, body: &str, by: By) -> Result<String> {
    let (file, lines) = location
        .rsplit_once(':')
        .ok_or_else(|| format!("expected <file>:<line> or <file>:<start>-<end>, not {location}"))?;
    let (start, end) = parse_lines(lines).ok_or_else(|| format!("not a line or line range: {lines}"))?;
    let target = Target::of(cwd).map_err(|_| format!("{} isn't inside a git repository", cwd.display()))?;
    let wt = Path::new(&target.worktree);
    let path = worktree_path(wt, cwd, file)?;

    let base = store.review_base(&target);
    let range = DiffRange::resolve(wt, base.as_deref(), &Scope::All)?;
    let old_path = git::changed_files(wt, base.as_deref(), Scope::All, DiffOptions::default())?
        .into_iter()
        .find(|f| f.path == path)
        .and_then(|f| f.old_path);
    let new = NewThread {
        by,
        path: &path,
        old_path: old_path.as_deref(),
        range: LineRange { start_side: side, start_line: start, end_side: side, end_line: end },
        body,
        images: &[],
    };
    let id = store.add_thread(&target, wt, &range, new)?;
    Ok(format!("Commented on {path}:{} (#{id}).", self::lines(start, end)))
}

/// `12` or `12-14`, top line first.
fn parse_lines(lines: &str) -> Option<(u32, u32)> {
    let (a, b) = lines.split_once('-').unwrap_or((lines, lines));
    let (a, b): (u32, u32) = (a.trim().parse().ok()?, b.trim().parse().ok()?);
    (a > 0 && b > 0).then(|| (a.min(b), a.max(b)))
}

/// `file` (relative to `cwd`, or absolute) as a path relative to the worktree, as git names it.
/// Works for files that no longer exist, which removed lines are on.
fn worktree_path(wt: &Path, cwd: &Path, file: &str) -> Result<String> {
    let outside = || format!("{file} isn't inside the worktree {}", wt.display());
    let relative: PathBuf = if Path::new(file).is_absolute() {
        let file = Path::new(file);
        match file.strip_prefix(wt) {
            Ok(rest) => rest.to_path_buf(),
            // The worktree path is canonical; the file's may go through a symlink (/tmp).
            Err(_) => file.canonicalize().ok().and_then(|f| f.strip_prefix(wt).ok().map(Path::to_path_buf)).ok_or_else(outside)?,
        }
    } else {
        let prefix = git::git(cwd, &["rev-parse", "--show-prefix"])?;
        Path::new(prefix.trim()).join(file)
    };
    let mut parts: Vec<String> = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            Component::ParentDir => {
                parts.pop().ok_or_else(outside)?;
            }
            Component::CurDir => {}
            _ => return Err(outside()),
        }
    }
    if parts.is_empty() {
        return Err(format!("{file} is a folder, not a file"));
    }
    Ok(parts.join("/"))
}

/// Instructions for an agent reviewing the branch, with this branch's base and commands filled in.
/// `via` is how suggested commands name the pull request (` --request 7`), or empty in its folder;
/// `since` the commit the agent's previous review of the branch was asked at. `known` when Piccolo
/// can tell which agent it is, so it needn't sign.
fn guide(target: &Target, base: Option<&str>, via: &str, since: Option<&str>, known: bool) -> Result<String> {
    let (git, against, diff) = diff_commands(target, base, via)?;
    let relative_to = if via.is_empty() { "the current folder" } else { "the worktree" };
    let again = match since {
        Some(since) => format!(" You reviewed it before: start with what changed since, `{git} diff {since}`, and check that your comments were addressed."),
        None => String::new(),
    };
    Ok(format!(
        "\
# Reviewing {branch}

Review the changes on {branch} in {worktree} {against}. Don't change any files.{again}

1. Read the diff: `{diff}`. New files that aren't committed are only in `{git} status --short` (??); read those whole, and the surrounding code where you need it.
2. Read what's been said: `piccolo comments{via} --all`. Don't repeat a point, even a resolved or dismissed one. In open threads, answer what you can from the code (`piccolo reply <id> \"...\"`), give the user's comments you agree with a thumbs up (`piccolo thumbs-up <id>`), and otherwise reply only to add something or disagree. Check the code first.
3. Comment on what's wrong: `piccolo comment{via} <file>:<line> \"...\"`. Use `<file>:<start>-<end>` for a range, `--removed` for lines the branch removed (with their old numbers), `--general` instead of a file for the change as a whole, and `-` as the message to read a long one from stdin. Paths start at {relative_to}; line numbers are those of the file as it is now.
   Look for bugs, missed cases, risky behaviour, unclear names or structure, and tests that don't test what they claim. One issue per comment: what's wrong, why, and a fix. No praise or linter nits.
4. Run `piccolo done{via}` once at the end, even without comments.
5. End with one line in the chat: how many comments you left, and the most important point.
{sign}",
        branch = target.label(),
        worktree = target.worktree,
        sign = sign(known),
    ))
}

/// For a guide: git as run on `target`'s worktree, what its changes are against, and the command
/// that shows them.
fn diff_commands(target: &Target, base: Option<&str>, via: &str) -> Result<(String, String, String)> {
    let git = if via.is_empty() { "git".to_string() } else { format!("git -C {}", shell_quote(&target.worktree)) };
    let (against, diff) = match base {
        Some(base) => (format!("against {base}"), format!("{git} diff {}", git::merge_base(Path::new(&target.worktree), base)?)),
        None => ("that aren't committed (it has no base branch to compare with)".to_string(), format!("{git} diff HEAD")),
    };
    Ok((git, against, diff))
}

/// Instructions for an agent asked to bring the pull request's description up to date: the one on
/// GitHub at `pull`, else the local one. The rest as for [`guide`].
fn describe_guide(target: &Target, base: Option<&str>, via: &str, pull: Option<&str>, known: bool) -> Result<String> {
    let (git, against, diff) = diff_commands(target, base, via)?;
    let (read, write) = match pull {
        Some(url) => (format!("gh pr view {url} --json title,body"), format!("gh pr edit {url} --body-file -")),
        None => (format!("piccolo pr view{via}"), format!("piccolo pr edit{via} -")),
    };
    let sign = if known { "" } else { "\nAdd `--as <your name>` (e.g. `--as gemini`) to `done`, so the user sees who it was.\n" };
    Ok(format!(
        "\
# Updating the description of {branch}'s pull request

Check the pull request's description against the changes on {branch} in {worktree} {against}, and update it where it no longer fits. Don't change any files, the title or anything else on the pull request.

1. Read the description: `{read}`.
2. Read the changes: `{diff}`. New files that aren't committed are only in `{git} status --short` (??).
3. Look for what's wrong or out of date, what's missing that a reviewer needs (what changed and why), and what's no longer part of the change. Use what you know from working on it, but don't claim anything you haven't checked.
4. If something needs to change, write the whole new description in Markdown to the stdin of `{write}`. Keep its structure, language and tone, and everything that's still right, word for word: links, images, checklists, HTML comments and what the user wrote. Keep it short. If it's fine as it is, leave it.
5. Run `piccolo done{via}` once at the end, even if nothing needed changing.
6. End with one line in the chat: what you changed in the description, or that it still fits.
{sign}",
        branch = target.label(),
        worktree = target.worktree,
    ))
}

/// Asks an agent Piccolo can't recognise to say who it is.
fn sign(known: bool) -> &'static str {
    if known { "" } else { "\nAdd `--as <your name>` (e.g. `--as gemini`) to `comment`, `reply`, `thumbs-up` and `done`, so the user sees who wrote what.\n" }
}

/// Instructions for an agent addressing comments on the branch: `threads` (every open one when
/// empty), of which `github` came from GitHub. `via` is how suggested commands name the pull
/// request (` --request 7`), or empty in its folder; `known` as for [`guide`].
fn implement_guide(target: &Target, via: &str, threads: &[i64], github: &[i64], known: bool) -> String {
    let ids: String = threads.iter().map(|id| format!(" {id}")).collect();
    let which = match threads {
        [] => "the open review comments".to_string(),
        [id] => format!("review comment #{id}"),
        ids => format!("review comments {}", hashes(ids)),
    };
    // Comment ids are enough; a request also says what's finished.
    let list = if ids.is_empty() { via } else { &ids };
    let done = if via.starts_with(" --request") { "" } else { " --implement" };
    let on_github = if github.is_empty() {
        String::new()
    } else {
        format!(
            "\n   - From GitHub: {}. Reply to these with `piccolo reply --github <id> \"...\"`, which posts there, too, from the user's account, for the whole team to read. Say what you changed, or why nothing needs to change, and don't claim it's pushed. Questions for the user go without `--github`.",
            hashes(github)
        )
    };
    format!(
        "\
# Addressing review comments on {branch}

Address {which} on {branch} in {worktree}.

1. Read them: `piccolo comments{list}`. `>` marks the commented lines, and \"outdated\" means the code has changed since. Open every attached image: the comment may not make sense without it.
2. Make the changes in that worktree. If a comment is unclear or you disagree, leave the code alone and say so in your reply. Comments signed by another agent are a second opinion: apply them when they're right.
3. Commit your changes. Don't push.
4. Reply to every comment, short and concrete: `piccolo reply <id> \"<what you changed, or your question>\"`. Don't resolve any: the user does, after checking.{on_github}
5. Run `piccolo done{via}{done}` once at the end, even if nothing needed changing.
6. End with one line in the chat, e.g. \"I applied all the changes and answered the comments\" (or \"…except #3, where I asked a question\").
{sign}",
        branch = target.label(),
        worktree = target.worktree,
        sign = sign(known),
    )
}

/// Markdown for an agent: each thread with the code it's about. How to answer is in the guides.
fn format_threads(target: &Target, threads: &[Thread], include_resolved: bool) -> String {
    let (branch, worktree) = (target.label(), &target.worktree);
    let what = if include_resolved { "review comments" } else { "open review comments" };
    if threads.is_empty() {
        return format!("No {what} on {branch} in {worktree}.\n");
    }
    // Agents often work from outside the worktree, so say where the relative paths start.
    let mut out = format!("# Review comments on {branch}\n\nWorktree: {worktree} (file paths below are relative to it)\n\n");
    let count = threads.len();
    out.push_str(&format!(
        "{count} {}. Line numbers refer to the files as they are now; the code shown is what was commented on.\n",
        if count == 1 { what.trim_end_matches('s').to_string() } else { what.to_string() },
    ));
    for thread in threads {
        out.push_str(&format!("\n## #{} · {}", thread.id, location(thread)));
        if thread.dismissed {
            out.push_str(" (dismissed: the user decided it needs no action)");
        } else if thread.resolved {
            out.push_str(" (resolved)");
        }
        out.push('\n');
        if let Some(source) = &thread.github {
            out.push_str(&format!("From GitHub: {}\n", source.url));
        }
        // General comments have no code to show.
        if !thread.excerpt.is_empty() {
            out.push('\n');
            out.push_str(&format_excerpt(&thread.excerpt));
        }
        for message in &thread.messages {
            let who = author_label(message.author, message.author_name.as_deref());
            let body = message.body.trim();
            let gap = if body.is_empty() { "" } else { " " };
            let edited = if message.edited_at.is_some() { " (edited)" } else { "" };
            out.push_str(&format!("\n**{who}{edited}:**{gap}{body}\n"));
            if message.thumbs_up {
                out.push_str("The user gave this a thumbs up.\n");
            }
            for name in &message.liked_by {
                out.push_str(&format!("{} gave this a thumbs up.\n", author_label(Author::Agent, Some(name))));
            }
            for image in &message.attachments {
                out.push_str(&format!("Attached image ({}×{}): {}\n", image.width, image.height, image.path));
            }
        }
    }
    out
}

fn lines(start: u32, end: u32) -> String {
    if start == end {
        format!("{start}")
    } else {
        format!("{start}-{end}")
    }
}

fn describe(range: &LineRange) -> String {
    let (start, end) = (range.start_line, range.end_line);
    let side = |s: Side| if s == Side::Deletions { "removed" } else { "new" };
    if range.start_side != range.end_side {
        return format!("{} line {start} to {} line {end}", side(range.start_side), side(range.end_side));
    }
    let prefix = if range.start_side == Side::Deletions { "removed " } else { "" };
    let noun = if start == end { "line" } else { "lines" };
    format!("{prefix}{noun} {}", lines(start, end))
}

fn location(thread: &Thread) -> String {
    let (Some(path), Some(range)) = (&thread.path, thread.range) else {
        return "General comment (on the branch as a whole)".into();
    };
    match &thread.position {
        None => format!("{path} (outdated: the code changed since this comment on {})", describe(&range)),
        Some(p) if p.start_side == Side::Additions && p.end_side == Side::Additions => {
            let moved = if *p != range {
                format!(" (was {} when commented)", lines(range.start_line, range.end_line))
            } else {
                String::new()
            };
            format!("{path}:{}{moved}", lines(p.start_line, p.end_line))
        }
        Some(p) => format!("{path}, {}", describe(p)),
    }
}

/// The snapshot as numbered diff lines; commented lines are marked with `>`.
fn format_excerpt(rows: &[ExcerptRow]) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let fence = if rows.iter().any(|r| r.text.contains("```")) { "````" } else { "```" };
    let width = rows.iter().filter_map(|r| r.new.max(r.old)).max().unwrap_or(0).to_string().len();
    let mut out = format!("{fence}\n");
    for row in rows {
        let (sign, number) = match row.kind {
            LineKind::Add => ('+', row.new),
            LineKind::Del => ('-', row.old),
            LineKind::Context => (' ', row.new),
        };
        let marker = if row.commented { '>' } else { ' ' };
        let number = number.map(|n| n.to_string()).unwrap_or_default();
        out.push_str(format!("{marker} {sign} {number:>width$} │ {}", row.text).trim_end());
        out.push('\n');
    }
    out.push_str(fence);
    out.push('\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn describes_ranges() {
        let r = |ss, s, es, e| LineRange { start_side: ss, start_line: s, end_side: es, end_line: e };
        assert_eq!(describe(&r(Side::Additions, 4, Side::Additions, 4)), "line 4");
        assert_eq!(describe(&r(Side::Additions, 4, Side::Additions, 6)), "lines 4-6");
        assert_eq!(describe(&r(Side::Deletions, 4, Side::Deletions, 4)), "removed line 4");
        assert_eq!(describe(&r(Side::Deletions, 3, Side::Additions, 5)), "removed line 3 to new line 5");
    }

    #[test]
    fn names_the_worktree() {
        let target = Target { repo: "/r".into(), branch: Some("feat/x".into()), worktree: "/wt/feat".into() };
        assert_eq!(format_threads(&target, &[], false), "No open review comments on feat/x in /wt/feat.\n");
    }

    #[test]
    fn formats_excerpts() {
        let row = |kind, old, new, text: &str, commented| ExcerptRow { kind, old, new, text: text.into(), commented };
        let out = format_excerpt(&[
            row(LineKind::Context, Some(9), Some(9), "  a", false),
            row(LineKind::Del, Some(10), None, "  b", true),
            row(LineKind::Add, None, Some(10), "  c", true),
        ]);
        assert_eq!(out, "```\n     9 │   a\n> - 10 │   b\n> + 10 │   c\n```\n");
    }

    #[test]
    fn parses_line_ranges_and_names() {
        assert_eq!(parse_lines("12"), Some((12, 12)));
        assert_eq!(parse_lines("14-12"), Some((12, 14)));
        assert_eq!(parse_lines("0"), None);
        assert_eq!(parse_lines("a-3"), None);
        assert_eq!(agent_name(Some(" Codex ".into())).unwrap().as_deref(), Some("codex"));
        assert!(agent_name(Some("two words".into())).is_err());
        assert_eq!(author_label(Author::Agent, Some("codex")), "Codex");
        assert_eq!(author_label(Author::Agent, None), "Agent");
        assert_eq!(author_label(Author::Reviewer, None), "User");
    }

    #[test]
    fn agents_comment_on_lines_of_the_branch() {
        use crate::comments::tests::fixture;

        let (root, wt, mut store) = fixture("cli-comment");
        fs::create_dir_all(wt.join("src")).unwrap();
        fs::write(wt.join("src/new.rs"), "fn a() {}\nfn b() {}\n").unwrap();
        let comment = |store: &mut Store, cwd: &Path, location: &str, side: Side| {
            add_comment(store, cwd, location, side, "Why?", By::agent(Some("codex")))
        };

        // Changed, unchanged and untracked lines, with paths relative to the current folder.
        assert_eq!(comment(&mut store, &wt, "a.txt:3-4", Side::Additions).unwrap(), "Commented on a.txt:3-4 (#1).");
        comment(&mut store, &wt, "a.txt:6", Side::Additions).unwrap();
        comment(&mut store, &wt.join("src"), "new.rs:2", Side::Additions).unwrap();
        comment(&mut store, &wt.join("src"), "../a.txt:3", Side::Deletions).unwrap();

        let threads = store.threads(&Target::of(&wt).unwrap(), false).unwrap();
        let summary: Vec<_> = threads
            .iter()
            .map(|t| {
                let range = t.range.unwrap();
                (t.path.as_deref().unwrap(), range.start_side, range.start_line, range.end_line)
            })
            .collect();
        assert_eq!(
            summary,
            [("a.txt", Side::Deletions, 3, 3), ("a.txt", Side::Additions, 3, 4), ("a.txt", Side::Additions, 6, 6), ("src/new.rs", Side::Additions, 2, 2)]
        );
        let first = &threads[1].messages[0];
        assert_eq!((first.author, first.author_name.as_deref(), first.body.as_str()), (Author::Agent, Some("codex"), "Why?"));
        let out = format_threads(&Target::of(&wt).unwrap(), &threads, false);
        assert!(out.contains("**Codex:** Why?"), "{out}");

        // An agent's thumbs up on the reviewer's comment is listed under it.
        add_comment(&mut store, &wt, "a.txt:5", Side::Additions, "Is this needed?", By::REVIEWER).unwrap();
        let mine = store.threads(&Target::of(&wt).unwrap(), false).unwrap().iter().find(|t| t.messages[0].author == Author::Reviewer).unwrap().id;
        store.agent_thumbs_up(mine, "claude").unwrap();
        let threads = store.threads(&Target::of(&wt).unwrap(), false).unwrap();
        let out = format_threads(&Target::of(&wt).unwrap(), &threads, false);
        assert!(out.contains("**User:** Is this needed?\nClaude gave this a thumbs up.\n"), "{out}");

        // Lines that aren't there, and paths outside the worktree.
        let error = comment(&mut store, &wt, "a.txt:40", Side::Additions).unwrap_err();
        assert_eq!(error, "a.txt has no line 40 (any more)");
        assert!(comment(&mut store, &wt, "../elsewhere.txt:1", Side::Additions).unwrap_err().contains("isn't inside the worktree"));
        assert!(comment(&mut store, &wt, "a.txt", Side::Additions).is_err());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn lists_general_comments_first() {
        use crate::comments::tests::fixture;

        let (root, wt, mut store) = fixture("cli-general");
        let target = Target::of(&wt).unwrap();
        add_comment(&mut store, &wt, "a.txt:3", Side::Additions, "Why?", By::REVIEWER).unwrap();
        let codex = By::agent(Some("codex"));
        let id = store.add_general_thread(&target, codex, "The parser and the UI change belong in separate PRs.", &[]).unwrap();

        let threads = store.threads(&target, false).unwrap();
        let out = format_threads(&target, &threads, false);
        let expected = format!(
            "\n## #{id} · General comment (on the branch as a whole)\n\n**Codex:** The parser and the UI change belong in separate PRs.\n\n## #"
        );
        assert!(out.contains(&expected), "{out}");
        assert!(out.contains("· a.txt:3\n\n```\n"), "{out}");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn answers_comments_from_github_there_first() {
        use crate::comments::tests::fixture;

        let (root, wt, mut store) = fixture("cli-github");
        let target = Target::of(&wt).unwrap();
        let mine = store.add_general_thread(&target, By::REVIEWER, "Split this", &[]).unwrap();
        let bots = store.add_general_thread(&target, By::REVIEWER, "Robin commented on GitHub", &[]).unwrap();
        let source = GithubSource { pull: "PR_1".into(), thread: None, url: "https://github.com/o/r/pull/1#c".into() };
        store.set_github_source(bots, &source).unwrap();
        let claude = By::agent(Some("claude"));

        // GitHub refusing it, or a comment that isn't from there, leaves nothing behind.
        assert!(reply_on_github(&mut store, bots, claude, "Fixed", |_, _| Err("offline".into())).unwrap_err().contains("offline"));
        assert!(reply_on_github(&mut store, mine, claude, "Fixed", |_, _| panic!("posted")).unwrap_err().contains("didn't come from GitHub"));
        assert!(reply_on_github(&mut store, bots, claude, " ", |_, _| panic!("posted")).is_err());
        assert_eq!(store.thread(bots).unwrap().messages.len(), 1);

        reply_on_github(&mut store, bots, claude, " Fixed\n", |to, body| {
            assert_eq!((to, body), (&source, "Fixed"));
            Ok(())
        })
        .unwrap();
        assert_eq!(store.thread(bots).unwrap().messages[1].body, "Fixed");

        let threads = store.threads(&target, false).unwrap();
        assert_eq!((from_github(&threads, &[]), from_github(&threads, &[mine])), (vec![bots], vec![]));
        let out = format_threads(&target, &threads, false);
        assert!(out.contains("From GitHub: https://github.com/o/r/pull/1#c\n"), "{out}");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn guides_reviewers_with_the_branch_base() {
        use crate::comments::tests::fixture;

        let (root, wt, _) = fixture("cli-guide");
        let target = Target::of(&wt).unwrap();
        let has = |text: &str, parts: &[&str]| parts.iter().for_each(|part| assert!(text.contains(part), "{part}: {text}"));
        let in_worktree = guide(&target, Some("main"), "", None, true).unwrap();
        assert!(in_worktree.starts_with("# Reviewing feat/x\n"), "{in_worktree}");
        has(&in_worktree, &["against main.", "`git status --short`", "`piccolo comment <file>:<line> ", "`piccolo done`", "Paths start at the current folder"]);
        assert!(!in_worktree.contains("reviewed it before") && !in_worktree.contains("--as"), "{in_worktree}");

        // Asked for by Piccolo, the commands that need the pull request name the request, and git the worktree.
        let asked = guide(&target, Some("main"), " --request 7", Some("0123456789abcdef"), true).unwrap();
        let git = format!("git -C {}", shell_quote(&target.worktree));
        has(&asked, &["`piccolo comment --request 7 <file>:<line> ", "`piccolo comments --request 7 --all`", "`piccolo done --request 7`", "`piccolo reply <id> "]);
        has(&asked, &["Paths start at the worktree", &format!("`{git} status --short`"), &format!("`{git} diff 0123456789abcdef`")]);

        // Addressing comments: the ones asked about, finished with the request; or all open ones.
        let asked = implement_guide(&target, " --request 8", &[3, 5], &[5], true);
        assert!(asked.starts_with("# Addressing review comments on feat/x\n"), "{asked}");
        has(&asked, &["Address review comments #3, #5 on feat/x", "`piccolo comments 3 5`", "`piccolo reply <id> ", "`piccolo done --request 8`", "Commit your changes"]);
        has(&asked, &["From GitHub: #5. Reply to these with `piccolo reply --github <id> "]);
        let unasked = implement_guide(&target, "", &[], &[], true);
        has(&unasked, &["Address the open review comments", "`piccolo comments`.", "`piccolo done --implement`"]);
        assert!(!unasked.contains("GitHub") && !unasked.contains("--as"), "{unasked}");
        has(&implement_guide(&target, " --pr feat/x", &[], &[], true), &["`piccolo comments --pr feat/x`"]);

        // Updating the description: on GitHub, or the local pull request's.
        let github = describe_guide(&target, Some("main"), " --request 9", Some("https://github.com/o/r/pull/7"), true).unwrap();
        has(&github, &["`gh pr view https://github.com/o/r/pull/7 ", "`gh pr edit https://github.com/o/r/pull/7 --body-file -`", "`piccolo done --request 9`", &format!("`{git} diff ")]);
        let local = describe_guide(&target, Some("main"), " --request 9", None, true).unwrap();
        has(&local, &["`piccolo pr view --request 9`", "`piccolo pr edit --request 9 -`"]);
        assert!(!local.contains("gh pr") && !local.contains("--as"), "{local}");

        // An agent Piccolo can't recognise is asked to sign.
        has(&guide(&target, Some("main"), "", None, false).unwrap(), &["`--as <your name>`"]);
        has(&implement_guide(&target, "", &[], &[], false), &["`--as <your name>`"]);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn finds_the_worktree_of_a_pull_request() {
        use crate::comments::tests::fixture;

        let (root, wt, mut store) = fixture("cli-find");
        let target = Target::of(&wt).unwrap();
        let repo = target.repo.clone();
        let canonical = |p: PathBuf| p.canonicalize().unwrap();
        assert_eq!(canonical(find_branch(None, &[repo.clone()], "feat/x").unwrap()), canonical(wt.clone()));
        assert!(find_branch(None, &[repo.clone()], "nope").unwrap_err().contains("no pull request nope"));

        // The same branch name in two repositories: the one in the current folder.
        let other = root.join("other");
        fs::create_dir_all(&other).unwrap();
        let git = |args: &[&str]| assert!(std::process::Command::new("git").args(args).current_dir(&other).output().unwrap().status.success());
        git(&["init", "-q", "-b", "main"]);
        git(&["-c", "user.name=T", "-c", "user.email=t@e.st", "commit", "-q", "--allow-empty", "-m", "init"]);
        let both = [repo.clone(), other.to_string_lossy().into_owned()];
        assert!(find_branch(None, &both, "main").unwrap_err().contains("in several repositories"));
        assert_eq!(canonical(find_branch(Some(&repo), &both, "main").unwrap()), canonical(root.join("repo")));

        // A request and a comment know their branch, and follow it to another worktree.
        let request = store.add_request(&target, Kind::Review, "codex", None, None, &[]).unwrap();
        let comment = store.add_general_thread(&target, By::REVIEWER, "x", &[]).unwrap();
        let moved = root.join("moved");
        git::git(Path::new(&repo), &["worktree", "move", wt.to_str().unwrap(), moved.to_str().unwrap()]).unwrap();
        for target in [store.request_target(request.id).unwrap(), store.thread_target(comment).unwrap()] {
            assert_eq!(canonical(checkout(&target).unwrap()), canonical(moved.clone()));
        }
        assert!(checkout(&Target { branch: Some("gone".into()), ..target.clone() }).unwrap_err().contains("isn't checked out"));

        // Without a pull request there's nothing to review, until one is opened.
        assert!(need_pull(&store, &target).unwrap_err().contains("feat/x has no pull request yet"));
        store.create_local_pull(&target, "X", "", None, None).unwrap();
        assert!(need_pull(&store, &target).is_ok());

        // Comments of one pull request at a time; deleted ones are passed over.
        let main = Target::of(Path::new(&repo)).unwrap();
        assert!(same_pull(&store, &target, &[comment, 99]).is_ok());
        assert!(same_pull(&store, &main, &[comment]).unwrap_err().contains("isn't on main"));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn takes_the_pull_request_from_anywhere() {
        let words = |text: &str| text.split(' ').map(String::from).collect::<Vec<_>>();
        assert_eq!(On::take(words("guide --request #7")).unwrap(), (On::Request(7), words("guide")));
        assert_eq!(On::take(words("--pr feat/x comments --all")).unwrap(), (On::Pull("feat/x".into()), words("comments --all")));
        assert_eq!(On::take(words("comments")).unwrap(), (On::Here, words("comments")));
        assert!(On::take(words("guide --request")).is_err());
        assert!(On::take(words("guide --request 7 --pr feat/x")).is_err());
        // An option that isn't there isn't posted as text.
        assert!(Args::parse(&words("3 -C /wt Fixed"), &[]).is_err());
        assert!(Args::parse(&words("3 -"), &[]).is_ok());
        assert_eq!(shell_quote("/a/b.c"), "/a/b.c");
        assert_eq!(shell_quote("/a b/it's"), "'/a b/it'\\''s'");
    }

    #[test]
    fn lists_attached_images_with_their_paths() {
        use crate::comments::tests::{additions, fixture};
        use crate::comments::{NewImage, NewThread};
        use crate::git::{DiffRange, Scope};

        let (root, wt, mut store) = fixture("cli-images");
        let target = Target::of(&wt).unwrap();
        let range = DiffRange::resolve(&wt, Some("main"), &Scope::All).unwrap();
        let image = NewImage { width: 640, height: 480, data: b"\x89PNG\r\n\x1a\nx".to_vec() };
        let new = NewThread { by: By::REVIEWER, path: "a.txt", old_path: None, range: additions(3, 3), body: "Looks off:", images: &[image] };
        let id = store.add_thread(&target, &wt, &range, new).unwrap();
        let only_image = NewImage { width: 10, height: 20, data: b"\x89PNG\r\n\x1a\ny".to_vec() };
        store.reply(id, By::REVIEWER, "", &[only_image]).unwrap();

        let threads = store.threads(&target, false).unwrap();
        let out = format_threads(&target, &threads, false);
        let path = |n: usize| threads[0].messages[n].attachments[0].path.clone();
        assert!(out.contains(&format!("**User:** Looks off:\nAttached image (640×480): {}\n", path(0))), "{out}");
        assert!(out.contains(&format!("**User:**\nAttached image (10×20): {}\n", path(1))), "{out}");

        fs::remove_dir_all(&root).unwrap();
    }
}
