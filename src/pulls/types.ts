export type Actor = {
  login: string;
  avatarUrl: string | null;
  isBot: boolean;
};

/** Why a pull request is in the list. */
export type Reason = "author" | "review-requested" | "assigned" | "commented" | "reviewed";

/** GitHub's combined state of a commit's checks and statuses. */
export type RollupState = "success" | "failure" | "pending" | "error" | "expected";

export type ReviewDecision = "approved" | "changes_requested" | "review_required";

/**
 * GitHub's `mergeStateStatus`: `clean` can merge, `blocked` waits on required reviews or checks,
 * `dirty` has conflicts, `behind` needs the base merged in, `unstable` has failing optional checks.
 */
/** GitHub's settings for a merge's default commit message. */
export type CommitMessages = {
  squashTitle: "PR_TITLE" | "COMMIT_OR_PR_TITLE";
  squashBody: "PR_BODY" | "COMMIT_MESSAGES" | "BLANK";
  mergeTitle: "PR_TITLE" | "MERGE_MESSAGE";
  mergeBody: "PR_BODY" | "PR_TITLE" | "BLANK";
};

/** How a pull request is merged: a merge commit, its commits squashed into one, or rebased. */
export type MergeMethod = "MERGE" | "SQUASH" | "REBASE";

export type MergeState = "clean" | "blocked" | "dirty" | "behind" | "unstable" | "draft" | "has_hooks" | "unknown";

/** A label; `id` is only fetched where it can be changed. */
export type Label = { id?: string; name: string; color: string; description?: string | null };

/** A repository's label, with how many of its last 100 pull requests have it. */
export type RepoLabel = Required<Label> & { uses: number };

/** A pull request as the sidebar lists it. */
export type PullSummary = {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  /** The branch it merges, which a local pull request for the same branch is matched by. */
  headRef: string;
  draft: boolean;
  /** Only added pull requests can be other than open. */
  state: "open" | "closed" | "merged";
  author: Actor | null;
  createdAt: string;
  updatedAt: string;
  /** When it was merged, if it was. */
  mergedAt: string | null;
  checks: RollupState | null;
  reviewDecision: ReviewDecision | null;
  comments: number;
  unresolvedThreads: number;
  /** Logins and team names still asked to review. */
  pendingReviewers: string[];
  approvedBy: string[];
  changesRequestedBy: string[];
  labels: Label[];
  reasons: Reason[];
  /** The GitHub stack it's a layer of, if any. */
  stack: StackPlace | null;
};

/** Where a pull request sits in a GitHub stack: layer `position` (1 is on the base branch) of `size`. */
export type StackPlace = { number: number; position: number; size: number };

/** A pull request of a stack, as the stack map shows it. */
export type StackLayer = {
  position: number;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  headRef: string;
  checks: RollupState | null;
  reviewDecision: ReviewDecision | null;
  mergeState: MergeState;
};

/**
 * The stack a pull request is in: each layer's base is the branch of the one below it, and the
 * bottom one's is `base`. They merge from the bottom up; merging one merges the open ones below.
 */
export type Stack = StackPlace & {
  base: string;
  /** Bottom first. */
  layers: StackLayer[];
};

export type PullLists = {
  viewer: string;
  mine: PullSummary[];
  /** Asking the viewer by name for a review (not one of their teams). */
  reviewRequested: PullSummary[];
  /** Assigned to the viewer, or commented on or reviewed by them. */
  involved: PullSummary[];
  /** Added to the sidebar by hand, newest first, open or not. */
  added: PullSummary[];
  /** The viewer's merged in the last `MERGED_DAYS` days, last merged first. */
  merged: PullSummary[];
};

export type CheckStatus = "success" | "failure" | "pending" | "skipped" | "neutral" | "cancelled";

export type Check = {
  id: string;
  name: string;
  /** The workflow or app it belongs to: "Validate PR", "Vercel". */
  group: string;
  status: CheckStatus;
  /** A status's description, such as "Deployment has completed". */
  description: string | null;
  url: string | null;
  required: boolean;
  startedAt: string | null;
  completedAt: string | null;
  /** The GitHub Actions job it is, whose log says what failed. */
  job: number | null;
  /** The GitHub Actions workflow run the job is in. */
  run: number | null;
};

export type ReviewState = "approved" | "changes_requested" | "commented" | "dismissed" | "pending";

export type Comment = {
  id: string;
  author: Actor | null;
  /** Markdown, as written: what Piccolo reads previews and links from. */
  body: string;
  /** As GitHub renders it, with uploads at addresses signed for the viewer: what's shown. */
  bodyHtml: string;
  createdAt: string;
  url: string;
  minimized: boolean;
  /** The reactions someone made, in GitHub's order. */
  reactions: Reaction[];
};

