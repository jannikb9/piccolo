import { CheckCircle2, ChevronRight, EyeOff, MessageSquare, MessageSquarePlus, Pencil, RotateCcw, ThumbsUp, Trash2, User } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { showError } from "../lib/api";
import { markdownPreview } from "../lib/markdown";
import { clipboardImages, prepareImage, type DraftImage } from "../lib/images";
import { useAddGeneralThread, useDeleteComment, useEditComment, useReplyThread, useSetThreadDismissed, useSetThreadResolved, useSetThumbsUp } from "../lib/queries";
import { hasUnread, useMarkReadOnScreen } from "../lib/unread";
import { agentLabel, cn, timeAgo } from "../lib/utils";
import { editKey, replyKey, useStore } from "../store";
import type { CommentMessage, ExcerptRow, GeneralThread, LineRange, Thread, Worktree } from "../types";
import { DraftImages, MessageImages, useDraftImages } from "./Images";
import { AgentIcon } from "./AgentIcon";
import { Markdown } from "./Markdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { Button, Tooltip } from "./ui";

/** "line 12", "lines 12–14"; ranges across both sides of a unified diff name the sides. */
export function describeRange(range: LineRange): string {
  const { startSide, startLine, endSide, endLine } = range;
  const sign = (side: LineRange["startSide"]) => (side === "deletions" ? "−" : "+");
  if (startSide !== endSide) return `lines ${sign(startSide)}${startLine} to ${sign(endSide)}${endLine}`;
  const prefix = startSide === "deletions" ? "−" : "";
  return startLine === endLine ? `line ${prefix}${startLine}` : `lines ${prefix}${startLine}–${prefix}${endLine}`;
}

/**
 * Card chrome shared by threads and the composer, inset from the diff's edges. Cards sit in a diff
 * column, so their content (an excerpt's long lines, an image) mustn't widen it: inline-size
 * containment makes them take the column's width instead of their content's.
 */
function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="px-3 py-2 font-sans [contain:inline-size]">
      <div className={cn("max-w-[760px] overflow-hidden rounded-lg border border-border bg-bg-raised text-[13px]", className)}>
        {children}
      </div>
    </div>
  );
}

/** A Markdown field that renders as you type; ⌘↩ submits and Esc cancels. Pasted screenshots attach to `imageKey`. */
function CommentField({
  imageKey,
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
  autoFocus,
}: {
  imageKey: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  placeholder: string;
  autoFocus?: boolean;
}) {
  const addImages = useStore((s) => s.addDraftImages);
  const hasImages = useDraftImages(imageKey).length > 0;

  const onPasteFiles = (data: DataTransfer) => {
    const files = clipboardImages(data);
    if (files.length === 0) return false;
    Promise.all(files.map(prepareImage)).then(
      (images: DraftImage[]) => addImages(imageKey, images),
      (error) => showError("Couldn't paste the image", String(error)),
    );
    return true;
  };

  return (
    <>
      <MarkdownEditor
        value={value}
        onChange={onChange}
        onSubmit={() => (value.trim() || hasImages) && onSubmit()}
        onCancel={onCancel}
        onPasteFiles={onPasteFiles}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className="max-h-80 min-h-[74px] overflow-y-auto px-3 py-2.5 text-fg caret-accent"
      />
      <DraftImages imageKey={imageKey} />
    </>
  );
}

function FieldActions({
  hint,
  submitLabel,
  canSubmit,
  pending,
  onSubmit,
  onCancel,
  error,
}: {
  hint: string;
  submitLabel: string;
  canSubmit: boolean;
  pending: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  error?: unknown;
}) {
  return (
    <div className="flex items-center gap-1.5 px-2 pb-2">
      {error ? (
        <span className="selectable min-w-0 flex-1 truncate px-1 text-[12px] text-del" title={String(error)}>
          {String(error)}
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate px-1 text-[11px] text-fg-faint">{hint}</span>
      )}
      <Button onClick={onCancel}>Cancel</Button>
      <Button variant="primary" disabled={!canSubmit || pending} onClick={onSubmit}>
        {submitLabel}
      </Button>
    </div>
  );
}

