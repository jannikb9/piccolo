import { CircleAlert, LoaderCircle, Quote } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
import { useUnsentText } from "../../lib/unsent";
import { cleanBody } from "../lib/bots";
import { useComment } from "../lib/queries";
import type { Comment, PullDetail, Thread } from "../types";
import { Tooltip } from "./ui";

type Conversation = {
  pull: PullDetail;
  /** What the comment box at the end of People holds. */
  draft: string;
  setDraft: (draft: string) => void;
  box: RefObject<HTMLTextAreaElement | null>;
};

const ConversationContext = createContext<Conversation | null>(null);

/** The pull request whose comments are shown, and the comment being written on it. */
export function ConversationProvider({ pull, children }: { pull: PullDetail; children: ReactNode }) {
  const [draft, setDraft] = useState("");
  useUnsentText(!!draft.trim());
  const box = useRef<HTMLTextAreaElement>(null);
  return <ConversationContext.Provider value={{ pull, draft, setDraft, box }}>{children}</ConversationContext.Provider>;
}

export function useConversation(): Conversation {
  const conversation = useContext(ConversationContext);
  if (!conversation) throw new Error("useConversation needs a ConversationProvider");
  return conversation;
}

/** `comment` as a Markdown quote to answer, as GitHub's "Quote reply" makes it. */
export function quote(comment: Comment): string {
  const body = comment.author?.isBot ? cleanBody(comment.body) : comment.body.trim();
  if (!body) return comment.author ? `@${comment.author.login} ` : "";
  return `${body
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n")}\n\n`;
}

/**
 * Answers a comment in the conversation: GitHub has no replies there, so it quotes the comment in
 * the comment box, after what's written already.
 */
export function QuoteReplyButton({ comment }: { comment: Comment }) {
  const { draft, setDraft, box } = useConversation();
  const reply = () => {
    const next = `${draft.trim() ? `${draft.trimEnd()}\n\n` : ""}${quote(comment)}`;
    setDraft(next);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };
  return (
    <Tooltip label="Quote reply">
      <button
        type="button"
        aria-label="Quote reply"
        onClick={reply}
        className="inline-flex size-6 items-center justify-center rounded text-fg-faint opacity-0 group-hover:opacity-100 hover:bg-bg-hover hover:text-fg"
      >
        <Quote size={12} />
      </button>
    </Tooltip>
  );
}

/** The box at the end of People that comments on the pull request. */
export function CommentBox() {
  const { draft, setDraft, box } = useConversation();
  return <Composer value={draft} onChange={setDraft} inputRef={box} placeholder="Comment on the pull request" action="Comment" />;
}

/** "Reply…" under a code thread, which opens a box that answers in the thread. */
export function ThreadReply({ thread }: { thread: Thread }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  useUnsentText(!!text.trim());
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-md border border-border-subtle bg-bg px-3 py-1.5 text-left text-[12.5px] text-fg-faint hover:border-border hover:text-fg-subtle"
      >
        Reply…
      </button>
    );
  return (
    <Composer
      value={text}
      onChange={setText}
      thread={thread.id}
      placeholder="Reply in the thread"
      action="Reply"
      autoFocus
      onCancel={() => {
        setText("");
        setOpen(false);
      }}
      onSent={() => setOpen(false)}
    />
  );
}

/** A Markdown box that posts to GitHub on ⌘↩ and keeps what's written until GitHub has it. */
function Composer({
  value,
  onChange,
  thread,
  placeholder,
  action,
  inputRef,
  autoFocus,
  onCancel,
  onSent,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Replies in this code thread; comments on the pull request without one. */
  thread?: string;
  placeholder: string;
  action: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  /** Shows Cancel, which Esc presses too while the box is empty. */
  onCancel?: () => void;
  onSent?: () => void;
}) {
  const { pull } = useConversation();
  const send = useComment(pull);
  const empty = !value.trim();
  const submit = () => {
    if (empty || send.isPending) return;
    send.mutate(
      { body: value.trim(), thread },
      {
        onSuccess: () => {
          onChange("");
          onSent?.();
        },
      },
    );
  };
  return (
    <div className="rounded-lg border border-border-subtle bg-bg-raised focus-within:border-border-strong">
      <textarea
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape" && onCancel && empty) {
            e.preventDefault();
            onCancel();
          }
        }}
        readOnly={send.isPending}
        autoFocus={autoFocus}
        rows={3}
        placeholder={placeholder}
        className="block min-h-16 w-full resize-y rounded-t-lg bg-transparent px-3 py-2 text-[13px] text-fg outline-none placeholder:text-fg-faint"
      />
      <div className="flex items-center gap-2 border-t border-border-subtle px-2 py-1.5">
        {send.error ? (
          <span className="flex min-w-0 items-center gap-1 text-[12px] text-del">
            <CircleAlert size={12} className="shrink-0" />
            <span className="truncate">{send.error.message ?? String(send.error)}</span>
          </span>
        ) : (
          <span className="text-[11.5px] text-fg-faint">Markdown · ⌘↩ to {action.toLowerCase()}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {onCancel && (
            <button type="button" onClick={onCancel} className="h-7 rounded-md px-2.5 text-[12.5px] text-fg-subtle hover:bg-bg-hover hover:text-fg">
              Cancel
            </button>
          )}
          <button
            type="button"
            disabled={empty || send.isPending}
            onClick={submit}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-[12.5px] font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-50"
          >
            {send.isPending && <LoaderCircle size={13} className="animate-spin" />}
            {action}
          </button>
        </span>
      </div>
    </div>
  );
}
