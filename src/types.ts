// Shapes returned by the Rust backend (src-tauri/src/repos.rs, git.rs).

export type Repo = {
  /** Root path of the main worktree. */
  id: string;
  name: string;
  path: string;
  /** Branch changes are compared against; `null` if none could be found. */
  defaultBranch: string | null;
  /** The default branch's commit, while it's known. */
  defaultBranchHead?: string | null;
  worktrees: Worktree[];
  /** Set when the repository can't be read, e.g. it was moved or deleted. */
  error: string | null;
};

export type Worktree = {
  /** Worktree path. */
  id: string;
  repoId: string;
  path: string;
  /** Folder name of the worktree checkout. */
  name: string;
  /** `null` when HEAD is detached. */
  branch: string | null;
  /**
   * Its name made from the branch, shown when it has no local pull request, e.g. "Sidebar cmdk
   * search" for `codex/sidebar-cmdk-search`.
   */
  autoTitle: string;
  head: string;
  isMain: boolean;
  /** Has uncommitted changes. */
  dirty: boolean;
  /** Commits its branch has that the remote branch doesn't; `null` while the branch isn't on the remote. */
  unpushed: number | null;
  /** Last time anything in the worktree changed, epoch ms. */
  updatedAt: number;
};

/**
 * A local pull request: a branch an agent asked to have reviewed (`piccolo pr create`), with a
 * title and a description, kept on this computer. One per branch of a repository.
 */
export type LocalPull = {
  id: number;
  /** The repository's id: its main worktree's path. */
  repo: string;
  branch: string;
  title: string;
  /** Markdown. */
  body: string;
  /** The agent that opened it, by the name it gave. */
  authorName: string | null;
  /** The agent session that opened it, when known: the one told when it moves to GitHub. */
  sessionId: string | null;
  closed: boolean;
  /** Epoch ms. */
  createdAt: number;
  updatedAt: number;
};

/** A branch's newest pull request on GitHub that's about the branch as it is (see `tip`). */
export type PullRequest = {
  number: number;
  state: "open" | "closed" | "merged";
  url: string;
  /** Not ready for review yet. */
  draft: boolean;
  /** Approved by its reviewers, and no one's latest review asks for changes. */
  approved: boolean;
  /**
   * The branch it goes into, as the ref to compare with (`origin/<name>`), when that isn't the
   * repository's default branch, e.g. a pull request stacked on another one.
   */
  base: string | null;
  /**
   * The branch's commit (full hash) when this was read. A closed or merged pull request has it;
   * once the branch has a newer commit, that pull request no longer applies.
   */
  tip: string;
};

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export type ChangedFile = {
  path: string;
  oldPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  /** Marked `linguist-generated` in `.gitattributes`. */
  generated: boolean;
};

/** A unified patch of all changes, and the two sides it compares. */
export type DiffPatch = {
  oldRev: string;
  /** `null` means the working tree. */
  newRev: string | null;
  patch: string;
};

/** Full contents of one file on both sides; `null` where it doesn't exist or isn't text. */
export type FileVersions = {
  old: string | null;
  new: string | null;
};

/** Which of the branch's changes to show; chosen in the toolbar's commit picker. */
export type ScopeMode = "all" | "committed" | "uncommitted";
/** A scope mode, what a single commit changed, or what the commits since one changed (those made
 * after you requested changes). */
export type DiffScope = ScopeMode | { commit: string } | { since: string };

/** A commit on the branch under review (src-tauri/src/git.rs). */
export type Commit = {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  /** Commit date, epoch ms. */
  time: number;
};

/** Changes the reviewer chose to leave out of the diff. */
export type DiffOptions = { ignoreWhitespace: boolean; hideImports: boolean };
export type DiffLayout = "split" | "unified";

/** A side of a diff: the old version (removed + unchanged lines) or the new one (added + unchanged). */
export type Side = "deletions" | "additions";

/** Commented lines. In the unified layout a range can start on removed lines and end on added ones. */
export type LineRange = { startSide: Side; startLine: number; endSide: Side; endLine: number };

export type ExcerptRow = {
  kind: "context" | "add" | "del";
  old: number | null;
  new: number | null;
  text: string;
  commented: boolean;
};

/** An image pasted into a message, saved as a file the agent can open. */
export type Attachment = {
  id: number;
  width: number;
  height: number;
  /** Where the PNG is on disk. */
  path: string;
};

export type CommentMessage = {
  id: number;
  author: "reviewer" | "agent";
  /** The agent's name when it gave one (`piccolo … --as codex`); Claude Code signs as `claude`. */
  authorName: string | null;
  body: string;
  attachments: Attachment[];
  createdAt: number;
  /** When the text was last changed, if it was. */
  editedAt: number | null;
  /** The reviewer gave an agent's message a thumbs up. */
  thumbsUp: boolean;
  /** Agents (by name) that gave the reviewer's message a thumbs up. */
  likedBy: string[];
  /** An agent's message you haven't seen yet: it counts as read once it's been on screen. */
  unread: boolean;
};

