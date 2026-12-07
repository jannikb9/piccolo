import * as Popover from "@radix-ui/react-popover";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  AlertTriangle,
  Columns2,
  GitCompareArrows,
  Rows2,
  SlidersHorizontal,
} from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { useBranchState, useChangedFiles, useDiffScope } from "../lib/queries";
import { cn, scopeKey, totals } from "../lib/utils";
import { useDiffOptions, useStore } from "../store";
import type { ChangedFile, DiffLayout, DiffPatch, DiffScope, GeneralThread, Repo, Thread, Worktree } from "../types";
import { CommitPicker } from "./CommitPicker";
import { BranchComments } from "./Comments";
import { DiffView, type DiffViewHandle } from "./DiffView";
import { PushButton } from "./PushButton";
import { AddressButton, AgentsButton, ReviewButton } from "./SessionList";
import { CheckBox, DiffCount, Skeleton, Tooltip } from "./ui";

export function ReviewPane({
  repo,
  worktree,
  scope,
  files,
  filesQuery,
  patchQuery,
  threads,
  generalThreads,
  viewRef,
}: {
  repo: Repo;
  worktree: Worktree;
  scope: DiffScope;
  /** `filesQuery.data` in display order. */
  files: ChangedFile[];
  filesQuery: UseQueryResult<ChangedFile[]>;
  patchQuery: UseQueryResult<DiffPatch>;
  /** Threads on lines. */
  threads: Thread[];
  /** Threads on the branch as a whole. */
  generalThreads: GeneralThread[];
  viewRef: Ref<DiffViewHandle>;
}) {
  const query = filesQuery.isError ? filesQuery : patchQuery;
  const { base } = useBranchState(repo, worktree);
  const hasComments = threads.length > 0 || generalThreads.length > 0;
  const mainRef = useRef<HTMLElement>(null);
  const setNarrowDiff = useStore((s) => s.setNarrowDiff);
  // Measured before the first paint, so a narrow pane never shows a split diff first.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const check = () => setNarrowDiff(main.clientWidth < SPLIT_MIN_WIDTH);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(main);
    return () => observer.disconnect();
  }, [setNarrowDiff]);

  return (
    <main ref={mainRef} className="@container flex h-full min-w-0 flex-col bg-bg">
      <div className="min-h-0 flex-1">
        {filesQuery.isPending || patchQuery.isPending ? (
          <DiffSkeleton />
        ) : query.isError ? (
          <CenteredMessage
            icon={<AlertTriangle className="size-5 text-del" />}
            title="Couldn't load changes"
            action={
              <button
                type="button"
                onClick={() => query.refetch()}
                className="mt-4 h-7 rounded-md border border-border px-3 text-[12px] font-medium text-fg-muted hover:border-border-strong hover:text-fg"
              >
                Try again
              </button>
            }
          >
            <span className="selectable font-mono break-words">{String(query.error)}</span>
          </CenteredMessage>
        ) : files.length === 0 ? (
          // Nothing to show a diff of, but comments (on files since deleted, say) must stay readable.
          <div className="h-full overflow-auto">
            <CenteredMessage
              icon={<GitCompareArrows className="size-5" />}
              title="No changes"
              fill={!hasComments}
            >
              {typeof scope === "object" ? (
                "since" in scope ? "No new commits since you requested changes." : "This commit doesn't change any files."
              ) : base && !(scope === "uncommitted") ? (
                <>
                  <span className="font-mono">{worktree.branch ?? worktree.head}</span> has no differences from{" "}
                  <span className="font-mono">{base}</span>
                  {scope === "committed" && worktree.dirty && " in its commits"}.
                </>
              ) : (
                "There are no uncommitted changes in this worktree."
              )}
            </CenteredMessage>
            {hasComments && (
              <div className="px-4 pb-10">
                <BranchComments
                  worktree={worktree}
                  generalThreads={generalThreads}
                  detached={threads.map((thread) => ({ thread, reason: "Not in diff" }))}
                />
              </div>
            )}
          </div>
        ) : (
          // Remounted per worktree and scope so each starts at the top.
          <DiffView
            key={`${worktree.id}:${scopeKey(scope)}`}
            worktree={worktree}
            base={base}
            files={files}
            diff={patchQuery.data!}
            threads={threads}
            generalThreads={generalThreads}
            viewRef={viewRef}
          />
        )}
      </div>
    </main>
  );
}

/** Narrower than this, the diff pane shows unified diffs: split halves would wrap nearly every line. */
const SPLIT_MIN_WIDTH = 768;

/** A worktree's agents: asking for a review, to address the comments, and the sessions on it. */
export function AgentActions({ worktree }: { worktree: Worktree }) {
  return (
    <>
      <ReviewButton worktree={worktree} />
      <AddressButton worktree={worktree} />
      <AgentsButton worktree={worktree} />
    </>
  );
}

/**
 * What the diff of a worktree shows, as its toolbar has it: its size (where there's room), its
 * layout and what it hides, which changes, and pushing them.
 */