/** The form for a new comment, shown below the selected lines. */
export function Composer({
  draftKey,
  range,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  draftKey: string;
  range: LineRange;
  pending: boolean;
  error?: unknown;
  onSubmit: (body: string, images: DraftImage[]) => void;
  onCancel: () => void;
}) {
  const body = useStore((s) => s.drafts[draftKey]?.body ?? "");
  const setDraftBody = useStore((s) => s.setDraftBody);
  const images = useDraftImages(draftKey);
  const canSubmit = !!body.trim() || images.length > 0;
  const submit = () => canSubmit && onSubmit(body, images);
  // Esc only closes an empty draft, so a stray keypress can't lose text.
  const cancel = () => !canSubmit && onCancel();

  return (
    <Card className="focus-within:border-border-strong">
      <div className="border-b border-border-subtle px-3 py-1.5 text-[12px] text-fg-subtle">
        Comment on {describeRange(range)}
      </div>
      <CommentField
        imageKey={draftKey}
        value={body}
        onChange={(value) => setDraftBody(draftKey, value)}
        onSubmit={submit}
        onCancel={cancel}
        placeholder="Leave a comment, or paste a screenshot"
        autoFocus
      />
      <FieldActions
        hint="⌘↩ to comment"
        submitLabel="Comment"
        canSubmit={canSubmit}
        pending={pending}
        error={error}
        onSubmit={submit}
        onCancel={onCancel}
      />
    </Card>
  );
}

/** How long a thread picked in the comment list stays highlighted. */
const HIGHLIGHT_MS = 1600;

/** Whether `threadId` was just picked in the comment list (it may only now scroll into view). */
function useJustRevealed(threadId: number): boolean {
  const at = useStore((s) => (s.reveal?.threadId === threadId ? s.reveal.at : 0));
  const [on, setOn] = useState(false);
  useEffect(() => {
    const left = at + HIGHLIGHT_MS - Date.now();
    if (left <= 0) return;
    setOn(true);
    const timer = setTimeout(() => setOn(false), left);
    return () => clearTimeout(timer);
  }, [at]);
  return on;
}

