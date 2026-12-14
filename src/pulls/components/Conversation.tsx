import { Check, ChevronRight, CircleDot, ExternalLink, EyeOff, FileCode2, LoaderCircle, MessageSquare, Rocket, Undo2 } from "lucide-react";
import { parsePatchFiles, type FileDiffOptions } from "@pierre/diffs";
import { FileDiff as HighlightedDiff } from "@pierre/diffs/react";
import { useMemo, useState, type ReactNode } from "react";
import { RequestChangesButton } from "../../components/RequestBotChanges";
import { openLink } from "../lib/api";
import { botName, cleanBody, isKnownReviewer, isQuietBot } from "../lib/bots";
import { unsafeCSS, viewStyle } from "../lib/codeViewStyle";
import { commentedLines, linesPatch } from "../lib/hunk";
import { useResolveThread } from "../lib/queries";
import { ago, cn, plural, timeAgo } from "../lib/utils";
import type { Actor, Comment, PullDetail, Review, Thread } from "../types";
import { Html } from "./Html";
import { useReactions } from "./Reactions";
import { CommentBox, QuoteReplyButton, ThreadReply, useConversation } from "./Reply";
import { Avatar, SectionTitle, Tooltip } from "./ui";

type Item =
  | { kind: "comment"; at: string; comment: Comment }
  | { kind: "review"; at: string; review: Review }
  | { kind: "thread"; at: string; thread: Thread };

const isBot = (a: Actor | null) => !!a?.isBot;

/** A review that says something: a verdict, or a summary. A bare "commented" only holds threads. */
const speaks = (r: Review) => r.state === "approved" || r.state === "changes_requested" || cleanBody(r.body) !== "";

type BotItems = Map<string, { actor: Actor; items: Item[] }>;

/**
 * Everything said on the pull request, split by who said it: people, bots that review the code, and
 * other apps (CI, deployments, coverage). GitHub doesn't say which bots are AI, so a bot reviews when
 * it left a review or a code thread, or is a reviewer known by name. Threads go by who started them.
 */
