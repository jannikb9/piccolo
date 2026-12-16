import {
  AtSign,
  CircleCheck,
  CircleDot,
  CircleX,
  EyeOff,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Layers,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Undo2,
  UserCheck,
  UserRound,
  X,
} from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocalItems } from "../../components/LocalPulls";
import { CheckBox } from "../../components/ui";
import { motionRow, useListMotion } from "../../lib/listMotion";
import { queryClient, removePull, usePullLists } from "../lib/queries";
import { cn, repoName, timeAgo } from "../lib/utils";
import { isUnread, pullKey, useStore } from "../store";
import { arrangePulls, mergedSince, SECTIONS, stackKey, type MergedRange } from "../lib/lists";
import type { PullLists, PullSummary, Reason } from "../types";
import { AddPull } from "./AddPull";
import { Section } from "./Section";
import { Avatar, Skeleton, Tooltip } from "./ui";

/** The pull request list's buttons, for the sidebar's header: add one by hand, and read them again. */
export function PullsHeaderButtons() {
  const lists = usePullLists();
  return (
    <>
      <AddPull />
      <Tooltip label={lists.dataUpdatedAt ? `Updated ${timeAgo(new Date(lists.dataUpdatedAt).toISOString())} ago · ⌥⌘R` : "Refresh"}>
        <button
          type="button"
          aria-label="Refresh"
          onClick={() => queryClient.invalidateQueries()}
          className="inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg"
        >
          <RefreshCw size={14} className={cn(lists.isFetching && "animate-spin")} />
        </button>
      </Tooltip>
    </>
  );
}

/**
 * The pull requests that matter to you, by section, with a filter above them. `local` comes
 * first: the local pull requests, which show also when GitHub can't be read.
 */
