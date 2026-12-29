import {
  ArrowLeft,
  ChevronRight,
  CircleAlert,
  FileDiff,
  GitBranch,
  Layers,
  Link,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openLink } from "../lib/api";
import { localChanges } from "../lib/localChanges";
import { removePull, rereadPull, useEditPull, usePullDetail, usePullLists, type Freshness } from "../lib/queries";
import { useShortcut } from "../lib/shortcuts";
import { summarizeChecks, summarizeMerge, summarizeReviews, summarizeThreads, toneText, type Tone } from "../lib/status";
import { ago, cn, plural } from "../lib/utils";
import { expectChange } from "../lib/watch";
import { pullKey, useStore } from "../store";
import type { PullDetail } from "../types";
import { Checks } from "./Checks";
import { Failures } from "./Failures";
import { Bots, People, splitConversation } from "./Conversation";
import { ConversationProvider } from "./Reply";
import { Actions, MoreMenu, PullActionsProvider, UpdateBranch } from "./Actions";
import { LinearButton, LinearLinks } from "./Linear";
import { Labels } from "./Metadata";
import { Html } from "./Html";
import { Markdown } from "../../components/Markdown";
import { Previews } from "./Previews";
import { Files } from "./Files";
import { StackMap } from "./StackMap";
import { CheckOutBanner } from "./CheckOutBanner";
import { PullAgentActions, PullDiffControls, PullReview } from "../../components/PullReview";
import { DescriptionActions } from "../../components/DescriptionActions";
import { RequestChangesProvider, useCheckedOut } from "../../components/RequestBotChanges";
import { usePullWorktree } from "../../lib/queries";
import { useUnsentText } from "../../lib/unsent";
import { sameCommit } from "../../lib/utils";
import { Avatar, CopyButton, IconButton, scrollToSection, Skeleton, Tooltip } from "./ui";
import { PullClosed, PullDraft, PullMerged, PullOpen, StatePill } from "../../components/PullIcons";

