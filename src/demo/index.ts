// The README demo (`?demo` in a plain browser). Replaces the placeholder data with the story in
// story.ts and GitHub with github.ts, draws the window's traffic lights and a pointer, and exposes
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
  OTHER_FILE,
  OTHER_WORKTREE,
  PULL,
  REPO,
  REVIEWER_COMMENT,
  SESSION_TITLE,
  UNCHANGED_FILES,
  WORKTREE,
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
    worktree(OTHER_WORKTREE, "feat/flip-board", 60 * 3),
  ],
};

// The mock's data is replaced in place: it keeps references to these objects.
for (const list of [mockState.repos, mockState.localPulls, mockState.sessions, mockState.requests]) list.length = 0;
for (const record of [mockState.files, mockState.pullRequests, mockState.commitLog, mockState.threads, mockState.sessionOfAgent, mockState.seen]) {
  for (const key of Object.keys(record)) delete (record as Record<string, unknown>)[key];
}
mockState.merged.clear();
mockState.repos.push(repo);
// Claude opened the knight moves as a local pull request just now, and the flip as another.
mockState.localPulls.push(
  { id: 1, repo: REPO, branch: BRANCH, title: PULL.title, body: PULL.body, authorName: "claude", sessionId: null, closed: false, createdAt: minutesAgo(0), updatedAt: minutesAgo(0) },
  { id: 2, repo: REPO, branch: "feat/flip-board", title: "Flip the board when playing black", body: "", authorName: "claude", sessionId: null, closed: false, createdAt: minutesAgo(60 * 3), updatedAt: minutesAgo(60 * 3) },
);
mockState.files[OTHER_WORKTREE] = [patchFile(OTHER_FILE.path, OTHER_FILE.main, OTHER_FILE.v1)];
mockState.commitLog[OTHER_WORKTREE] = [["Flip the board when playing black", "You", 60 * 3]];
mockState.sessionsWorktree = WORKTREE;
mockState.sessionOfAgent.claude = "claude";
mockState.pullUrl = () => `https://github.com/${GITHUB.repo}/pull/${GITHUB.number}`;
// Claude has written knight moves and waits in its session.
mockState.sessions.push({
  id: "claude",
  agent: "claude",
  title: SESSION_TITLE,
  status: "idle",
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
const session = (id: string) => mockState.sessions.find((s) => s.id === id)!;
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
    session("claude").status = "busy";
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
    session("claude").status = "idle";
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
document.documentElement.dataset.demo = "";
const lights = document.createElement("div");
lights.className = "demo-traffic-lights";
lights.innerHTML = "<span></span><span></span><span></span>";
document.body.append(lights);

// A pointer that follows the mouse, since screen captures don't include one. Like macOS's, it
// hides while typing.
const pointer = document.createElement("div");
pointer.className = "demo-pointer";
pointer.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24"><path d="M5.5 3.2v15.9l4.2-4 2.7 6.3 2.6-1.1-2.7-6.2h5.9z" fill="#000" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
document.body.append(pointer);
const options = { capture: true };
window.addEventListener("mousemove", (e) => {
  pointer.style.translate = `${e.clientX}px ${e.clientY}px`;
  pointer.classList.remove("hidden");
}, options);
window.addEventListener("mousedown", (e) => {
  pointer.classList.add("pressed");
  const ring = document.createElement("div");
  ring.className = "demo-click";
  ring.style.left = `${e.clientX}px`;
  ring.style.top = `${e.clientY}px`;
  ring.addEventListener("animationend", () => ring.remove());
  document.body.append(ring);
}, options);
window.addEventListener("mouseup", () => pointer.classList.remove("pressed"), options);

// An outline around what the reviewer is about to use, for the recorder to point things out
// without moving the camera.
declare global {
  interface Window {
    demoHighlight: (box: { x: number; y: number; width: number; height: number }, ms: number, warn?: boolean) => void;
    demoUnhighlight: () => void;
  }
}
/** Fades `outline` out and removes it. */
function fadeOut(outline: HTMLElement) {
  if (outline.classList.contains("out")) return;
  outline.classList.add("out");
  outline.addEventListener("animationend", () => outline.remove());
}
window.demoHighlight = ({ x, y, width, height }, ms, warn = false) => {
  const outline = document.createElement("div");
  outline.className = warn ? "demo-highlight warn" : "demo-highlight";
  Object.assign(outline.style, { left: `${x - 5}px`, top: `${y - 5}px`, width: `${width + 10}px`, height: `${height + 10}px` });
  document.body.append(outline);
  setTimeout(() => fadeOut(outline), ms);
};
/** The outline sits where its target was: it goes before a click that makes the target change. */
window.demoUnhighlight = () => {
  for (const outline of document.querySelectorAll<HTMLElement>(".demo-highlight")) fadeOut(outline);
};
window.addEventListener("keydown", (e) => {
  // ⌘ alone is held for ⌘-click, not typed.
  if (!["Meta", "Shift", "Alt", "Control"].includes(e.key)) pointer.classList.add("hidden");
}, options);
