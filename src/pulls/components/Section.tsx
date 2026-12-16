import { ChevronRight, EyeOff } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/utils";
import { useStore } from "../store";
import { Tooltip } from "./ui";

/**
 * One of the sidebar's sections: a band under a line, with its name, and its
 * count at the far end, where pointing at the header puts the button that hides the section. A
 * hidden one isn't shown at all until the Sections menu shows it again. One with nothing in it
 * stays folded, as there's nothing to open it for.
 */
export function Section({
  id,
  title,
  count,
  unread,
  collapsed,
  onToggle,
  aside,
  children,
}: {
  /** What the store's `hiddenSections` knows it by. */
  id: string;
  title: string;
  count: number;
  unread: boolean;
  collapsed: boolean;
  onToggle: () => void;
  /** After the title, such as a switch for what's listed. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const hidden = useStore((s) => !!s.hiddenSections[id]);
  const toggleSection = useStore((s) => s.toggleSection);
  if (hidden) return null;
  const empty = count === 0;
  const folded = collapsed || empty;
  return (
    <section className="border-t border-border" data-collapsed={folded || undefined}>
      <div data-motion={`section:${title}`} className="group/section flex h-[34px] items-center gap-2 px-1">
        <button
          type="button"
          onClick={onToggle}
          disabled={empty}
          aria-expanded={!folded}
          className="flex h-full min-w-0 items-center gap-1.5 text-left text-[11px] font-semibold tracking-[0.06em] text-fg-muted uppercase enabled:hover:text-fg disabled:text-fg-subtle"
        >
          <ChevronRight size={12} className={cn("-ml-0.5 shrink-0 text-fg-subtle transition-transform", !folded && "rotate-90", empty && "opacity-40")} />
          <span className="truncate">{title}</span>
          {unread && collapsed && <span className="size-1.5 shrink-0 rounded-full bg-news" />}
        </button>
        {aside}
        {/* The rest of the header folds too. */}
        <span aria-hidden onClick={empty ? undefined : onToggle} className="h-full min-w-0 flex-1" />
        <span data-motion-count className="tabular min-w-6 shrink-0 text-right text-[11.5px] text-fg-subtle group-hover/section:hidden">
          {count}
        </span>
        <Tooltip label="Hide section">
          <button
            type="button"
            aria-label={`Hide ${title}`}
            onClick={() => toggleSection(id)}
            className="hidden size-6 shrink-0 items-center justify-center rounded text-fg-subtle group-hover/section:flex hover:bg-bg-active hover:text-fg"
          >
            <EyeOff size={13} />
          </button>
        </Tooltip>
      </div>
      {!folded && (
        <div data-motion-body className="pb-2">
          {children}
        </div>
      )}
    </section>
  );
}
