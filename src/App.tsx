import { useWorkerPool } from "@pierre/diffs/react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Group, Panel, useDefaultLayout, useGroupRef, type PanelSize } from "react-resizable-panels";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PullLinks } from "./components/PullLinks";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar, SidebarToggle } from "./components/Sidebar";
import { UpdateDialog } from "./components/UpdateDialog";
import { ResizeHandle, ReviewGroup } from "./components/WorktreeReview";
import { WorktrunkDialog } from "./components/WorktrunkDialog";
import { PullsBackground } from "./pulls";
import { shikiThemes } from "./lib/codeThemes";
import { onToggleSidebar } from "./lib/api";
import { useBranchState, useLiveGitData, useRepos } from "./lib/queries";
import { orderedWorktrees, resolveSelection, useStore } from "./store";
import type { Repo, Worktree } from "./types";

/** The pull request view, loaded when one first shows: most of its code is its own. */
const PullsMain = lazy(() => import("./pulls/Main"));
const WorktreePull = lazy(() => import("./pulls/Main").then((m) => ({ default: m.WorktreePull })));

export default function App() {
  useLiveGitData();
  useCodeThemeSync();
  return (
    <TooltipPrimitive.Provider delayDuration={500} skipDelayDuration={200}>
      <Layout />
      <SettingsDialog />
      <UpdateDialog />
      <WorktrunkDialog />
      <PullLinks />
      <PullsBackground />
    </TooltipPrimitive.Provider>
  );
}

/**
 * The sidebar beside what's picked in it, on either tab: a pull request, or a worktree. One layout
 * for both, so the sidebar keeps its width and stays hidden or shown when the tab changes.
 */
function Layout() {
  const tab = useStore((s) => s.sidebarTab);
  const worktrees = useWorktreeSelection(tab === "worktrees");
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "app-layout", storage: localStorage });
  const sidebar = useSidebarCollapse();
  const leading = sidebar.collapsed ? <SidebarToggle collapsed onToggle={sidebar.toggle} /> : undefined;
  const onWorktrees = tab === "worktrees";
  return (
    <Group groupRef={sidebar.groupRef} orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="h-full">
      <Panel
        id="sidebar"
        collapsible
        onResize={sidebar.onResize}
        defaultSize={248}
        minSize={200}
        maxSize={420}
        groupResizeBehavior="preserve-pixel-size"
      >
        <ErrorBoundary what="the sidebar">
          <Sidebar
            selectedId={onWorktrees ? (worktrees.worktree?.id ?? null) : null}
            shortcuts={onWorktrees ? worktrees.shortcuts : noShortcuts}
            onToggle={sidebar.toggle}
          />
        </ErrorBoundary>
      </Panel>
      <ResizeHandle />
      <Panel id="main" minSize={620}>
        {onWorktrees ? (
          <WorktreeMain
            repo={worktrees.repo}
            worktree={worktrees.worktree}
            loading={worktrees.loading}
            sidebarCollapsed={sidebar.collapsed}
            onToggleSidebar={sidebar.toggle}
            leading={leading}
          />
        ) : (
          <PullPane>
            <PullsMain leading={leading} />
          </PullPane>
        )}
      </Panel>
    </Group>
  );
}

const noShortcuts = new Map<string, number>();

/** The worktree picked on the Worktrees tab, and its ⌘1–⌘9 and ⌥↑ / ⌥↓ (while `active`). */
function useWorktreeSelection(active: boolean) {
  const repos = useRepos();
  const selectedId = useStore((s) => s.selectedWorktreeId);
  const collapsedRepos = useStore((s) => s.collapsedRepos);

  const selection = repos.data ? resolveSelection(repos.data, selectedId) : undefined;
  // Keep a fallback selection (nothing chosen yet, or the chosen worktree is gone), so it
  // doesn't jump elsewhere when repositories are reordered.
  const selectWorktree = useStore((s) => s.selectWorktree);
  const resolvedId = selection?.worktree.id;
  useEffect(() => {
    if (resolvedId && resolvedId !== selectedId) selectWorktree(resolvedId);
  }, [resolvedId, selectedId, selectWorktree]);
  const worktree = selection?.worktree;

  const ordered = useMemo(() => orderedWorktrees(repos.data ?? [], collapsedRepos), [repos.data, collapsedRepos]);
  const shortcuts = useMemo(() => new Map(ordered.slice(0, 9).map((w, i) => [w.id, i + 1])), [ordered]);
  useWorktreeHotkeys(active ? ordered : noWorktrees, worktree?.id);
  return { repo: selection?.repo, worktree, shortcuts, loading: repos.isPending };
}