export function PullView({
  repo,
  number,
  viewer,
  leading,
}: {
  repo: string;
  number: number;
  viewer: string;
  /** With the sidebar hidden, the button to show it again; the header then makes room for the traffic lights. */
  leading?: ReactNode;
}) {
  const { detail, freshness } = usePullDetail(repo, number);
  const seen = useStore((s) => s.seen);
  const markSeen = useStore((s) => s.markSeen);
  const dismissed = useStore((s) => (detail.data ? !!s.dismissed[detail.data.id] : false));
  const dismiss = useStore((s) => s.dismiss);
  const restore = useStore((s) => s.restore);
  const pull = detail.data;
  const url = pull?.url ?? `https://github.com/${repo}/pull/${number}`;
  // Added by hand and on no other list: it's taken off the sidebar instead of dismissed.
  const lists = usePullLists();
  const key = pullKey({ repo, number });
  const added = useStore((s) => s.added.includes(key));
  const removable = added && !!pull && !!lists.data && ![...lists.data.mine, ...lists.data.reviewRequested, ...lists.data.involved].some((p) => p.id === pull.id);
  const toggleDismissed = () => {
    if (!pull) return;
    if (removable) removePull(key);
    else if (dismissed) restore(pull.id);
    else dismiss(pull.id);
  };
  // Its buttons are on the row in the sidebar.
  useShortcut("d", toggleDismissed, !!pull);
  const [tab, setTab] = useState<Tab>("conversation");
  const [commit, setCommit] = useState<string | null>(null);
  useShortcut("f", () => setTab((t) => (t === "files" ? "conversation" : "files")), !!pull);
  const previous = useStore((s) => s.previous);
  const select = useStore((s) => s.select);

  // What was new when it was opened stays marked while it's open; the next visit starts from here.
  const [since, setSince] = useState<string | null>(null);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!pull) return;
    if (opened.current !== pull.id) {
      opened.current = pull.id;
      setSince(seen[pull.id] ?? null);
    }
    markSeen(pull.id, pull.updatedAt);
  }, [pull, seen, markSeen]);

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [repo, number, tab]);

  // Checked out in a worktree, Files changed is that worktree's review.
  const local = usePullWorktree(repo, number, pull?.headRef ?? "");
  const review = tab === "files" && pull && local.repo && local.worktree ? <PullReview repo={local.repo} worktree={local.worktree} /> : null;
  const checkOut = !local.loading && !local.worktree ? <CheckOutBanner url={url} repo={repo} added={!!local.repo} /> : null;

  // A push from its worktree, by the Push button or an agent, shows on GitHub seconds later: it's waited for.
  const unpushed = local.worktree?.unpushed;
  const head = local.worktree?.head;
  const hadUnpushed = useRef(unpushed);
  useEffect(() => {
    const pushed = !!hadUnpushed.current && unpushed === 0;
    hadUnpushed.current = unpushed;
    if (pushed && head && pull?.state === "open" && !sameCommit(pull.headCommit?.oid, head))
      expectChange(key, { what: "Waiting for the push", settled: (p) => sameCommit(p.headCommit?.oid, head) });
    // Only when what's unpushed changes: the pull request read again is no push.
  }, [unpushed]);

  const view = (
    <main className="flex h-full min-w-0 flex-col bg-bg">
      {/* What it is: its state, title and number, and what can be done to it. */}
      <header data-tauri-drag-region className={cn("flex h-13 shrink-0 items-center gap-2.5 px-5", leading && "pl-[86px]")}>
        {leading}
        {previous && (
          <IconButton label={`Back to ${previous.replace(/^[^/]+\//, "")}`} onClick={() => select(previous)} className="-ml-2">
            <ArrowLeft size={14} />
          </IconButton>
        )}
        {pull && <StateBadge pull={pull} />}
        {pull ? (
          <HeaderTitle pull={pull} />
        ) : (
          <h1 className="min-w-0 truncate text-[20px] font-semibold tracking-[-0.01em] text-fg-faint">#{number}</h1>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {pull && <Actions pull={pull} unmerged={localChanges(local.worktree)} />}
          {pull && <FreshnessMark freshness={freshness} />}
          {pull && <CopyButton text={pull.headRef} label={`Copy branch ${pull.headRef}`} icon={GitBranch} shortcut="b" />}
          <CopyButton text={url} label="Copy link" icon={Link} shortcut="l" />
          <IconButton label="Open on GitHub · O" onClick={() => openLink(url)}>
            <GitHubMark />
          </IconButton>
          {pull && <LinearButton pull={pull} />}
          {pull && <MoreMenu pull={pull} />}
        </span>
      </header>
      {pull && (
        // Its two views, and what's done while reading them: the diff's controls and the agents on its worktree. A size container, as the review's toolbar is: its buttons show their labels where there's room.
        <nav className="@container flex shrink-0 items-center gap-1 border-b border-border-subtle px-5">
          <TabButton active={tab === "conversation"} onClick={() => setTab("conversation")} icon={<DiscussionIcon />} label="Overview" />
          <TabButton active={tab === "files"} onClick={() => setTab("files")} icon={<FileDiff size={14} />} label="Files changed" count={pull.changedFiles} lines={pull} />
          {local.worktree && (
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {review && local.repo && <PullDiffControls repo={local.repo} worktree={local.worktree} push />}
              <PullAgentActions worktree={local.worktree} />
            </span>
          )}
        </nav>
      )}
      <div ref={scroller} data-scroller className={cn("min-h-0 flex-1", review ? "flex flex-col" : "overflow-y-auto")}>
        {/* Once read, it stays shown when reading it again fails: its header says so. */}
        {!pull && detail.isError ? (
          <p className="selectable p-6 text-del">{String(detail.error.message ?? detail.error)}</p>
        ) : !pull ? (
          <DetailSkeleton />
        ) : (
          <RequestChangesProvider repo={local.repo} worktree={local.worktree} pull={pull.id}>
            <Detail
              pull={pull}
              since={since}
              viewer={viewer}
              tab={tab}
              commit={commit}
              onCommit={setCommit}
              review={review}
              checkOut={checkOut}
            />
          </RequestChangesProvider>
        )}
      </div>
    </main>
  );
  // Its buttons are in the header and on Overview, and wait for each other.
  return pull ? <PullActionsProvider pull={pull}>{view}</PullActionsProvider> : view;
}

/** GitHub's mark (the Octocat), in the button's color. */
export function GitHubMark({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}

/** GitHub's icon for a pull request's first tab (Octicons' comment-discussion). */
export function DiscussionIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z" />
    </svg>
  );
}