export function ThreadCard({ thread, note }: { thread: Thread | GeneralThread; note?: ReactNode }) {
  const revealed = useJustRevealed(thread.id);
  const [expanded, setExpanded] = useState(false);
  const setResolved = useSetThreadResolved();
  const setDismissed = useSetThreadDismissed();
  const first = thread.messages[0];
  // Picked in the comment list: a resolved thread opens up.
  useEffect(() => {
    if (revealed) setExpanded(true);
  }, [revealed]);

  const resolvedLabel = (
    <>
      {thread.dismissed ? <EyeOff className="size-3.5 shrink-0" /> : <CheckCircle2 className="size-3.5 shrink-0 text-add" />}
      <span className="shrink-0 font-medium">{thread.dismissed ? "Dismissed" : "Resolved"}</span>
    </>
  );

  if (thread.resolved && !expanded) {
    return (
      <div className="px-3 py-1.5 font-sans [contain:inline-size]">
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setExpanded(true)}
          className="flex h-8 w-full max-w-[760px] items-center gap-2 rounded-lg border border-border-subtle bg-bg px-3 text-left text-[12px] text-fg-subtle hover:border-border hover:text-fg-muted"
        >
          {resolvedLabel}
          <span className="min-w-0 flex-1 truncate">{markdownPreview(first?.body ?? "") || (first?.attachments.length ? "Image" : "")}</span>
          {hasUnread(thread) && <NewLabel />}
          <span className="tabular shrink-0 text-fg-faint">
            {thread.messages.length > 1 && `${thread.messages.length} comments`}
          </span>
          <ChevronRight className="size-3.5 shrink-0" />
        </button>
      </div>
    );
  }

  // Like GitHub, a comment on several lines names them (the card sits under the last one).
  const { position } = thread;
  const multiLine = !!position && (position.startSide !== position.endSide || position.startLine !== position.endLine);
  return (
    <Card className={cn("transition-shadow duration-500", revealed && "shadow-[0_0_0_2px_var(--accent)]")}>
      {/* Where the collapsed row was, so the same click closes it again. */}
      {thread.resolved && (
        <button
          type="button"
          aria-expanded
          onClick={() => setExpanded(false)}
          className="flex h-8 w-full items-center gap-2 border-b border-border-subtle px-3 text-left text-[12px] text-fg-subtle hover:bg-bg-hover hover:text-fg-muted"
        >
          {resolvedLabel}
          <span className="min-w-0 flex-1 truncate">{!note && multiLine && `Comment on ${describeRange(position)}`}</span>
          <ChevronRight className="size-3.5 shrink-0 rotate-90" />
        </button>
      )}
      {note ??
        (multiLine && !thread.resolved && (
          <div className="border-b border-border-subtle px-3 py-1.5 text-[12px] text-fg-subtle">
            Comment on {describeRange(position)}
          </div>
        ))}
      {thread.messages.map((message, i) => (
        <MessageRow key={message.id} message={message} isFirst={i === 0} />
      ))}
      {/* In a narrow card, the buttons move below an open reply. */}
      <div className="flex flex-wrap items-start justify-end gap-2 border-t border-border-subtle p-2">
        <ReplyBox threadId={thread.id} />
        {thread.resolved ? (
          <Button
            onClick={() => {
              setResolved.mutate({ id: thread.id, resolved: false });
              setExpanded(false);
            }}
          >
            <RotateCcw className="size-3.5" />
            {thread.dismissed ? "Reopen" : "Unresolve"}
          </Button>
        ) : (
          <div className="flex shrink-0 gap-2">
            <Tooltip label="Disregard this comment, but keep it so agents don't raise it again">
              <Button
                onClick={() => {
                  setDismissed.mutate({ id: thread.id, dismissed: true });
                  setExpanded(false);
                }}
                disabled={setDismissed.isPending}
              >
                <EyeOff className="size-3.5" />
                Dismiss
              </Button>
            </Tooltip>
            {/* Collapses it, even when it was opened by picking it in the comment list. */}
            <Button
              onClick={() => {
                setResolved.mutate({ id: thread.id, resolved: true });
                setExpanded(false);
              }}
              disabled={setResolved.isPending}
            >
              <CheckCircle2 className="size-3.5" />
              Resolve
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

/** "You", or the agent's name as it signed ("Codex"), or "Agent". */
export function authorLabel(message: CommentMessage): string {
  if (message.author === "reviewer") return "You";
  return message.authorName ? agentLabel(message.authorName) : "Agent";
}

/** The author's mark: known agents their own, others a bot, the reviewer a person. */
export function AuthorAvatar({ message }: { message: CommentMessage }) {
  const isAgent = message.author === "agent";
  const brand = isAgent && (message.authorName === "claude" || message.authorName === "codex");
  return (
    <span
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full",
        brand ? "" : isAgent ? "bg-accent-soft text-accent" : "bg-bg-active text-fg-muted",
      )}
    >
      {isAgent ? <AgentIcon name={message.authorName} className={brand ? "size-4" : "size-3"} /> : <User className="size-3" />}
    </span>
  );
}

/** Marks something you haven't seen before: an agent's message, commits since you requested changes. */
export function NewLabel() {
  return <span className="shrink-0 rounded-full bg-accent-soft px-1.5 text-[11px] leading-[18px] font-medium text-accent">New</span>;
}

function MessageRow({ message, isFirst }: { message: CommentMessage; isFirst: boolean }) {
  const isAgent = message.author === "agent";
  const editing = useStore((s) => s.editDrafts[message.id] !== undefined);
  const setEditDraft = useStore((s) => s.setEditDraft);
  const ref = useRef<HTMLDivElement>(null);
  useMarkReadOnScreen(ref, message);
  // Read once it's been on screen, but still marked while it stays there.
  const [isNew] = useState(message.unread);
  return (
    <div
      ref={ref}
      className={cn(
        "group relative border-border-subtle px-3 py-2.5 [&+&]:border-t",
        isNew && "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent",
      )}
    >
      <div className="flex h-5 items-center gap-2 text-[12px]">
        <AuthorAvatar message={message} />
        <span className="font-medium text-fg">{authorLabel(message)}</span>
        <Tooltip label={new Date(message.createdAt).toLocaleString()}>
          <span className="tabular text-fg-subtle">{timeAgo(message.createdAt)}</span>
        </Tooltip>
        {message.editedAt && (
          <Tooltip label={`Edited ${new Date(message.editedAt).toLocaleString()}`}>
            <span className="text-fg-faint">edited</span>
          </Tooltip>
        )}
        {isNew && <NewLabel />}
        <span className="ml-auto flex items-center gap-0.5">
          {/* Only your own comments; an agent's answer stays as it wrote it. */}
          {!isAgent && !editing && (
            <button
              type="button"
              aria-label="Edit comment"
              onClick={() => setEditDraft(message.id, message.body)}
              className="flex h-5 items-center rounded px-1 text-fg-faint opacity-0 transition-[opacity,colors] group-hover:opacity-100 hover:text-fg-muted"
            >
              <Pencil className="size-3" />
            </button>
          )}
          <DeleteButton messageId={message.id} label={isFirst ? "Delete thread" : "Delete comment"} />
        </span>
      </div>
      {editing ? (
        <MessageEditor message={message} />
      ) : (
        message.body && (
          <Markdown text={message.body} className="mt-1 pl-7 text-fg-muted" />
        )
      )}
      <MessageImages attachments={message.attachments} />
      {isAgent && !editing && <ThumbsUpButton message={message} />}
      {!isAgent && !editing && <LikedBy names={message.likedBy} />}
    </div>
  );
}

/** Agents that agreed with your comment and had nothing to add. */
function LikedBy({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="mt-1.5 flex h-6 items-center gap-1.5 pl-7 text-[12px] text-fg-subtle">
      <ThumbsUp className="size-3.5 fill-current text-accent" />
      {names.map(agentLabel).join(", ")}
    </div>
  );
}

/** Marks an agent's message as good; it sits under the message and fills once given. */
function ThumbsUpButton({ message }: { message: CommentMessage }) {
  const setThumbsUp = useSetThumbsUp();
  const given = message.thumbsUp;
  const label = given ? "Remove thumbs up" : "Thumbs up";
  return (
    <div className="mt-1.5 pl-7">
      <Tooltip label={label}>
        <button
          type="button"
          aria-label={label}
          aria-pressed={given}
          onClick={() => setThumbsUp.mutate({ id: message.id, thumbsUp: !given })}
          className={cn(
            "flex h-6 items-center rounded-md px-1.5 transition-colors hover:bg-bg-hover",
            given ? "text-accent" : "text-fg-faint hover:text-fg-muted",
          )}
        >
          <ThumbsUp className={cn("size-3.5", given && "fill-current")} />
        </button>
      </Tooltip>
    </div>
  );
}

/** Deleting takes a second click, so a thread with replies isn't lost to a misclick. */
function DeleteButton({ messageId, label }: { messageId: number; label: string }) {
  const [armed, setArmed] = useState(false);
  const remove = useDeleteComment();
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => (armed ? remove.mutate(messageId) : setArmed(true))}
      className={cn(
        "flex h-5 items-center gap-1 rounded px-1 text-[11px] transition-[opacity,colors]",
        armed
          ? "bg-del-bg text-del opacity-100 hover:bg-del-gutter"
          : "text-fg-faint opacity-0 group-hover:opacity-100 hover:text-fg-muted",
      )}
    >
      <Trash2 className="size-3" />
      {armed && (label === "Delete thread" ? "Delete thread?" : "Delete?")}
    </button>
  );
}