export function PullList({ local }: { local?: ReactNode }) {
  const lists = usePullLists();
  const filter = useStore((s) => s.filter);
  const onFilter = useStore((s) => s.setFilter);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const seen = useStore((s) => s.seen);
  const dismissedIds = useStore((s) => s.dismissed);
  const dismiss = useStore((s) => s.dismiss);
  const restore = useStore((s) => s.restore);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ dismissed: true });
  const mergedRange = useStore((s) => s.mergedRange);
  const setMergedRange = useStore((s) => s.setMergedRange);
  const since = mergedSince(mergedRange);
  const hiddenSections = useStore((s) => s.hiddenSections);
  const hiddenCount = Object.keys(hiddenSections).length;
  const [menuOpen, setMenuOpen] = useState(false);
  const localCount = useLocalItems(filter).items.length;
  const arranged = useMemo(() => (lists.data ? arrangePulls(lists.data, filter, dismissedIds, since) : null), [lists.data, filter, dismissedIds, since]);
  const loaded = !!lists.data;
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list);

  // The selected pull request stays in view, also when the app opens on one further down.
  useEffect(() => {
    if (selected) document.querySelector(`[data-pull="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected, loaded]);

  return (
    <>
      <div className="flex items-center gap-1.5 px-3 pb-2.5">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-border-subtle bg-bg px-2 text-fg-subtle focus-within:border-accent">
          <Search size={13} />
          <input
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && onFilter("")}
            placeholder="Filter"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-fg-faint"
          />
        </label>
        <SectionsMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          items={[
            { key: "local", title: "Local", count: localCount, unread: false, listed: true },
            ...SECTIONS.map(({ key, title }) => {
              const pulls = arranged?.sections.find((s) => s.key === key)?.pulls;
              return { key, title, count: pulls?.length, unread: key !== "merged" && !!pulls?.some((p) => isUnread(seen, p)), listed: key !== "added" || !!pulls?.length };
            }),
            { key: "dismissed", title: "Dismissed", count: arranged?.dismissed.length, unread: false, listed: !!arranged?.dismissed.length },
          ]}
        />
      </div>
      {/* Rows slide to where they're listed now; another filter or range shows at once. */}
      <div ref={list} data-motion-view={`${filter}\n${mergedRange}\n${Object.keys(hiddenSections).sort()}`} className="relative min-h-0 flex-1 overflow-y-auto pb-4">
        {local}
        {/* Once read, the lists stay shown when reading them again fails, with why above them. */}
        {lists.isError && <p className={cn("selectable border-t border-border px-4 pt-2 text-[12.5px]", arranged ? "pb-1 text-warn" : "text-del")}>{String(lists.error.message ?? lists.error)}</p>}
        {lists.isPending ? (
          <ListSkeleton />
        ) : (
          arranged && (
            <>
              {arranged.sections.map(({ key, title, empty, pulls }) => (
                // Added shows once something is: the + adds to it.
                (key !== "added" || pulls.length > 0) && <Section
                  key={key}
                  id={key}
                  title={title}
                  count={pulls.length}
                  // Merging changes a pull request, which isn't news to read.
                  unread={key !== "merged" && pulls.some((p) => isUnread(seen, p))}
                  collapsed={!!collapsed[key]}
                  onToggle={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
                  aside={key === "merged" && !collapsed[key] && <RangeToggle value={mergedRange} onChange={setMergedRange} />}
                >
                  {pulls.length === 0 ? (
                    <p data-motion={`empty:${key}`} className="px-2 pb-1 text-[12px] text-fg-faint">
                      {filter ? "No matches" : key === "merged" ? (mergedRange === "today" ? "None merged today" : "None merged this week") : empty}
                    </p>
                  ) : key === "merged" ? (
                    pulls.map((p) => (
                      <PullRow key={p.id} pull={p} joined={NOT_JOINED} mine selected={selected === pullKey(p)} unread={false} onSelect={() => select(pullKey(p))} />
                    ))
                  ) : (
                    pulls.map((p, i) => (
                      <PullRow
                        key={p.id}
                        pull={p}
                        joined={{ above: sameStack(p, pulls[i - 1]), below: sameStack(p, pulls[i + 1]) }}
                        mine={p.reasons.includes("author")}
                        selected={selected === pullKey(p)}
                        unread={isUnread(seen, p)}
                        onSelect={() => select(pullKey(p))}
                        action={
                          key === "added"
                            ? { label: "Remove it from the list", icon: <X size={12} />, run: () => removePull(pullKey(p)) }
                            : { label: "Dismiss: hide it from the list", icon: <EyeOff size={12} />, run: () => dismiss(p.id) }
                        }
                        faded={key === "added" && p.state !== "open"}
                      />
                    ))
                  )}
                </Section>
              ))}
              {arranged.dismissed.length > 0 && (
                <Section
                  id="dismissed"
                  title="Dismissed"
                  count={arranged.dismissed.length}
                  unread={false}
                  collapsed={!!collapsed.dismissed}
                  onToggle={() => setCollapsed((c) => ({ ...c, dismissed: !c.dismissed }))}
                >
                  {arranged.dismissed.map((p) => (
                    <PullRow
                      key={p.id}
                      pull={p}
                      joined={NOT_JOINED}
                      mine={p.reasons.includes("author")}
                      selected={selected === pullKey(p)}
                      unread={false}
                      onSelect={() => select(pullKey(p))}
                      action={{ label: "Restore: list it again", icon: <Undo2 size={12} />, run: () => restore(p.id) }}
                      faded
                    />
                  ))}
                </Section>
              )}
            </>
          )
        )}
        {hiddenCount > 0 && (
          <div className="border-t border-border px-2 pt-2">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[12px] text-fg-subtle hover:bg-bg-hover hover:text-fg"
            >
              <EyeOff size={13} />
              {hiddenCount === 1 ? "1 section hidden" : `${hiddenCount} sections hidden`}
              <span className="ml-auto text-accent">Show…</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}

type SectionItem = { key: string; title: string; count: number | undefined; unread: boolean; listed: boolean };

/**
 * Which of the sidebar's sections are shown: a checkbox for each one there is, and for each hidden
 * one. The button stays highlighted while any is hidden, so the list isn't mistaken for all of it.
 */
function SectionsMenu({ open, onOpenChange, items }: { open: boolean; onOpenChange: (open: boolean) => void; items: SectionItem[] }) {
  const hidden = useStore((s) => s.hiddenSections);
  const toggleSection = useStore((s) => s.toggleSection);
  const showAll = useStore((s) => s.showAllSections);
  const hiddenCount = Object.keys(hidden).length;
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Tooltip label={hiddenCount ? `Hiding ${hiddenCount} ${hiddenCount === 1 ? "section" : "sections"}` : "Sections"}>
        <Popover.Trigger
          aria-label="Sections"
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-md outline-none",
            hiddenCount ? "bg-accent-soft text-accent" : "text-fg-subtle hover:bg-bg-hover hover:text-fg data-[state=open]:bg-bg-hover data-[state=open]:text-fg",
          )}
        >
          <SlidersHorizontal className="size-3.5" />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="z-50 w-56 rounded-md border border-border bg-bg-raised p-2 text-[12.5px] text-fg-muted shadow-lg shadow-black/20 outline-none"
        >
          <h3 className="px-1 pb-1.5 text-[11px] font-medium text-fg-faint">Show sections</h3>
          {items
            .filter((item) => item.listed || hidden[item.key])
            .map(({ key, title, count, unread }) => (
              <button
                key={key}
                type="button"
                role="checkbox"
                aria-checked={!hidden[key]}
                onClick={() => toggleSection(key)}
                className="flex h-7 w-full items-center gap-2 rounded px-1 text-left hover:bg-bg-hover hover:text-fg"
              >
                <CheckBox checked={!hidden[key]} />
                {title}
                {unread && <span className="size-1.5 rounded-full bg-news" />}
                <span className="tabular ml-auto text-[11.5px] text-fg-subtle">{count}</span>
              </button>
            ))}
          {hiddenCount > 0 && (
            <div className="mt-1.5 border-t border-border pt-1.5">
              <button type="button" onClick={showAll} className="flex h-7 w-full items-center rounded px-1 text-left text-accent hover:bg-bg-hover">
                Show all sections
              </button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const RANGES: Record<MergedRange, { label: string; other: MergedRange; hint: string }> = {
  today: { label: "Today", other: "week", hint: "Merged today: click for the last week" },
  week: { label: "Last week", other: "today", hint: "Merged in the last week: click for today only" },
};

/**
 * Which merged pull requests are listed, today's or the last seven days', as part of the header:
 * "Merged · Today", in its type. A click switches to the other.
 */
function RangeToggle({ value, onChange }: { value: MergedRange; onChange: (range: MergedRange) => void }) {
  const range = RANGES[value];
  return (
    <span className="-ml-0.5 flex shrink-0 items-center gap-1.5 text-[11px] font-semibold">
      <span className="text-fg-faint">·</span>
      <Tooltip label={range.hint}>
        <button type="button" onClick={() => onChange(range.other)} className="tracking-[0.06em] text-fg-subtle uppercase hover:text-fg">
          {range.label}
        </button>
      </Tooltip>
    </span>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-4 border-t border-border px-4 pt-3">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

const REASONS: Record<Reason, { label: string; icon: ReactNode } | null> = {
  author: null,
  "review-requested": { label: "Your review is requested", icon: <UserCheck size={12} /> },
  assigned: { label: "Assigned to you", icon: <UserRound size={12} /> },
  commented: { label: "You commented", icon: <MessageSquare size={12} /> },
  reviewed: { label: "You reviewed it", icon: <AtSign size={12} /> },
};

type RowAction = { label: string; icon: ReactNode; run: () => void };

/** Layers of one stack listed next to each other: a line joins their icons. */
type Joined = { above: boolean; below: boolean };

const NOT_JOINED: Joined = { above: false, below: false };

const sameStack = (a: PullSummary, b: PullSummary | undefined) => !!b && !!stackKey(a) && stackKey(a) === stackKey(b);

function PullRow({
  pull,
  joined,
  mine,
  selected,
  unread,
  onSelect,
  action,
  faded,
}: {
  pull: PullSummary;
  joined: Joined;
  mine: boolean;
  selected: boolean;
  unread: boolean;
  onSelect: () => void;
  /** A button that shows on hover, in place of the unread dot. */
  action?: RowAction;
  faded?: boolean;
}) {
  const reason = pull.reasons.map((r) => REASONS[r]).find(Boolean);
  const key = pullKey(pull);
  return (
    <div className="group/row relative" {...motionRow(key)}>
      <button
        type="button"
        data-pull={key}
        onClick={onSelect}
        className={cn(
          "relative mb-px flex w-full flex-col gap-1 rounded-lg py-2 pr-2 pl-7 text-left",
          selected ? "bg-bg-active ring-1 ring-border ring-inset" : "hover:bg-bg-hover",
          faded && "opacity-60",
        )}
      >
        {joined.above && <span className="absolute top-0 left-[14.5px] h-[7px] w-px bg-border" />}
        <span className="absolute top-2.5 left-2">
          <PullStateIcon pull={pull} />
        </span>
        {joined.below && <span className="absolute top-[29px] -bottom-px left-[14.5px] w-px bg-border" />}
        <span className={cn("line-clamp-2 pr-4 text-[13px] leading-[18px]", unread ? "font-semibold text-fg" : "text-fg-muted")}>{pull.title}</span>
        <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
          {!mine && pull.author && <Avatar actor={pull.author} size={14} />}
          <span className="truncate">
            {repoName(pull.repo)} #{pull.number}
          </span>
          {pull.stack && <StackBadge place={pull.stack} />}
          <span>·</span>
          <span className="shrink-0">{timeAgo(pull.mergedAt ?? pull.updatedAt)}</span>
          {reason && (
            <Tooltip label={reason.label}>
              <span className="shrink-0 text-fg-faint">{reason.icon}</span>
            </Tooltip>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {pull.unresolvedThreads > 0 && (
              <Tooltip label={`${pull.unresolvedThreads} unresolved ${pull.unresolvedThreads === 1 ? "thread" : "threads"}`}>
                <span className="tabular flex items-center gap-0.5">
                  <MessageSquare size={11} />
                  {pull.unresolvedThreads}
                </span>
              </Tooltip>
            )}
            <ReviewIcon pull={pull} />
            <ChecksIcon state={pull.checks} />
          </span>
        </span>
        {unread && <span className="absolute top-3 right-2 size-1.5 rounded-full bg-news group-hover/row:hidden" aria-label="Updated since you looked" />}
      </button>
      {action && (
        <Tooltip label={action.label}>
          <button
            type="button"
            aria-label={action.label}
            onClick={action.run}
            className="absolute top-1.5 right-1 hidden size-6 items-center justify-center rounded text-fg-faint group-hover/row:flex hover:bg-bg-active hover:text-fg"
          >
            {action.icon}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** Which layer of a stack it is: "2/3", counted from the base branch up. */
export function StackBadge({ place }: { place: NonNullable<PullSummary["stack"]> }) {
  return (
    <Tooltip label={`Layer ${place.position} of ${place.size} of a stack`}>
      <span className="tabular flex shrink-0 items-center gap-0.5">
        <Layers size={11} />
        {place.position}/{place.size}
      </span>
    </Tooltip>
  );
}

/** Open, draft, merged or closed, in GitHub's colors. */
export function PullStateIcon({ pull, size = 14 }: { pull: Pick<PullSummary, "draft" | "state">; size?: number }) {
  if (pull.state === "merged") return <GitMerge size={size} className="text-merged" />;
  if (pull.state === "closed") return <GitPullRequestClosed size={size} className="text-del" />;
  if (pull.draft) return <GitPullRequestDraft size={size} className="text-fg-faint" />;
  return <GitPullRequest size={size} className="text-add" />;
}

function ReviewIcon({ pull }: { pull: PullSummary }) {
  if (pull.changesRequestedBy.length > 0)
    return (
      <Tooltip label={`Changes requested by ${pull.changesRequestedBy.join(", ")}`}>
        <CircleDot size={12} className="text-del" />
      </Tooltip>
    );
  if (pull.reviewDecision === "approved" || (pull.approvedBy.length > 0 && pull.reviewDecision !== "review_required"))
    return (
      <Tooltip label={`Approved by ${pull.approvedBy.join(", ")}`}>
        <UserCheck size={12} className="text-add" />
      </Tooltip>
    );
  if (pull.pendingReviewers.length > 0)
    return (
      <Tooltip label={`Waiting for ${pull.pendingReviewers.join(", ")}`}>
        <UserRound size={12} className="text-warn" />
      </Tooltip>
    );
  return null;
}

export function ChecksIcon({ state, size = 12 }: { state: PullSummary["checks"]; size?: number }) {
  if (!state) return null;
  if (state === "success")
    return (
      <Tooltip label="Checks passed">
        <CircleCheck size={size} className="text-add" />
      </Tooltip>
    );
  if (state === "failure" || state === "error")
    return (
      <Tooltip label="Checks failed">
        <CircleX size={size} className="text-del" />
      </Tooltip>
    );
  return (
    <Tooltip label="Checks running">
      <LoaderCircle size={size} className="animate-spin text-warn" />
    </Tooltip>
  );
}

/** The pull requests as listed, after the filter, in order and without hidden sections: for moving through them with keys. */
export function useVisiblePulls(lists: PullLists | undefined, filter: string): PullSummary[] {
  const dismissed = useStore((s) => s.dismissed);
  const since = mergedSince(useStore((s) => s.mergedRange));
  const hidden = useStore((s) => s.hiddenSections);
  return useMemo(
    () => (lists ? arrangePulls(lists, filter, dismissed, since).sections.flatMap((s) => (hidden[s.key] ? [] : s.pulls)) : []),
    [lists, filter, dismissed, since, hidden],
  );
}