export type Tab = "conversation" | "files";

/** The title, with a pencil to edit it in place where the signed-in user may: ↵ saves, Esc cancels. */
function HeaderTitle({ pull }: { pull: PullDetail }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(pull.title);
  useUnsentText(editing && title !== pull.title);
  const edit = useEditPull(pull);
  const start = () => {
    setTitle(pull.title);
    setEditing(true);
  };
  const save = () => {
    const next = title.trim();
    if (next && next !== pull.title) edit.mutate({ title: next });
    setEditing(false);
  };
  if (editing)
    return (
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            else if (e.key === "Escape") setEditing(false);
          }}
          aria-label="Title"
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 text-[15px] font-semibold text-fg outline-none focus:border-accent"
        />
        <button type="button" onClick={() => setEditing(false)} className="h-7 shrink-0 rounded-md px-3 text-[12px] font-medium text-fg-muted hover:bg-bg-hover hover:text-fg">
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!title.trim()}
          className="h-7 shrink-0 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-50"
        >
          Save
        </button>
      </span>
    );
  return (
    <span className="group/title flex min-w-0 items-center gap-1.5">
      <Tooltip label={pull.title}>
        <h1 className="selectable min-w-0 truncate text-[20px] font-semibold tracking-[-0.01em] text-fg">
          {pull.title} <span className="font-normal text-fg-faint">#{pull.number}</span>
        </h1>
      </Tooltip>
      {pull.canEdit && (
        <IconButton label="Edit the title" onClick={start} className="shrink-0 opacity-0 group-hover/title:opacity-100 focus-visible:opacity-100">
          <Pencil size={14} />
        </IconButton>
      )}
      {edit.isError && <span className="shrink-0 text-[12px] text-del">Couldn't change the title</span>}
    </span>
  );
}

function Detail({
  pull,
  since,
  viewer,
  tab,
  commit,
  onCommit,
  review,
  checkOut,
}: {
  pull: PullDetail;
  since: string | null;
  viewer: string;
  tab: Tab;
  commit: string | null;
  onCommit: (oid: string | null) => void;
  /** The worktree's review, for Files changed, when one has the branch. */
  review: ReactNode;
  /** Otherwise, what offers to check the branch out, above the read-only diff. */
  checkOut: ReactNode;
}) {
  const { people, reviewers, apps } = useMemo(() => splitConversation(pull), [pull]);
  /** The failure Failures shows, as `job:index`. */
  const [failure, setFailure] = useState<string | null>(null);
  const previewComments = useMemo(() => new Set(pull.previews.map((p) => p.commentId).filter((id): id is string => !!id)), [pull.previews]);
  if (tab === "files" && review) return <div className="min-h-0 flex-1">{review}</div>;
  if (tab === "files")
    return (
      <div className="mx-auto max-w-[1280px] px-6 pt-5 pb-16">
        {checkOut}
        <Files pull={pull} commit={commit} onCommit={onCommit} />
      </div>
    );
  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-6 pt-5 pb-16">
      <Title pull={pull} />
      <Readiness pull={pull} />
      {pull.stack && <StackMap pull={{ ...pull, stack: pull.stack }} />}
      <Failures pull={pull} selected={failure} onSelect={setFailure} />
      <Previews repo={pull.repo} previews={pull.previews} />
      {/* Keyed, so a comment being written doesn't carry over to another pull request. */}
      <ConversationProvider key={pull.id} pull={pull}>
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          {/* What people said comes first; until someone has, what review bots said does. */}
          <div className="min-w-0 space-y-6">
            <Description pull={pull} />
            {people.length > 0 && <People items={people} since={since} viewer={viewer} />}
            <Bots id="bots" title="Review bots" bots={reviewers} since={since} viewer={viewer} previewComments={previewComments} />
            {people.length === 0 && <People items={people} since={since} viewer={viewer} />}
          </div>
          <div className="min-w-0 space-y-6">
            <Checks
              pull={pull}
              onShowFailures={(job) => {
                setFailure(`${job}:0`);
                scrollToSection("failures");
              }}
            />
            {/* Other apps report on the pull request, like the checks. */}
            <Bots id="apps" title="Apps" bots={apps} since={since} viewer={viewer} previewComments={previewComments} />
          </div>
        </div>
      </ConversationProvider>
    </div>
  );
}

