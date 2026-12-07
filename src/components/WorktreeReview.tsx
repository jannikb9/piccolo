import { useMemo, useRef } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { hashString } from "../lib/diff";
import { useBranchState, useChangedFiles, useDiffPatch, useDiffScope, useThreads } from "../lib/queries";
import { groupIntoSections } from "../lib/sections";
import { useDiffOptions, useStore } from "../store";
import type { GeneralThread, Repo, Thread, Worktree } from "../types";
import type { DiffViewHandle } from "./DiffView";
import { ErrorBoundary } from "./ErrorBoundary";
import { FilePanel } from "./FilePanel";
import { ReviewPane, Welcome } from "./ReviewPane";

type ReviewProps = Parameters<typeof ReviewPanels>[0];

/**
 * A worktree's review in a group of its own, on the Worktrees tab and in a pull request's Files
 * changed: the file list keeps its width in both.
 */
export function ReviewGroup(props: ReviewProps) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "review-layout", storage: localStorage });
  return (
    <Group orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="h-full">
      <ReviewPanels {...props} />
    </Group>
  );
}

/**
 * A worktree's review: the changed files (or its comments) beside the diff, as two panels of the
 * `Group` it's in. Without a worktree, the diff panel welcomes instead (`loading` while
 * repositories are read).
 */
export function ReviewPanels({
  repo,
  worktree,
  loading = false,
  sidebarCollapsed,
  onToggleSidebar,
  toolbar = true,
}: {
  repo: Repo | undefined;
  worktree: Worktree | undefined;
  loading?: boolean;
  /** With the sidebar hidden, the file list's header holds the button to show it again. */
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /** Whether the diff has its toolbar; a pull request has the toolbar's parts in its rows instead. */
  toolbar?: boolean;
}) {
  const diffOptions = useDiffOptions();
  const pinActivePath = useStore((s) => s.pinActivePath);
  const viewRef = useRef<DiffViewHandle>(null);
  // The default branch, or the base of a pull request into another branch.
  const { base } = useBranchState(repo, worktree);

  const scope = useDiffScope(worktree, base);
  const filesQuery = useChangedFiles(worktree, base, scope, diffOptions);
  const patchQuery = useDiffPatch(worktree, base, scope, diffOptions);
  // Threads are re-positioned whenever the diff changes.
  const revision = useMemo(() => (patchQuery.data ? hashString(patchQuery.data.patch) : 0), [patchQuery.data]);
  const threadsQuery = useThreads(worktree, base, scope, revision);
  // Threads on lines go into the diff; general ones (on the whole branch) above it.
  const { threads, generalThreads } = useMemo(() => {
    const all = threadsQuery.data ?? [];
    return {
      threads: all.filter((t): t is Thread => t.path !== null),
      generalThreads: all.filter((t): t is GeneralThread => t.path === null),
    };
  }, [threadsQuery.data]);
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of threads) if (!t.resolved) counts.set(t.path, (counts.get(t.path) ?? 0) + 1);
    return counts;
  }, [threads]);
  // Files grouped into Implementation / Tests / Changesets; the diff follows the same order.
  const { sections, files } = useMemo(() => {
    const sections = groupIntoSections(filesQuery.data ?? []);
    return { sections, files: sections.flatMap((s) => s.files) };
  }, [filesQuery.data]);
  const viewed = useStore((s) => (worktree ? s.viewed[worktree.id] : undefined));
  const viewedCount = files.filter((f) => viewed?.[f.path]).length;

  const jumpTo = (path: string) => {
    pinActivePath(path);
    viewRef.current?.scrollTo({ type: "item", id: path, align: "start", behavior: "instant" });
  };

  return (
    <>
      <Panel id="files" defaultSize={272} minSize={220} maxSize={520} groupResizeBehavior="preserve-pixel-size">
        <ErrorBoundary what="the file list" resetKey={worktree?.id}>
          <FilePanel
            worktree={worktree}
            worktreeId={worktree?.id ?? ""}
            sections={sections}
            fileCount={files.length}
            viewedCount={viewedCount}
            commentCounts={commentCounts}
            threads={threads}
            generalThreads={generalThreads}
            loading={!!worktree && filesQuery.isPending}
            onSelect={jumpTo}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={onToggleSidebar}
          />
        </ErrorBoundary>
      </Panel>
      <ResizeHandle />
      <Panel id="diff" minSize={400}>
        <ErrorBoundary what="the diff" resetKey={worktree?.id}>
          {repo && worktree ? (
            <ReviewPane
              repo={repo}
              worktree={worktree}
              scope={scope}
              files={files}
              filesQuery={filesQuery}
              patchQuery={patchQuery}
              threads={threads}
              generalThreads={generalThreads}
              viewRef={viewRef}
              toolbar={toolbar}
            />
          ) : (
            <Welcome loading={loading} />
          )}
        </ErrorBoundary>
      </Panel>
    </>
  );
}

export function ResizeHandle() {
  return (
    // The wider `after` strip is the grab area; only the cursor signals it.
    <Separator className="relative w-px bg-border-subtle outline-none after:absolute after:inset-y-0 after:-right-1 after:-left-1" />
  );
}
