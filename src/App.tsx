import { useWorkerPool } from "@pierre/diffs/react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Group, Panel, useDefaultLayout, useGroupRef, type PanelSize } from "react-resizable-panels";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { CleanUpDialog } from "./components/CleanUpDialog";
import { PullLinks } from "./components/PullLinks";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar, SidebarToggle } from "./components/Sidebar";
import { UpdateDialog } from "./components/UpdateDialog";
import { ResizeHandle } from "./components/WorktreeReview";
import { PullsBackground } from "./pulls";
import { shikiThemes } from "./lib/codeThemes";
import { onToggleSidebar } from "./lib/api";
import { useLiveGitData } from "./lib/queries";
import { useStore } from "./store";

/** The pull request view: most of its code is its own, loaded once the window is up. */
const PullsMain = lazy(() => import("./pulls/Main"));

export default function App() {
  useLiveGitData();
  useCodeThemeSync();
  return (
    <TooltipPrimitive.Provider delayDuration={500} skipDelayDuration={200}>
      <Layout />
      <SettingsDialog />
      <UpdateDialog />
      <PullLinks />
      <CleanUpDialog />
      <PullsBackground />
    </TooltipPrimitive.Provider>
  );
}

/** The sidebar beside the pull request picked in it, local or on GitHub. */
function Layout() {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "app-layout", storage: localStorage });
  const sidebar = useSidebarCollapse();
  const leading = sidebar.collapsed ? <SidebarToggle collapsed onToggle={sidebar.toggle} /> : undefined;
  return (
    <Group groupRef={sidebar.groupRef} orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="h-full">
      <Panel
        id="sidebar"
        collapsible
        onResize={sidebar.onResize}
        defaultSize={248}
        // The titlebar buttons clear the traffic lights.
        minSize={220}
        maxSize={420}
        groupResizeBehavior="preserve-pixel-size"
      >
        <ErrorBoundary what="the sidebar">
          <Sidebar onToggle={sidebar.toggle} />
        </ErrorBoundary>
      </Panel>
      <ResizeHandle />
      <Panel id="main" minSize={620}>
        <ErrorBoundary what="the pull request">
          <Suspense fallback={<div data-tauri-drag-region className="h-full bg-bg" />}>
            <PullsMain leading={leading} />
          </Suspense>
        </ErrorBoundary>
      </Panel>
    </Group>
  );
}

/**
 * The sidebar can be hidden with its titlebar button, View > Toggle Sidebar (⌘S), or by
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