/** A tab; Files changed has its number of files in a bubble and its lines added and removed after it. */
export function TabButton({
  active,
  onClick,
  icon,
  label,
  count,
  lines,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  count?: number;
  lines?: { additions: number; deletions: number };
}) {
  return (
    <Tooltip label={`${active ? label : `Show ${label.toLowerCase()}`} · F`}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "relative flex h-9 items-center gap-2 px-3 text-[13px]",
          active ? "font-semibold text-fg" : "text-fg-subtle hover:text-fg",
        )}
      >
        <span className={active ? "text-fg-muted" : "text-fg-faint"}>{icon}</span>
        {label}
        {count !== undefined && <span className="tabular rounded-full bg-bg-active px-1.5 text-[11.5px] text-fg-subtle">{count.toLocaleString()}</span>}
        {lines && (
          <span className="tabular text-[11.5px] font-normal">
            <span className="text-add">+{lines.additions.toLocaleString()}</span> <span className="text-del">−{lines.deletions.toLocaleString()}</span>
          </span>
        )}
        {active && (
          // A stem ending in a dot, as in the pull request icons.
          <span aria-hidden className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-fg-muted">
            <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-fg-muted" />
          </span>
        )}
      </button>
    </Tooltip>
  );
}

/** Its state. Marking a draft ready for review is with the title row's actions. */
function StateBadge({ pull }: { pull: PullDetail }) {
  const [icon, label, color] =
    pull.state === "merged"
      ? [<PullMerged size={14} />, "Merged", "text-merged"]
      : pull.state === "closed"
        ? [<PullClosed size={14} />, "Closed", "text-del"]
        : pull.draft
          ? [<PullDraft size={14} />, "Draft", "text-fg-subtle"]
          : [<PullOpen size={14} />, "Open", "text-add"];
  return (
    <StatePill icon={icon} color={color}>
      {label}
    </StatePill>
  );
}

/** Who opened it, into which branch when it isn't the repository's default one, how big it is, its stack and labels. Its title and state are in the header. */
function Title({ pull }: { pull: PullDetail }) {
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-fg-subtle">
        <span className="flex items-center gap-1.5">
          <Avatar actor={pull.author} size={18} />
          <span className="font-medium text-fg-muted">{pull.author?.login ?? "ghost"}</span>
          <span>opened {ago(pull.createdAt)}</span>
        </span>
        {pull.defaultBranch && pull.baseRef !== pull.defaultBranch && (
          <span className="flex min-w-0 items-center gap-1.5">
            into <span className="min-w-0 max-w-72 truncate rounded bg-bg-active px-1.5 py-0.5 font-mono text-[11.5px]">{pull.baseRef}</span>
          </span>
        )}
        <span className="tabular">
{plural(pull.commitCount, "commit")}</span>
        {pull.headCommit && (
          <span className="text-fg-faint">
            {pull.headCommit.pushedAt ? `last push ${ago(pull.headCommit.pushedAt)}` : `last commit ${ago(pull.headCommit.date)}`}
          </span>
        )}
        {pull.stack && (
          <Tooltip label="Show the stack">
            <button type="button" onClick={() => scrollToSection("stack")} className="flex items-center gap-1 rounded px-1 hover:bg-bg-hover hover:text-fg">
              <Layers size={13} />
              Layer {pull.stack.position} of {pull.stack.size}
            </button>
          </Tooltip>
        )}
        <Labels pull={pull} />
      </div>
      <LinearLinks pull={pull} />
    </div>
  );
}

/** "just now", "40s ago", "5m ago". */
const sinceText = (at: number, now = Date.now()) => {
  const seconds = Math.round((now - at) / 1000);
  return seconds < 5 ? "just now" : seconds < 60 ? `${seconds}s ago` : ago(new Date(at).toISOString(), now);
};

/**
 * How fresh what's shown is, and a click reads it again. It says when what's shown is known to be
 * outdated: GitHub is still making a change (the branch being updated, a push), or couldn't be
 * asked. It spins while the pull request is read again; taking its pulse doesn't show.
 */