/** Edits a message in place; pasted screenshots are added to the ones it has. */
function MessageEditor({ message }: { message: CommentMessage }) {
  const draft = useStore((s) => s.editDrafts[message.id] ?? "");
  const setEditDraft = useStore((s) => s.setEditDraft);
  const editComment = useEditComment();
  const key = editKey(message.id);
  const images = useDraftImages(key);
  const canSubmit = !!draft.trim() || images.length > 0 || message.attachments.length > 0;
  const changed = draft.trim() !== message.body.trim() || images.length > 0;
  const close = () => setEditDraft(message.id, null);
  const submit = () => {
    if (!canSubmit) return;
    if (!changed) return close();
    editComment.mutate({ id: message.id, body: draft, images }, { onSuccess: close });
  };
  return (
    <div className="mt-1.5 ml-7 rounded-lg border border-border bg-bg focus-within:border-border-strong">
      <CommentField
        imageKey={key}
        value={draft}
        onChange={(value) => setEditDraft(message.id, value)}
        onSubmit={submit}
        onCancel={() => !changed && close()}
        placeholder="Edit the comment, or paste a screenshot"
        autoFocus
      />
      <FieldActions
        hint="⌘↩ to save"
        submitLabel="Save"
        canSubmit={canSubmit}
        pending={editComment.isPending}
        error={editComment.error}
        onSubmit={submit}
        onCancel={close}
      />
    </div>
  );
}