const noWorktrees: Worktree[] = [];

/**
 * A worktree on the Worktrees tab: its pull request's view, opened on Files changed, when its
 * branch has one; otherwise its review alone.
 */
function WorktreeMain({
  repo,
  worktree,
  loading,
  sidebarCollapsed,
  onToggleSidebar,
  leading,
}: {
  repo: Repo | undefined;
  worktree: Worktree | undefined;
  loading: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  leading: ReactNode;
}) {
  const { pull } = useBranchState(repo, worktree);
  const slug = pull && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(pull.url)?.[1];
  const review = <ReviewGroup repo={repo} worktree={worktree} loading={loading} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={onToggleSidebar} />;
  if (!repo || !worktree || !pull || !slug) return review;
  return (
    <PullPane>
      <WorktreePull key={worktree.id} repo={slug} number={pull.number} checkedOut={{ repo, worktree }} leading={leading} fallback={review} />
    </PullPane>
  );
}

/** Where a pull request's view loads. */
function PullPane({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary what="the pull request">
      <Suspense fallback={<div data-tauri-drag-region className="h-full bg-bg" />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/**
 * The worktree sidebar can be hidden with its titlebar button, View > Toggle Sidebar (⌘S), or by
 * dragging its edge past the minimum width. Whether it's hidden is saved with the panel layout.
 */
function useSidebarCollapse() {
  const groupRef = useGroupRef();
  const [collapsed, setCollapsed] = useState(false);
  /** The sidebar's width (% of the window) before it was hidden. */
  const lastSize = useRef<number | null>(null);
  const onResize = useCallback((size: PanelSize) => {
    setCollapsed(size.inPixels === 0);
    if (size.inPixels > 0) lastSize.current = size.asPercentage;
  }, []);
  // Hiding gives the width to what's beside the sidebar (the diff, as the file list keeps its
  // width), and showing takes it back.
  const toggle = useCallback(() => {
    const group = groupRef.current;
    if (!group) return;
    const layout = group.getLayout();
    const { sidebar } = layout;
    const size = sidebar > 0 ? 0 : (lastSize.current ?? (248 / window.innerWidth) * 100);
    // The file list's header makes room for the traffic lights in the same frame it moves under them.
    flushSync(() => setCollapsed(size === 0));
    group.setLayout({ ...layout, sidebar: size, main: layout.main + sidebar - size });
  }, [groupRef]);
  useEffect(() => onToggleSidebar(toggle), [toggle]);
  return { groupRef, collapsed, onResize, toggle };
}

/** Applies the chosen syntax theme to the highlighter workers, which re-render mounted diffs. */
function useCodeThemeSync() {
  const pool = useWorkerPool();
  const codeTheme = useStore((s) => s.codeTheme);
  useEffect(() => {
    pool?.setRenderOptions({ theme: shikiThemes(codeTheme) });
  }, [pool, codeTheme]);
}

/** ⌘1–⌘9 jump to a worktree in sidebar order; ⌥↑ / ⌥↓ step through them. */
function useWorktreeHotkeys(ordered: Worktree[], selectedId: string | undefined) {
  const selectWorktree = useStore((s) => s.selectWorktree);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]")) return;
      if (e.metaKey && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const target = ordered[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          selectWorktree(target.id);
        }
      } else if (e.altKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (ordered.length === 0) return;
        e.preventDefault();
        const index = ordered.findIndex((w) => w.id === selectedId);
        const step = e.key === "ArrowDown" ? 1 : -1;
        const next = index === -1 ? 0 : (index + step + ordered.length) % ordered.length;
        selectWorktree(ordered[next].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ordered, selectedId, selectWorktree]);
}
