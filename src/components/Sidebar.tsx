import { BrushCleaning, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { openCleanUp } from "../lib/api";
import { PullsSidebar, PullsSidebarButtons } from "../pulls";
import { LocalPullsSection } from "./LocalPulls";
import { IconButton } from "./ui";

/** Shows or hides the sidebar. */
export function SidebarToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <IconButton label={collapsed ? "Show sidebar" : "Hide sidebar"} shortcut="⌘S" onClick={onToggle}>
      <Icon className="size-4" />
    </IconButton>
  );
}

/**
 * The pull requests: local ones agents opened, then GitHub's. The header has Clean Up Worktrees
 * (⇧⌘K), adding a GitHub pull request by hand, and refreshing them.
 */
export function Sidebar({ onToggle }: { onToggle: () => void }) {
  return (
    <aside className="sidebar-surface flex h-full flex-col">
      {/* Titlebar area: the macOS traffic lights sit in the top-left of this strip. */}
      <div data-tauri-drag-region className="flex h-13 shrink-0 items-center justify-end gap-1 px-3">
        <IconButton label="Clean up worktrees" shortcut="⇧⌘K" onClick={openCleanUp}>
          <BrushCleaning className="size-4" />
        </IconButton>
        <PullsSidebarButtons />
        <SidebarToggle collapsed={false} onToggle={onToggle} />
      </div>
      <PullsSidebar local={<LocalPullsSection />} />
    </aside>
  );
}