function ReplyBox({ threadId }: { threadId: number }) {
  const draft = useStore((s) => s.replyDrafts[threadId]);
  const setReplyDraft = useStore((s) => s.setReplyDraft);
  const reply = useReplyThread();
  const key = replyKey(threadId);
  const images = useDraftImages(key);

  if (draft === undefined) {
    return (
      <button
        type="button"
        onClick={() => setReplyDraft(threadId, "")}
        className="h-7 flex-1 rounded-md border border-border-subtle bg-bg px-2.5 text-left text-[12px] text-fg-faint hover:border-border hover:text-fg-subtle"
      >
        Reply…
      </button>
    );
  }

  const canSubmit = !!draft.trim() || images.length > 0;
  const submit = () =>
    canSubmit && reply.mutate({ id: threadId, body: draft, images }, { onSuccess: () => setReplyDraft(threadId, null) });
  return (
    <div className="min-w-0 flex-[1_1_320px] rounded-lg border border-border bg-bg focus-within:border-border-strong">
      <CommentField
        imageKey={key}
        value={draft}
        onChange={(value) => setReplyDraft(threadId, value)}
        onSubmit={submit}
        onCancel={() => !canSubmit && setReplyDraft(threadId, null)}
        placeholder="Reply, or paste a screenshot"
        autoFocus
      />
      <FieldActions
        hint="⌘↩ to reply"
        submitLabel="Reply"
        canSubmit={canSubmit}
        pending={reply.isPending}
        error={reply.error}
        onSubmit={submit}
        onCancel={() => setReplyDraft(threadId, null)}
      />
    </div>
  );
}