export function DiffControls({ repo, worktree }: { repo: Repo; worktree: Worktree }) {
  const { base } = useBranchState(repo, worktree);
  const scope = useDiffScope(worktree, base);
  const files = useChangedFiles(worktree, base, scope, useDiffOptions()).data ?? [];
  const { additions, deletions } = totals(files);
  return (
    <>
      <span className="pointer-events-none hidden shrink-0 items-center gap-2 text-[12px] text-fg-subtle @3xl:flex">
        <span className="tabular">
          {files.length} {files.length === 1 ? "file" : "files"}
        </span>
        <DiffCount additions={additions} deletions={deletions} />
      </span>
      <DiffOptions />
      <CommitPicker worktree={worktree} base={base} scope={scope} />
      <PushButton repo={repo} worktree={worktree} />
    </>
  );
}

const layouts = [
  { value: "unified", label: "Unified", icon: Rows2 },
  { value: "split", label: "Split", icon: Columns2 },
] as const;

const diffOptionHeading = "px-1 pb-1.5 text-[11px] font-medium text-fg-faint";

/**
 * How the diff is laid out and what it leaves out, like GitHub's diff settings: a switch between
 * the two layouts, and a checkbox for each kind of change to hide. The button stays highlighted
 * while anything is hidden, so a filtered diff isn't mistaken for the whole change.
 */
function DiffOptions() {
  const hideWhitespace = useStore((s) => s.hideWhitespace);
  const toggleHideWhitespace = useStore((s) => s.toggleHideWhitespace);
  const hideImports = useStore((s) => s.hideImports);
  const toggleHideImports = useStore((s) => s.toggleHideImports);
  const hiding = [hideWhitespace && "whitespace", hideImports && "import"].filter(Boolean).join(" and ");
  const options = [
    { label: "Whitespace changes", checked: hideWhitespace, toggle: toggleHideWhitespace },
    { label: "Import changes", checked: hideImports, toggle: toggleHideImports },
  ];

  return (
    <Popover.Root>
      <Tooltip label={hiding ? `Hiding ${hiding} changes` : "Diff options"}>
        <Popover.Trigger
          aria-label="Diff options"
          className={cn(
            "grid size-7 place-items-center rounded-md outline-none transition-colors",
            hiding
              ? "bg-accent-soft text-accent"
              : "text-fg-subtle hover:bg-bg-hover hover:text-fg data-[state=open]:bg-bg-hover data-[state=open]:text-fg",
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
          className="z-50 flex w-52 flex-col gap-3 rounded-md border border-border bg-bg-raised p-2 text-[12.5px] text-fg-muted shadow-lg shadow-black/20 outline-none"
        >
          <section>
            <h3 className={diffOptionHeading}>Layout</h3>
            <LayoutSwitch />
          </section>
          <section>
            <h3 className={diffOptionHeading}>Hide</h3>
            {options.map(({ label, checked, toggle }) => (
              <button
                key={label}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={toggle}
                className="flex h-7 w-full items-center gap-2 rounded px-1 text-left transition-colors hover:bg-bg-hover hover:text-fg"
              >
                <CheckBox checked={checked} />
                {label}
              </button>
            ))}
          </section>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Unified or split diffs. A narrow pane is always unified, so there the switch shows that, disabled,
 * and its tooltip says why.
 */
function LayoutSwitch() {
  const layout = useStore((s) => s.layout);
  const narrow = useStore((s) => s.narrowDiff);
  const setLayout = useStore((s) => s.setLayout);
  const shown = narrow ? "unified" : layout;
  const group = (
    <div
      role="radiogroup"
      aria-label="Layout"
      aria-disabled={narrow || undefined}
      className="grid grid-cols-2 gap-0.5 rounded-md bg-bg p-0.5 ring-1 ring-border aria-disabled:opacity-50"
    >
      {layouts.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={shown === value}
          aria-disabled={narrow || undefined}
          onClick={() => !narrow && setLayout(value as DiffLayout)}
          className="flex h-6 items-center justify-center gap-1.5 rounded text-[12px] font-medium transition-colors not-aria-disabled:hover:text-fg aria-checked:bg-bg-active aria-checked:text-fg aria-checked:shadow-sm aria-checked:shadow-black/20"
        >
          <Icon className="size-3.5" />
          {label}
        </button>
      ))}
    </div>
  );
  return narrow ? <Tooltip label="Split diffs are only available in a wider window">{group}</Tooltip> : group;
}

function CenteredMessage({
  icon,
  title,
  children,
  action,
  fill = true,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** Fill the pane (and centre in it) instead of taking only the room it needs. */
  fill?: boolean;
}) {
  return (
    <div className={cn("grid place-items-center p-8", fill && "h-full")}>
      <div className="flex max-w-sm flex-col items-center text-center">
        <div className="mb-4 grid size-10 place-items-center rounded-xl border border-border bg-bg-raised text-fg-subtle">
          {icon}
        </div>
        <p className="text-[13px] font-medium">{title}</p>
        {children && <p className="mt-1 text-[12px] text-fg-subtle">{children}</p>}
        {action}
      </div>
    </div>
  );
}

function DiffSkeleton() {
  return (
    <div className="flex flex-col gap-3 px-4 pt-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-lg border border-border">
          <div className="flex h-10 items-center gap-3 border-b border-border bg-bg-raised px-3">
            <Skeleton className="h-3 w-56" />
            <Skeleton className="ml-auto h-3 w-24" />
          </div>
          <div className="space-y-2.5 p-4">
            {[70, 45, 60, 30].map((w, j) => (
              <Skeleton key={j} className="h-2.5" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