/** The comment on GitHub a thread is made from: `pull` and `thread` are node ids, `thread` null outside the code. */
export type GithubSource = { pull: string; thread: string | null; url: string };

/** A comment on some lines and its replies. Stored per branch; agents answer via the `piccolo` CLI. */
export type Thread = {
  id: number;
  path: string;
  oldPath?: string;
  /** Where the comment was made. */
  range: LineRange;
  /** Where those lines are in the current diff; `null` when they changed (outdated). */
  position: LineRange | null;
  /** Closed: resolved, or dismissed. */
  resolved: boolean;
  /** Closed as not worth acting on; kept so an agent reviewing again doesn't raise it twice. Implies `resolved`. */
  dismissed: boolean;
  /** The diff around the commented lines when the comment was made. */
  excerpt: ExcerptRow[];
  messages: CommentMessage[];
  createdAt: number;
  updatedAt: number;
};

/**
 * A comment on the branch as a whole rather than some lines, like the text of a GitHub review
 * (`piccolo comment --general`). It has no file, lines or excerpt; replies work as on any thread.
 */
export type GeneralThread = Omit<Thread, "path" | "oldPath" | "range" | "position"> & {
  path: null;
  range: null;
  position: null;
};

/**
 * An agent session working on a worktree: a running Claude Code session in it (from Claude Code's
 * session registry), or any session that ran `piccolo` on it (src-tauri/src/sessions.rs).
 */
export type AgentSession = {
  id: string;
  /** Who runs it: `claude`, `codex`, or the name another agent gave. */
  agent: string;
  /** Its title, as its app shows it. */
  title: string | null;
  /** Whether it runs now: known for Claude Code sessions, `null` for other agents'. */
  running: boolean | null;
  /** The folder it runs in, when running: the worktree, or a folder above it holding several repositories. */
  cwd: string | null;
  inWorktree: boolean;
  startedAt: number | null;
  /** When it last ran a `piccolo` command on the worktree. */
  lastSeen: number | null;
  /** Piccolo can send it messages: a running Claude Code session, or a Codex thread (queued with the Codex CLI). */
  reachable: boolean;
  /** The model it last answered with, as its API names it (e.g. `claude-opus-5-5`), when its transcript says. */
  model: string | null;
};

/**
 * What an agent was asked to do (src-tauri/src/requests.rs): review the branch, address comments
 * on it, or bring its pull request's description up to date. A session's role follows from the
 * latest of the first two it was asked.
 */
export type ReviewRequest = {
  id: number;
  kind: "review" | "implement" | "describe";
  /** Who was asked: `claude`, `codex`, or another agent's name. */
  agent: string;
  /** The session doing it, once it took the request on. */
  sessionId: string | null;
  /** The commit the branch was at when it was asked. */
  head: string | null;
  /** The comments to address, for an implement request. */
  threads: number[];
  /** For a describe request, the pull request on GitHub; `null` for the local one. */
  pull: string | null;
  requestedAt: number;
  /** When the agent took it on; `null` while waiting for it to start. */
  startedAt: number | null;
  /** When the agent said it's done. */
  finishedAt: number | null;
  /** Comments and replies the agent wrote meanwhile. */
  comments: number;
};

/** What's going on in a worktree's sessions. */
export type SessionActivity = {
  /** Open threads each session hasn't seen, by session id. */
  unseen: Record<string, number[]>;
  /** The open threads sending comments to each session brings, by session id: those it hasn't been
   * asked to address and those with something new since it saw them; none once it has them all. */
  toSend: Record<string, number[]>;
  /** All open threads, which a new session is given. */
  open: number[];
  /** Who started each open thread: an agent's name, or `null` for the reviewer. */
  startedBy: Record<number, string | null>;
  /** Comments and replies each session wrote on the branch, by session id. */
  written: Record<string, number>;
  /** Newest first. */
  requests: ReviewRequest[];
};

/** A line mentioning a name, from a whole-word search (src-tauri/src/navigate.rs). */
export type SymbolHit = {
  path: string;
  line: number;
  /** The line without indentation, cut around the name when long. */
  text: string;
  /** The line looks like it defines the name (`function name`, `class Name`, …). */
  definition: boolean;
};

export type SymbolSearch = {
  hits: SymbolHit[];
  /** Some references were left out. */
  truncated: boolean;
};

/** A newer release than the running app, found by `checkUpdate`. */
export type AvailableUpdate = {
  version: string;
  currentVersion: string;
  /** CHANGELOG.md as of `version`: `## <version> — <date>` sections, newest first. */
  changelog: string;
};

export type DownloadProgress = {
  downloaded: number;
  /** Bytes in the download; `null` when the server doesn't say. */
  total: number | null;
};

export type WorktrunkStatus = {
  installed: boolean;
  /** Whether Homebrew is there to install worktrunk with. */
  homebrew: boolean;
};

/** Where `api.openPull` found or checked out a pull request. */
export type OpenedPull =
  /** The worktree with the pull request's branch; its path is its id. */
  | { kind: "worktree"; path: string }
  /** None of the added repositories has `repo` (`<owner>/<repo>` on GitHub) as a remote. */
  | { kind: "missingRepo"; repo: string };