/** GitHub's reactions. It has no others: these are the ones its site offers, too. */
export type ReactionContent = "THUMBS_UP" | "THUMBS_DOWN" | "LAUGH" | "HOORAY" | "CONFUSED" | "HEART" | "ROCKET" | "EYES";

export type Reaction = { content: ReactionContent; count: number; viewerHasReacted: boolean };

/** A review: its verdict and summary. Its line comments are in threads. */
export type Review = Comment & { state: ReviewState; lineComments: number };

/** Comments on a line of the code, with replies. */
export type Thread = {
  id: string;
  path: string;
  line: number | null;
  /** The first line of a comment on a range of lines. */
  startLine: number | null;
  /** Which side of the diff the lines are on: the old file's (LEFT) or the new one's. */
  side: "LEFT" | "RIGHT";
  /** The diff GitHub shows above the thread, ending at the commented line, as the comment was made. */
  diffHunk: string | null;
  resolved: boolean;
  outdated: boolean;
  /** Whether the viewer may resolve it, or unresolve it: whoever can write to the repository, or started it. */
  canResolve: boolean;
  canUnresolve: boolean;
  comments: Comment[];
};

export type PreviewState = "ready" | "building" | "failed" | "skipped" | "unknown";

/** A deployment of the pull request that can be opened. */
export type Preview = {
  /** The app deployed: "Spoke Dispatch". */
  app: string;
  /** Which one of the app's deployments: "Dev", "Prod". */
  variant: string | null;
  url: string | null;
  state: PreviewState;
  /** Where to see how it was built: Vercel's inspector, a deployment's log. */
  inspectUrl: string | null;
  source: "comment" | "vercel" | "deployment";
  /** The comment it was read from. */
  commentId: string | null;
};

export type Reviewer = { name: string; avatarUrl: string | null; isTeam: boolean };

export type PullDetail = {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  body: string;
  bodyHtml: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  author: Actor | null;
  createdAt: string;
  updatedAt: string;
  headRef: string;
  /** Who owns the repository its branch is in: the base's owner, or a fork's. */
  headOwner: string;
  baseRef: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commitCount: number;
  /** The branch's latest commit: when it was made, and when it was pushed (often later), if known. */
  headCommit: { oid: string; date: string; pushedAt: string | null } | null;
  reviewDecision: ReviewDecision | null;
  mergeable: "mergeable" | "conflicting" | "unknown";
  mergeState: MergeState;
  /** The signed-in user may close it, mark it ready, label it. */
  canEdit: boolean;
  /** GitHub offers "Update branch": the base has commits the branch hasn't. */
  canUpdateBranch: boolean;
  /** The signed-in user may merge into the repository. Whether it can merge now is `mergeState`. */
  canMerge: boolean;
  /** The signed-in user may merge it although GitHub's rules block it: required reviews or checks. */
  canBypass: boolean;
  /** How the repository allows merging, the one the signed-in user last used first. */
  mergeMethods: MergeMethod[];
  /** What the repository puts in a merge's commit message by default. */
  commitMessages: CommitMessages;
  labels: Label[];
  assignees: (Actor & { id: string })[];
  /** The signed-in user, to assign them. */
  viewer: { id: string; login: string; avatarUrl: string | null };
  pendingReviewers: Reviewer[];
  /** Each reviewer's latest approval or request for changes. */
  verdicts: { author: Actor; state: ReviewState; submittedAt: string | null }[];
  comments: Comment[];
  reviews: Review[];
  threads: Thread[];
  checks: Check[];
  checkState: RollupState | null;
  previews: Preview[];
  stack: Stack | null;
  /** What it was when read, to compare with what GitHub has later: see `toPulse`. */
  pulse: string;
};

/** A pull request or issue a comment links to, as GitHub shows it in place of the link. */
export type Reference = {
  kind: "pull" | "issue";
  title: string;
  state: "open" | "draft" | "merged" | "closed" | "completed" | "not_planned";
  /** An open pull request's CI. */
  checks: RollupState | null;
};

/** A commit of a pull request, oldest first like GitHub lists them. */
export type PullCommit = {
  oid: string;
  headline: string;
  /** The message after the headline. */
  body: string;
  author: Actor | null;
  /** Its author as a commit names them: "Ada Lovelace <ada@example.com>". */
  signature: string | null;
  /** A merge commit, such as the base merged in to update the branch. */
  merge: boolean;
  /** When it was written, which a rebase keeps. */
  date: string;
  additions: number;
  deletions: number;
};

export type FileStatus = "added" | "removed" | "modified" | "renamed" | "copied" | "changed" | "unchanged";

/** A file's change, from a pull request or one of its commits. */
export type DiffFile = {
  path: string;
  /** Where a renamed or copied file was. */
  previousPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** The unified diff's hunks; null for a binary file or a diff GitHub finds too large to send. */
  patch: string | null;
};