function FreshnessMark({ freshness }: { freshness: Freshness }) {
  const { waiting, fetching, error, budget, checkedAt } = freshness;
  const asOf = checkedAt ? sinceText(checkedAt) : "";
  const stopped = !waiting && (!!error || budget === "out");
  const label = waiting ? `${waiting}…` : stopped ? "Not updating" : null;
  const tooltip = waiting
    ? "GitHub doesn't show it yet: Piccolo asks every few seconds."
    : error
      ? `${error.replace(/\.$/, "")}. What's shown is from ${asOf}. Click to try again.`
      : budget === "out"
        ? `Little is left of GitHub's hourly allowance, so Piccolo stopped checking by itself. What's shown is from ${asOf}. Click to read it again.`
        : `Up to date ${asOf}${budget === "low" ? ", checking less often: GitHub's hourly allowance is running low" : ""} · click to read it again`;
  return (
    <Tooltip label={tooltip}>
      <button
        type="button"
        aria-label={label ?? "Read it again"}
        aria-busy={fetching || !!waiting}
        onClick={freshness.refresh}
        className={cn(
          "flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] hover:bg-bg-hover",
          stopped ? "text-warn" : waiting ? "text-fg-muted" : "text-fg-faint hover:text-fg",
        )}
      >
        {stopped && !fetching ? <CircleAlert size={13} /> : <RefreshCw size={13} className={cn((fetching || waiting) && "animate-spin")} />}
        {label && <span className="whitespace-nowrap">{label}</span>}
      </button>
    </Tooltip>
  );
}

/** The four things that decide whether it can merge, at a glance. Each jumps to its section. */
function Readiness({ pull }: { pull: PullDetail }) {
  const checks = summarizeChecks(pull.checks);
  const reviews = summarizeReviews(pull);
  const threads = summarizeThreads(pull);
  const merge = summarizeMerge(pull);
  const jump = scrollToSection;
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <Tile label="Merge" summary={merge} action={<UpdateBranch pull={pull} />} />
      <Tile label="Checks" summary={checks} onClick={() => jump(document.getElementById("failures") ? "failures" : "checks")} />
      <Tile label="Reviews" summary={reviews} onClick={() => jump("conversation")}>
        <ReviewerFaces pull={pull} />
      </Tile>
      <Tile label="Threads" summary={threads} onClick={() => jump("conversation")} />
    </div>
  );
}

const DOT: Record<Tone, string> = {
  ok: "bg-add",
  bad: "bg-del",
  warn: "bg-warn",
  pending: "bg-warn animate-pulse",
  neutral: "bg-fg-faint",
};

/** One of them: a button where it jumps to its section. `children` go at the end of its last line. */
/** A summary of one side of it; `action`, a small control, sits on its top row and leaves the detail line whole. */
function Tile({ label, summary, onClick, children, action }: { label: string; summary: { tone: Tone; title: string; detail: string }; onClick?: () => void; children?: ReactNode; action?: ReactNode }) {
  const className = "flex min-w-0 flex-col items-start gap-1 rounded-lg border border-border-subtle bg-bg-raised px-3 py-2.5 text-left";
  const content = (
    <>
      <span className="flex w-full items-center gap-1.5 text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
        <span className={cn("size-2 rounded-full", DOT[summary.tone])} />
        {label}
        {onClick && <ChevronRight size={12} className="ml-auto" />}
        {action && <span className="-my-1.5 ml-auto flex font-medium tracking-normal normal-case">{action}</span>}
      </span>
      <span className={cn("text-[14px] font-semibold", toneText[summary.tone])}>{summary.title}</span>
      <span className="flex h-6 w-full min-w-0 items-center gap-2">
        <span className="truncate text-[12px] text-fg-subtle">{summary.detail || " "}</span>
        {children}
      </span>
    </>
  );
  if (!onClick) return <div className={className}>{content}</div>;
  return (
    <button type="button" onClick={onClick} className={cn(className, "hover:border-border")}>
      {content}
    </button>
  );
}

