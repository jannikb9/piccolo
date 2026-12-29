// The README demo (`?demo` in a plain browser). Replaces the placeholder data with the story in
// story.ts and GitHub with github.ts, draws the window's traffic lights, and exposes
// `window.demo`: what Claude and GitHub do, for scripts/demo/record.mjs to call while it plays the
// reviewer.
import { structuredPatch } from "diff";
import { queryClient } from "../lib/queries";
import { autoTitle, mockState, type MockFile } from "../mock";
import { useStore as usePullsStore } from "../pulls/store";
import { useStore } from "../store";
import type { CommentMessage, LineRange, Repo, ReviewRequest, Worktree } from "../types";
import "./demo.css";
import { publish } from "./github";
import {
  BRANCH,
  CLAUDE_REPLY,
  COMMITS,
  FILES,
  GITHUB,
  OTHER_PULLS,
  PULL,
  REPO,
  REVIEWER_COMMENT,
  SESSION_TITLE,
  UNCHANGED_FILES,
  WORKTREE,
  worktreeOf,
} from "./story";

const minutesAgo = (m: number) => Date.now() - m * 60_000;

/** A git-style patch of one file, with the whole file as context so nothing needs expanding. */
function patchFile(path: string, before: string, after: string): MockFile {
  const added = before === "";
  const { hunks } = structuredPatch(path, path, before, after, "", "", { context: 10_000 });
  const lines = hunks.flatMap((h) => h.lines);
  const header = added
    ? `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`
    : `diff --git a/${path} b/${path}\nindex 1a2b3c4..5d6e7f8 100644\n--- a/${path}\n+++ b/${path}\n`;
  const body = hunks
    .map((h) => `@@ -${h.oldLines ? h.oldStart : 0},${h.oldLines} +${h.newLines ? h.newStart : 0},${h.newLines} @@\n${h.lines.join("\n")}\n`)
    .join("");
  return {
    path,
    status: added ? "added" : "modified",
    additions: lines.filter((l) => l.startsWith("+")).length,
    deletions: lines.filter((l) => l.startsWith("-")).length,
    binary: false,
    generated: false,
    committed: true,
    patch: header + body,
  };
}

const worktree = (path: string, branch: string, minutes: number, isMain = false): Worktree => ({
  id: path,
  repoId: REPO,
  path,
  name: path.split("/").pop()!,
  branch,
  autoTitle: autoTitle(branch),
  head: "4e1f0c2",
  isMain,
  dirty: false,
  unpushed: 0,
  updatedAt: minutesAgo(minutes),
});

const repo: Repo = {
  id: REPO,
  name: "chess",
  path: REPO,
  defaultBranch: "main",
  error: null,
  worktrees: [
    worktree(REPO, "main", 60 * 26, true),
    worktree(WORKTREE, BRANCH, 2),
    ...OTHER_PULLS.map((p) => worktree(worktreeOf(p.branch), p.branch, p.minutes)),
  ],
};

// The mock's data is replaced in place: it keeps references to these objects.
for (const list of [mockState.repos, mockState.localPulls, mockState.sessions, mockState.requests]) list.length = 0;
for (const record of [mockState.files, mockState.pullRequests, mockState.commitLog, mockState.threads, mockState.sessionOfAgent, mockState.seen]) {
  for (const key of Object.keys(record)) delete (record as Record<string, unknown>)[key];
}
mockState.merged.clear();
mockState.repos.push(repo);
// Claude opened the knight moves as a local pull request just now; other agents opened theirs before.
mockState.localPulls.push(
  { id: 1, repo: REPO, branch: BRANCH, title: PULL.title, body: PULL.body, authorName: "claude", sessionId: null, closed: false, createdAt: minutesAgo(0), updatedAt: minutesAgo(0) },
  ...OTHER_PULLS.map((p, i) => {
    const at = minutesAgo(p.minutes);
    return { id: i + 2, repo: REPO, branch: p.branch, title: p.title, body: "", authorName: p.agent, sessionId: null, closed: false, createdAt: at, updatedAt: at };
  }),
);
for (const p of OTHER_PULLS) mockState.commitLog[worktreeOf(p.branch)] = [[p.title, "You", p.minutes]];
mockState.sessionsWorktree = WORKTREE;
mockState.sessionOfAgent.claude = "claude";
mockState.pullUrl = () => `https://github.com/${GITHUB.repo}/pull/${GITHUB.number}`;
// Claude has written knight moves and waits in its session.
mockState.sessions.push({
  id: "claude",
  agent: "claude",
  title: SESSION_TITLE,
  running: true,
  cwd: WORKTREE,
  inWorktree: true,
  startedAt: minutesAgo(25),
  lastSeen: minutesAgo(0),
  reachable: true,
  model: "claude-opus-5-5",
});

