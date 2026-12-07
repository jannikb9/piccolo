import { useWorkerPool } from "@pierre/diffs/react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Group, Panel, useDefaultLayout, useGroupRef, type PanelSize } from "react-resizable-panels";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PullLinks } from "./components/PullLinks";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar, SidebarToggle } from "./components/Sidebar";
import { UpdateDialog } from "./components/UpdateDialog";
import { ResizeHandle, ReviewPanels } from "./components/WorktreeReview";
import { WorktrunkDialog } from "./components/WorktrunkDialog";
import { PullsBackground } from "./pulls";
import { shikiThemes } from "./lib/codeThemes";
import { onToggleSidebar } from "./lib/api";
import { useLiveGitData, useRepos } from "./lib/queries";
import { orderedWorktrees, resolveSelection, useStore } from "./store";
import type { Worktree } from "./types";

/** The pull request view, loaded when the Pull requests tab first shows: most of its code is its own. */
const PullsMain = lazy(() => import("./pulls/Main"));

export default function App() {
  useLiveGitData();
  useCodeThemeSync();
  const tab = useStore((s) => s.sidebarTab);
  return (
    <TooltipPrimitive.Provider delayDuration={500} skipDelayDuration={200}>
      {tab === "pulls" ? <PullsLayout /> : <WorktreesLayout />}
      <SettingsDialog />
      <UpdateDialog />
      <WorktrunkDialog />
      <PullLinks />
      <PullsBackground />
    </TooltipPrimitive.Provider>
  );
}

/** The Pull requests tab: the sidebar, and the pull request picked in it. */
function PullsLayout() {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "pulls-layout", storage: localStorage });
  const sidebar = useSidebarCollapse("pull");
  return (
    <Group groupRef={sidebar.groupRef} orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="h-full">
      <SidebarPanel sidebar={sidebar} selectedId={null} shortcuts={noShortcuts} />
      <ResizeHandle />
      <Panel id="pull" minSize={500}>
        <ErrorBoundary what="the pull request">
          <Suspense fallback={<div data-tauri-drag-region className="h-full bg-bg" />}>
            <PullsMain leading={sidebar.collapsed ? <SidebarToggle collapsed onToggle={sidebar.toggle} /> : undefined} />
          </Suspense>
        </ErrorBoundary>
      </Panel>
    </Group>
  );
}

const noShortcuts = new Map<string, number>();

/** The sidebar's panel, on either tab. */
function SidebarPanel({
  sidebar,
  selectedId,
  shortcuts,
}: {
  sidebar: ReturnType<typeof useSidebarCollapse>;
  selectedId: string | null;
  shortcuts: Map<string, number>;
}) {
  return (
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
        <Sidebar selectedId={selectedId} shortcuts={shortcuts} onToggle={sidebar.toggle} />
      </ErrorBoundary>
    </Panel>
  );
}

/** The Worktrees tab: the sidebar, the changed files and the diff of the worktree picked. */
function WorktreesLayout() {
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
  useWorktreeHotkeys(ordered, worktree?.id);

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "main-layout", storage: localStorage });
  const sidebar = useSidebarCollapse("files");

  return (
    <Group
      groupRef={sidebar.groupRef}
      orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="h-full">
      <SidebarPanel sidebar={sidebar} selectedId={worktree?.id ?? null} shortcuts={shortcuts} />
      <ResizeHandle />
      <ReviewPanels
        repo={selection?.repo}
        worktree={worktree}
        loading={repos.isPending}
        sidebarCollapsed={sidebar.collapsed}
        onToggleSidebar={sidebar.toggle}
      />
    </Group>
  );
}

/**
 * The worktree sidebar can be hidden with its titlebar button, View > Toggle Sidebar (⌘S), or by
 * dragging its edge past the minimum width. Whether it's hidden is saved with the panel layout.
 */
function useSidebarCollapse(beside: "files" | "pull") {
  const groupRef = useGroupRef();
  const [collapsed, setCollapsed] = useState(false);
  /** The sidebar's width (% of the window) before it was hidden. */
  const lastSize = useRef<number | null>(null);
  const onResize = useCallback((size: PanelSize) => {
    setCollapsed(size.inPixels === 0);
    if (size.inPixels > 0) lastSize.current = size.asPercentage;
  }, []);
  // Hiding gives the width to the diff (or the pull request), not the file list next to it, and
  // showing takes it back.
  const toggle = useCallback(() => {
    const group = groupRef.current;
    if (!group) return;
    const layout = group.getLayout();
    const { sidebar } = layout;
    const size = sidebar > 0 ? 0 : (lastSize.current ?? (248 / window.innerWidth) * 100);
    // The file list's header makes room for the traffic lights in the same frame it moves under them.
    flushSync(() => setCollapsed(size === 0));
    const widest = beside === "files" ? "diff" : "pull";
    group.setLayout({ ...layout, sidebar: size, [widest]: layout[widest] + sidebar - size });
  }, [groupRef, beside]);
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