function ReviewerFaces({ pull }: { pull: PullDetail }) {
  const faces = [
    ...pull.verdicts.map((v) => ({ key: v.author.login, actor: v.author, ring: v.state === "approved" ? "ring-add" : v.state === "changes_requested" ? "ring-del" : "ring-border" })),
    ...pull.pendingReviewers
      .filter((r) => !r.isTeam)
      .map((r) => ({ key: r.name, actor: { login: r.name, avatarUrl: r.avatarUrl, isBot: false }, ring: "ring-warn" })),
  ];
  if (faces.length === 0) return null;
  return (
    <span className="ml-auto flex shrink-0 -space-x-1">
      {faces.slice(0, 5).map((f) => (
        <Avatar key={f.key} actor={f.actor} size={18} className={cn("ring-2", f.ring)} />
      ))}
    </span>
  );
}

/**
 * The description, cut short when long. Where the signed-in user may, a pencil edits its Markdown in
 * place: ⌘↩ saves, Esc cancels. An agent on its worktree can be asked to bring it up to date.
 */
function Description({ pull }: { pull: PullDetail }) {
  const body = pull.body.replace(/<!--[\s\S]*?-->/g, "").trim();
  const long = body.length > 900 || body.split("\n").length > 18;
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const edit = useEditPull(pull);
  const worktree = useCheckedOut();
  const actions = pull.canEdit && (
    <DescriptionActions
      onEdit={() => setEditing(true)}
      worktree={pull.state === "open" ? worktree : undefined}
      pull={pull.url}
      onUpdated={() => rereadPull(pull)}
    />
  );
  if (editing)
    return (
      <DescriptionEditor
        body={pull.body}
        onCancel={() => setEditing(false)}
        onSave={(next) => {
          if (next !== pull.body) edit.mutate({ body: next });
          setEditing(false);
        }}
      />
    );
  return (
    <section>
      <div className="group/description relative rounded-lg border border-border-subtle bg-bg-raised p-4">
        {body ? (
          <>
            <div className={cn(long && !expanded && "max-h-72 overflow-hidden")}>
              {actions}
              {/* Just edited, it shows from its Markdown until GitHub renders it. */}
              {pull.bodyHtml ? <Html html={pull.bodyHtml} className="text-fg-muted" /> : <Markdown text={body} className="text-fg-muted" />}
            </div>
            {long && (
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className={cn(
                  "text-[12px] text-accent hover:underline",
                  !expanded && "absolute inset-x-4 bottom-3 bg-gradient-to-t from-bg-raised from-40% to-transparent pt-10 text-left",
                )}
              >
                {expanded ? "Show less" : "Show the whole description"}
              </button>
            )}
          </>
        ) : (
          <div className="flow-root">
            {actions}
            <p className="text-[12.5px] text-fg-faint italic">No description.</p>
          </div>
        )}
      </div>
      {edit.isError && <p className="selectable mt-1.5 text-[12px] text-del">Couldn't change the description: {edit.error.message ?? String(edit.error)}</p>}
    </section>
  );
}

/** The description's Markdown as GitHub has it, comments and all, in a plain field. */
function DescriptionEditor({ body, onCancel, onSave }: { body: string; onCancel: () => void; onSave: (body: string) => void }) {
  const [text, setText] = useState(body);
  useUnsentText(text !== body);
  return (
    <section
      className="space-y-2.5 rounded-lg border border-border-subtle bg-bg-raised p-4"
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.metaKey) {
          e.preventDefault();
          onSave(text);
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="What changed and why, in Markdown"
        aria-label="Description"
        rows={Math.min(28, Math.max(8, text.split("\n").length + 1))}
        className="w-full resize-y rounded-md border border-border bg-bg px-3 py-2 font-mono text-[12.5px] leading-5 text-fg outline-none placeholder:text-fg-faint focus:border-accent"
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-[11.5px] text-fg-faint">⌘↩ saves · Esc cancels</span>
        <button type="button" onClick={onCancel} className="h-7 rounded-md px-3 text-[12px] font-medium text-fg-muted hover:bg-bg-hover hover:text-fg">
          Cancel
        </button>
        <button type="button" onClick={() => onSave(text)} className="h-7 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-fg hover:bg-primary-hover">
          Save
        </button>
      </div>
    </section>
  );
}

function DetailSkeleton() {
  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-6 pt-5">
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <div className="grid grid-cols-4 gap-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20" />
        ))}
      </div>
      <Skeleton className="h-24" />
      <Skeleton className="h-64" />
    </div>
  );
}
