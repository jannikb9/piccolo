import * as Popover from "@radix-ui/react-popover";
import { CircleAlert, SmilePlus } from "lucide-react";
import { REACTION_ORDER, useReact } from "../lib/queries";
import { cn } from "../lib/utils";
import type { Comment, ReactionContent } from "../types";
import { useConversation } from "./Reply";
import { Tooltip } from "./ui";

const REACTIONS: Record<ReactionContent, { emoji: string; label: string }> = {
  THUMBS_UP: { emoji: "👍", label: "Thumbs up" },
  THUMBS_DOWN: { emoji: "👎", label: "Thumbs down" },
  LAUGH: { emoji: "😄", label: "Laugh" },
  HOORAY: { emoji: "🎉", label: "Hooray" },
  CONFUSED: { emoji: "😕", label: "Confused" },
  HEART: { emoji: "❤️", label: "Heart" },
  ROCKET: { emoji: "🚀", label: "Rocket" },
  EYES: { emoji: "👀", label: "Eyes" },
};

/** Reacting to `comment`: `picker` goes in its header, `list` under its body. Neither without one. */
export function useReactions(comment: Comment | null) {
  const { pull } = useConversation();
  const react = useReact(pull);
  if (!comment) return { picker: null, list: null };
  const mine = (content: ReactionContent) => !!comment.reactions.find((r) => r.content === content)?.viewerHasReacted;
  const toggle = (content: ReactionContent) => react.mutate({ subject: comment.id, content, add: !mine(content) });
  return {
    picker: <Picker mine={mine} onPick={toggle} />,
    list:
      comment.reactions.length > 0 || react.error ? (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {comment.reactions.map((r) => (
            <Tooltip key={r.content} label={`${REACTIONS[r.content].label} · ${r.viewerHasReacted ? "click to take yours back" : "click to react too"}`}>
              <button
                type="button"
                onClick={() => toggle(r.content)}
                className={cn(
                  "tabular inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[12px]",
                  r.viewerHasReacted ? "border-accent/50 bg-accent-soft text-accent" : "border-border-subtle text-fg-subtle hover:bg-bg-hover hover:text-fg",
                )}
              >
                <span className="text-[13px] leading-none">{REACTIONS[r.content].emoji}</span>
                {r.count}
              </button>
            </Tooltip>
          ))}
          {react.error && (
            <span className="flex items-center gap-1 text-[12px] text-del">
              <CircleAlert size={12} className="shrink-0" />
              {react.error.message ?? String(react.error)}
            </span>
          )}
        </div>
      ) : null,
  };
}

/** GitHub's eight reactions: it has no others, and shows none that Piccolo could add. */
function Picker({ mine, onPick }: { mine: (content: ReactionContent) => boolean; onPick: (content: ReactionContent) => void }) {
  return (
    <Popover.Root>
      <Tooltip label="React">
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="React"
            className="inline-flex size-6 items-center justify-center rounded text-fg-faint opacity-0 group-hover:opacity-100 hover:bg-bg-hover hover:text-fg data-[state=open]:bg-bg-active data-[state=open]:opacity-100"
          >
            <SmilePlus size={13} />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="z-50 flex gap-0.5 rounded-lg border border-border bg-bg-raised p-1 shadow-xl shadow-black/30">
          {REACTION_ORDER.map((content) => (
            <Popover.Close asChild key={content}>
              <button
                type="button"
                aria-label={REACTIONS[content].label}
                title={REACTIONS[content].label}
                onClick={() => onPick(content)}
                className={cn("inline-flex size-8 items-center justify-center rounded-md text-[16px] hover:bg-bg-hover", mine(content) && "bg-accent-soft")}
              >
                {REACTIONS[content].emoji}
              </button>
            </Popover.Close>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