/** The field of a general comment draft (`draftKey`: see `generalDrafts`). */
export function GeneralCommentField({
  draftKey,
  placeholder,
  onSubmit,
  onCancel,
}: {
  draftKey: string;
  placeholder: string;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const body = useStore((s) => s.generalDrafts[draftKey] ?? "");
  const setGeneralDraft = useStore((s) => s.setGeneralDraft);
  return (
    <CommentField
      imageKey={draftKey}
      value={body}
      onChange={(value) => setGeneralDraft(draftKey, value)}
      onSubmit={onSubmit}
      onCancel={onCancel}
      placeholder={placeholder}
      autoFocus
    />
  );
}

/**
 * Comments on the branch as a whole, above the diff, like the conversation of a GitHub pull
 * request: agents' summaries and points that aren't about particular lines.
 */
export function Conversation({ worktree, threads }: { worktree: Worktree; threads: GeneralThread[] }) {
  const collapsed = useStore((s) => !!s.conversationCollapsed[worktree.id]);
  const toggle = useStore((s) => s.toggleConversation);
  const open = threads.filter((t) => !t.resolved).length;
  if (threads.length === 0) return null;
  return (
    <section className="pt-3 font-sans">
      <button
        type="button"
        onClick={() => toggle(worktree.id)}
        aria-expanded={!collapsed}
        className="flex items-center gap-1.5 rounded px-1 text-[12px] font-medium text-fg-subtle hover:text-fg-muted"
      >
        <ChevronRight className={cn("size-3.5 transition-transform duration-150", !collapsed && "rotate-90")} />
        <MessageSquare className="size-3.5" />
        Conversation
        <span className="tabular font-normal text-fg-faint">
          {open > 0 ? `${open} open` : `${threads.length} closed`}
        </span>
      </button>
      {!collapsed && threads.map((thread) => <ThreadCard key={thread.id} thread={thread} />)}
    </section>
  );
}

/**
 * What sits above the diff, or under "No changes" when there's no diff: the conversation, then the
 * threads that can't sit in a file, each with why.
 */
export function BranchComments({
  worktree,
  generalThreads,
  detached,
}: {
  worktree: Worktree;
  generalThreads: GeneralThread[];
  detached: { thread: Thread; reason: string }[];
}) {
  return (
    <>
      <Conversation worktree={worktree} threads={generalThreads} />
      {detached.length > 0 && (
        <section className="pt-3 font-sans">
          <h2 className="flex items-center gap-1.5 px-1 text-[12px] font-medium text-fg-subtle">
            <MessageSquare className="size-3.5" />
            Comments outside the diff
          </h2>
          {detached.map(({ thread, reason }) => (
            <ThreadCard key={thread.id} thread={thread} note={<DetachedNote thread={thread} reason={reason} />} />
          ))}
        </section>
      )}
    </>
  );
}

/** A new general comment, in the Comments panel: a prompt to start one, then the form. */
export function GeneralComposer({ worktree, draftKey }: { worktree: Worktree; draftKey: string }) {
  const draft = useStore((s) => s.generalDrafts[draftKey]);
  const setGeneralDraft = useStore((s) => s.setGeneralDraft);
  const images = useDraftImages(draftKey);
  const add = useAddGeneralThread(worktree);

  if (draft === undefined) {
    return (
      <button
        type="button"
        onClick={() => setGeneralDraft(draftKey, "")}
        className="flex h-8 w-full items-center gap-2 rounded-lg border border-border-subtle bg-bg px-3 text-left text-[12px] text-fg-faint hover:border-border hover:text-fg-subtle"
      >
        <MessageSquarePlus className="size-3.5 shrink-0" />
        Add comment
      </button>
    );
  }

  const canSubmit = !!draft.trim() || images.length > 0;
  const discard = () => setGeneralDraft(draftKey, null);
  const submit = () => canSubmit && add.mutate({ body: draft, images }, { onSuccess: discard });
  return (
    <div className="rounded-lg border border-border bg-bg font-sans focus-within:border-border-strong">
      <GeneralCommentField
        draftKey={draftKey}
        placeholder="Comment on the whole branch, or paste a screenshot"
        onSubmit={submit}
        onCancel={() => !canSubmit && discard()}
      />
      <FieldActions
        hint="⌘↩"
        submitLabel="Comment"
        canSubmit={canSubmit}
        pending={add.isPending}
        error={add.error}
        onSubmit={submit}
        onCancel={discard}
      />
    </div>
  );
}

/** Heading for a thread that can't sit on its lines: they changed, or aren't in this diff. */
export function DetachedNote({ thread, reason }: { thread: Thread; reason: string }) {
  return (
    <div className="border-b border-border-subtle">
      <div className="flex items-center gap-2 px-3 py-1.5 text-[12px] text-fg-subtle">
        <span className="rounded border border-mod/30 bg-mod/10 px-1.5 py-px text-[10px] font-semibold tracking-wide text-mod uppercase">
          {reason}
        </span>
        <span className="truncate">
          <span className="font-mono">{thread.path}</span>, {describeRange(thread.range)}
        </span>
      </div>
      <Excerpt rows={thread.excerpt} />
    </div>
  );
}

/** The code a thread was written on, as it was then. */
function Excerpt({ rows }: { rows: ExcerptRow[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="selectable overflow-x-auto border-t border-border-subtle bg-bg font-mono text-[12px] leading-5">
      {rows.map((row, i) => (
        <div
          key={i}
          className={cn(
            "flex min-w-max",
            row.kind === "add" && "bg-add-bg",
            row.kind === "del" && "bg-del-bg",
            row.commented && "shadow-[inset_2px_0_0_var(--accent)]",
          )}
        >
          <span className="w-10 shrink-0 pr-2 text-right text-fg-faint select-none">{row.kind === "del" ? row.old : row.new}</span>
          <span className={cn("w-4 shrink-0 select-none", row.kind === "add" ? "text-add" : "text-del")}>
            {row.kind === "add" ? "+" : row.kind === "del" ? "−" : ""}
          </span>
          <span className="pr-3 whitespace-pre text-fg-muted">{row.text}</span>
        </div>
      ))}
    </div>
  );
}