// The reviewer's view as the demo starts: knight moves open, one diff column.
useStore.setState({ layout: "unified", fileTab: "files", scopes: {} });
usePullsStore.setState({ selected: "local:1" });

const lineRange = ([start, end]: [number, number]): LineRange => ({
  startSide: "additions",
  startLine: start,
  endSide: "additions",
  endLine: end,
});

const message = (authorName: string, body: string): CommentMessage => ({
  id: mockState.nextId(),
  author: "agent",
  authorName,
  body,
  attachments: [],
  createdAt: Date.now(),
  editedAt: null,
  thumbsUp: false,
  likedBy: [],
  unread: false,
});

const threads = () => (mockState.threads[WORKTREE] ??= []);
/** The newest request of `kind`, as the app made it when the reviewer asked. */
const latest = (kind: ReviewRequest["kind"]) => mockState.requests.find((r) => r.kind === kind)!;

function setVersion(version: "v1" | "v2") {
  mockState.files[WORKTREE] = FILES.map((f) => patchFile(f.path, f.main, f[version]));
  mockState.texts[WORKTREE] = {
    base: UNCHANGED_FILES,
    head: { ...UNCHANGED_FILES, ...Object.fromEntries(FILES.map((f) => [f.path, f[version]])) },
  };
  mockState.commitLog[WORKTREE] =
    version === "v1" ? [[COMMITS.v1, "Claude", 1]] : [[COMMITS.v2, "Claude", 0], [COMMITS.v1, "Claude", 1]];
  if (version === "v2") repo.worktrees.find((w) => w.id === WORKTREE)!.updatedAt = Date.now();
}
setVersion("v1");

/** Runs what an agent does, then refreshes the app as the backend's change events would. */
const act =
  <A extends unknown[]>(fn: (...args: A) => void) =>
  (...args: A) => {
    fn(...args);
    return queryClient.invalidateQueries();
  };

const demo = {
  /** Claude takes on the comments sent to it. */
  claudeWorks: act(() => {
    latest("implement").startedAt = Date.now();
  }),

  /** Claude commits its fix; the comment moves with the line it's on. */
  claudeFixes: act(() => {
    setVersion("v2");
    for (const thread of threads()) if (thread.path !== null) thread.position = lineRange(REVIEWER_COMMENT.v2);
  }),

  /** Claude answers the comment. */
  claudeReplies: act(() => {
    const thread = threads()[0];
    if (!thread) return;
    thread.messages.push(message("claude", CLAUDE_REPLY));
    thread.updatedAt = Date.now();
    latest("implement").comments += 1;
  }),

  /** Claude is done with the comments. */
  claudeDone: act(() => {
    latest("implement").finishedAt = Date.now();
  }),

  /** GitHub has the pull request from here on, as a draft: called as the reviewer creates it there. */
  published: publish,
};

declare global {
  interface Window {
    demo: typeof demo;
  }
}
window.demo = demo;

// The window's traffic lights, which the desktop app gets from macOS.
const lights = document.createElement("div");
lights.className = "demo-traffic-lights";
lights.innerHTML = "<span></span><span></span><span></span>";
document.body.append(lights);