export function splitConversation(pull: PullDetail): { people: Item[]; reviewers: BotItems; apps: BotItems } {
  const items: Item[] = [
    ...pull.comments.map((comment) => ({ kind: "comment" as const, at: comment.createdAt, comment })),
    ...pull.reviews.filter(speaks).map((review) => ({ kind: "review" as const, at: review.createdAt, review })),
    ...pull.threads.map((thread) => ({ kind: "thread" as const, at: thread.comments[0].createdAt, thread })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const author = (i: Item) => (i.kind === "comment" ? i.comment.author : i.kind === "review" ? i.review.author : i.thread.comments[0].author);
  const bots = new Map<string, { actor: Actor; items: Item[] }>();
  const people: Item[] = [];
  for (const item of items) {
    const a = author(item);
    if (a && isBot(a)) {
      const entry = bots.get(a.login) ?? { actor: a, items: [] };
      entry.items.push(item);
      bots.set(a.login, entry);
    } else people.push(item);
  }
  const reviewers: BotItems = new Map();
  const apps: BotItems = new Map();
  for (const [login, entry] of bots) {
    const reviews = isKnownReviewer(login) || entry.items.some((i) => i.kind !== "comment");
    (reviews ? reviewers : apps).set(login, entry);
  }
  return { people, reviewers, apps };
}

/** What people said, oldest first, with what's new since `since` marked. */
export function People({ items, since, viewer }: { items: Item[]; since: string | null; viewer: string }) {
  // Until somebody has commented, only the box to comment in.
  if (items.length === 0)
    return (
      <section id="conversation">
        <CommentBox />
      </section>
    );
  return (
    <section id="conversation">
      <SectionTitle count={items.length}>People</SectionTitle>
      <div className="space-y-2">
        {items.map((item) => (
          <ItemCard key={itemKey(item)} item={item} since={since} viewer={viewer} />
        ))}
        <CommentBox />
      </div>
    </section>
  );
}

const itemKey = (i: Item) => (i.kind === "comment" ? i.comment.id : i.kind === "review" ? i.review.id : i.thread.id);

function ItemCard({ item, since, viewer, compact }: { item: Item; since: string | null; viewer: string; compact?: boolean }) {
  if (item.kind === "comment") return <CommentCard comment={item.comment} since={since} viewer={viewer} compact={compact} />;
  if (item.kind === "review") return <CommentCard comment={item.review} review={item.review} since={since} viewer={viewer} compact={compact} />;
  return <ThreadCard thread={item.thread} since={since} viewer={viewer} />;
}

const isNew = (c: Comment, since: string | null, viewer: string) => !!since && c.createdAt > since && c.author?.login !== viewer;

function NewBadge() {
  return <span className="rounded-full bg-news-soft px-1.5 text-[10.5px] font-semibold text-news">New</span>;
}

const VERDICT: Record<string, { label: string; className: string; icon: ReactNode }> = {
  approved: { label: "approved", className: "text-add", icon: <Check size={13} /> },
  changes_requested: { label: "requested changes", className: "text-del", icon: <CircleDot size={13} /> },
  dismissed: { label: "review dismissed", className: "text-fg-faint", icon: null },
  commented: { label: "reviewed", className: "text-fg-subtle", icon: null },
};

function CommentHeader({ comment, review, since, viewer, right }: { comment: Comment; review?: Review; since: string | null; viewer: string; right?: ReactNode }) {
  const verdict = review ? VERDICT[review.state] : null;
  return (
    <div className="flex items-center gap-2 text-[12.5px]">
      <Avatar actor={comment.author} size={20} />
      <span className="font-semibold text-fg">{comment.author ? (comment.author.isBot ? botName(comment.author.login) : comment.author.login) : "ghost"}</span>
      {verdict && (
        <span className={cn("flex items-center gap-1 font-medium", verdict.className)}>
          {verdict.icon}
          {verdict.label}
        </span>
      )}
      <Tooltip label={new Date(comment.createdAt).toLocaleString()}>
        <span className="text-fg-faint">{ago(comment.createdAt)}</span>
      </Tooltip>
      {isNew(comment, since, viewer) && <NewBadge />}
      <span className="ml-auto flex items-center gap-1">
        {right}
        <Tooltip label="Open on GitHub">
          <button
            type="button"
            aria-label="Open on GitHub"
            onClick={() => openLink(comment.url)}
            className="inline-flex size-6 items-center justify-center rounded text-fg-faint opacity-0 group-hover:opacity-100 hover:bg-bg-hover hover:text-fg"
          >
            <ExternalLink size={12} />
          </button>
        </Tooltip>
      </span>
    </div>
  );
}

function CommentCard({ comment, review, since, viewer, compact }: { comment: Comment; review?: Review; since: string | null; viewer: string; compact?: boolean }) {
  const [showHidden, setShowHidden] = useState(false);
  const body = comment.author?.isBot ? cleanBody(comment.body) : comment.body.trim();
  const reactions = useReactions(comment);
  return (
    <article className={cn("group rounded-lg border bg-bg-raised", compact ? "border-transparent bg-transparent p-0" : "border-border-subtle p-3", isNew(comment, since, viewer) && !compact && "border-news/40")}>
      <CommentHeader
        comment={comment}
        review={review}
        since={since}
        viewer={viewer}
        right={
          <>
            {/* A code thread has its own Reply. */}
            {!compact && <QuoteReplyButton comment={comment} />}
            {reactions.picker}
          </>
        }
      />
      {comment.minimized && !showHidden ? (
        <button type="button" onClick={() => setShowHidden(true)} className="mt-2 flex items-center gap-1.5 text-[12px] text-fg-faint hover:text-fg">
          <EyeOff size={12} /> Hidden on GitHub, show anyway
        </button>
      ) : (
        body && <Html html={comment.bodyHtml} className="mt-2 pl-7 text-fg-muted" />
      )}
      {review && review.lineComments > 0 && !body && <p className="mt-1 pl-7 text-[12px] text-fg-faint">{plural(review.lineComments, "comment")} on the code</p>}
      {reactions.list && <div className="pl-7">{reactions.list}</div>}
    </article>
  );
}

function ThreadCard({ thread, since, viewer }: { thread: Thread; since: string | null; viewer: string }) {
  const hasNew = thread.comments.some((c) => isNew(c, since, viewer));
  const [open, setOpen] = useState(!thread.resolved || hasNew);
  const [first, ...replies] = thread.comments;
  return (
    <article className={cn("rounded-lg border border-border-subtle bg-bg-raised", hasNew && "border-news/40")}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-t-lg border-b border-border-subtle px-3 py-1.5 text-left text-[12px] hover:bg-bg-hover"
        style={open ? undefined : { borderBottomColor: "transparent" }}
      >
        <ChevronRight size={13} className={cn("shrink-0 text-fg-faint transition-transform", open && "rotate-90")} />
        <FileCode2 size={13} className="shrink-0 text-fg-faint" />
        <span className="truncate font-mono text-[11.5px] text-fg-subtle" title={thread.path}>
          {thread.path}
          {thread.line ? `:${thread.line}` : ""}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {!open && (
            <span className="flex items-center gap-1 text-fg-faint">
              <Avatar actor={first.author} size={14} />
              <MessageSquare size={11} />
              {thread.comments.length}
            </span>
          )}
          {hasNew && <NewBadge />}
          {thread.outdated && <span className="text-fg-faint">Outdated</span>}
          {thread.resolved ? <span className="text-add">Resolved</span> : <span className="text-warn">Open</span>}
        </span>
      </button>
      {open && thread.diffHunk && <CommentedLines thread={thread} />}
      {open && (
        <div className="space-y-3 p-3">
          <CommentCard comment={first} since={since} viewer={viewer} compact />
          {replies.map((c) => (
            <div key={c.id} className="border-l-2 border-border-subtle pl-3">
              <CommentCard comment={c} since={since} viewer={viewer} compact />
            </div>
          ))}
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <ThreadReply thread={thread} />
            </div>
            {isBot(first.author) && !thread.resolved && <RequestChangesButton thread={thread} />}
            <ResolveButton thread={thread} onResolved={() => setOpen(false)} />
          </div>
        </div>
      )}
    </article>
  );
}

/** The code a thread is about, as GitHub shows it above the thread: the lines as they were commented on, highlighted. */
function CommentedLines({ thread }: { thread: Thread }) {
  const diff = useMemo(() => {
    const lines = commentedLines(thread.diffHunk!, thread.startLine, thread.side);
    if (lines.length === 0) return null;
    const patch = linesPatch(thread.path, lines);
    return parsePatchFiles(patch, `thread-${thread.id}`)[0]?.files[0] ?? null;
  }, [thread.diffHunk, thread.startLine, thread.side, thread.path, thread.id]);
  if (!diff) return null;
  return (
    <div className="border-b border-border-subtle">
      <HighlightedDiff fileDiff={diff} options={COMMENTED_LINES_OPTIONS} style={viewStyle} />
    </div>
  );
}

/** As Files changed draws diffs, without the separator above the lines or the card's rounded corners. */
const COMMENTED_LINES_OPTIONS: FileDiffOptions<undefined, undefined> = {
  themeType: "system",
  diffStyle: "unified",
  diffIndicators: "classic",
  hunkSeparators: "simple",
  lineDiffType: "word-alt",
  overflow: "scroll",
  disableFileHeader: true,
  unsafeCSS: `${unsafeCSS}
  [data-separator] { display: none; }
  [data-diff] { border-radius: 0; }`,
};

/** Resolves the thread, which then folds, or unresolves it, when GitHub lets the viewer. */
function ResolveButton({ thread, onResolved }: { thread: Thread; onResolved: () => void }) {
  const { pull } = useConversation();
  const change = useResolveThread(pull);
  const resolve = !thread.resolved;
  if (resolve ? !thread.canResolve : !thread.canUnresolve) return null;
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        disabled={change.isPending}
        onClick={() => change.mutate({ thread: thread.id, resolve }, { onSuccess: () => resolve && onResolved() })}
        className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg px-3 py-1.5 text-[12.5px] whitespace-nowrap text-fg-subtle hover:border-border hover:text-fg disabled:opacity-60"
      >
        {change.isPending ? <LoaderCircle size={13} className="animate-spin" /> : resolve ? <Check size={13} /> : <Undo2 size={13} />}
        {resolve ? "Resolve" : "Unresolve"}
      </button>
      {change.error && <p className="max-w-56 text-right text-[11.5px] text-del">{change.error.message}</p>}
    </div>
  );
}

/**
 * What bots said, one card each, under `title`; nothing when none did. Bots mostly keep one comment up to date, so a bot's newest item
 * shows and the rest fold away. Threads a bot started stay open while unresolved.
 */
export function Bots({
  id,
  title,
  bots,
  since,
  viewer,
  previewComments,
}: {
  id: string;
  title: string;
  bots: BotItems;
  since: string | null;
  viewer: string;
  /** Comments the previews were read from: they only repeat what Previews shows. */
  previewComments: Set<string>;
}) {
  const shown = [...bots.values()].filter(
    (b) => !isQuietBot(b.actor.login) && !b.items.every((i) => i.kind === "comment" && previewComments.has(i.comment.id)),
  );
  const list = shown.sort((a, b) => (b.items.at(-1)?.at ?? "").localeCompare(a.items.at(-1)?.at ?? ""));
  if (list.length === 0) return null;
  return (
    <section id={id}>
      <SectionTitle count={list.length}>{title}</SectionTitle>
      <div className="space-y-2">
        {list.map((b) => (
          <BotCard key={b.actor.login} actor={b.actor} items={b.items} since={since} viewer={viewer} previewComments={previewComments} reviews={id === "bots"} />
        ))}
      </div>
    </section>
  );
}

function BotCard({
  actor,
  items,
  since,
  viewer,
  previewComments,
  reviews,
}: {
  actor: Actor;
  items: Item[];
  since: string | null;
  viewer: string;
  previewComments: Set<string>;
  /** A bot that reviews the code: what it says can go to an agent to address (Request changes). */
  reviews: boolean;
}) {
  const notes = items.filter((i) => i.kind !== "thread");
  const threads = items.filter((i): i is Extract<Item, { kind: "thread" }> => i.kind === "thread");
  const openThreads = threads.filter((t) => !t.thread.resolved);
  const latest = notes.at(-1);
  const older = notes.slice(0, -1);
  const [expanded, setExpanded] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const hasNew = items.some((i) =>
    i.kind === "thread" ? i.thread.comments.some((c) => isNew(c, since, viewer)) : isNew(i.kind === "comment" ? i.comment : i.review, since, viewer),
  );
  const latestComment = latest ? (latest.kind === "comment" ? latest.comment : latest.kind === "review" ? latest.review : null) : null;
  const latestBody = latestComment ? cleanBody(latestComment.body) : "";
  const long = latestBody.length > 600 || latestBody.split("\n").length > 14;
  const postedPreviews = latest?.kind === "comment" && previewComments.has(latest.comment.id);
  const reactions = useReactions(latestComment);
  return (
    <article className={cn("rounded-lg border border-border-subtle bg-bg-raised", hasNew && "border-news/40")}>
      <header className="group flex items-center gap-2 border-b border-border-subtle px-3 py-2 text-[12.5px]">
        <Avatar actor={actor} size={20} />
        <span className="font-semibold text-fg">{botName(actor.login)}</span>
        <span className="text-fg-faint">{timeAgo(items.at(-1)!.at)}</span>
        {hasNew && <NewBadge />}
        <span className="ml-auto text-[11.5px] text-fg-faint">
          {[notes.length ? plural(notes.length, "comment") : "", threads.length ? plural(threads.length, "thread") : ""].filter(Boolean).join(" · ")}
        </span>
        {latestComment && (
          <span className="flex items-center gap-1">
            {reviews && latestBody && <RequestChangesButton comment={latestComment} compact />}
            <QuoteReplyButton comment={latestComment} />
            {reactions.picker}
          </span>
        )}
      </header>
      <div className="space-y-2 p-3">
        {postedPreviews && !expanded && (
          <button type="button" onClick={() => setExpanded(true)} className="flex items-center gap-1.5 text-[12.5px] text-fg-subtle hover:text-fg">
            <Rocket size={13} className="text-news" />
            Posted the previews above
            <span className="text-fg-faint">· show the comment</span>
          </button>
        )}
        {latest && latestBody && (!postedPreviews || expanded) && (
          <div className="relative">
            <div className={cn(long && !expanded && "max-h-56 overflow-hidden")}>
              <Html html={latestComment!.bodyHtml} className="text-fg-muted" />
            </div>
            {(long || postedPreviews) && (
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className={cn("text-[12px] text-accent hover:underline", !expanded && "absolute inset-x-0 bottom-0 bg-gradient-to-t from-bg-raised from-40% to-transparent pt-8 text-left")}
              >
                {expanded ? "Show less" : "Show all"}
              </button>
            )}
          </div>
        )}
        {latest && !latestBody && latest.kind === "review" && <p className="text-[12px] text-fg-faint">Reviewed the code.</p>}
        {reactions.list}
        {openThreads.map((t) => (
          <ThreadCard key={t.thread.id} thread={t.thread} since={since} viewer={viewer} />
        ))}
        {threads.length > openThreads.length && (
          <Fold open={showResolved} onToggle={() => setShowResolved((s) => !s)} label={`${threads.length - openThreads.length} resolved ${threads.length - openThreads.length === 1 ? "thread" : "threads"}`}>
            {threads
              .filter((t) => t.thread.resolved)
              .map((t) => (
                <ThreadCard key={t.thread.id} thread={t.thread} since={since} viewer={viewer} />
              ))}
          </Fold>
        )}
        {older.length > 0 && (
          <Fold open={showOlder} onToggle={() => setShowOlder((s) => !s)} label={`${plural(older.length, "earlier comment")}`}>
            {older.map((i) => (
              <ItemCard key={itemKey(i)} item={i} since={since} viewer={viewer} />
            ))}
          </Fold>
        )}
      </div>
    </article>
  );
}

function Fold({ open, onToggle, label, children }: { open: boolean; onToggle: () => void; label: string; children: ReactNode }) {
  return (
    <div>
      <button type="button" onClick={onToggle} className="flex items-center gap-1 text-[12px] text-fg-subtle hover:text-fg">
        <ChevronRight size={13} className={cn("transition-transform", open && "rotate-90")} />
        {label}
      </button>
      {open && <div className="mt-2 space-y-2">{children}</div>}
    </div>
  );
}
