import { BrushCleaning, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { openCleanUp } from "../lib/api";
import { cn } from "../lib/utils";
import { PullsSidebar, PullsSidebarButtons } from "../pulls";
import { onWindowFocusChanged } from "../pulls/lib/api";
import { useRemovableCount } from "./CleanUpDialog";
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

/** From how many worktrees to delete the clean-up button asks for attention. */
const MANY_WORKTREES = 20;

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the clean-up button last jumped (ms), kept so it's once a day at most. */
const JUMPED_KEY = "piccolo.cleanUpJumped";

/**
 * Opens Clean Up Worktrees (⇧⌘K). With many worktrees to delete, its icon jumps a little when the
 * app comes to the front (or opens in front), once a day at most.
 */
function CleanUpButton() {
  const removable = useRemovableCount();
  const [jumping, setJumping] = useState(false);
  useEffect(() => {
    const jump = () => {
      if (removable < MANY_WORKTREES) return;
      if (Date.now() - Number(localStorage.getItem(JUMPED_KEY) ?? 0) < DAY_MS) return;
      localStorage.setItem(JUMPED_KEY, String(Date.now()));
      setJumping(true);
      // Longer than the jump takes: the class goes, so the next day's jump plays again.
      setTimeout(() => setJumping(false), 1500);
    };
    // Once the worktrees are read, if the app is in front already.
    if (document.hasFocus()) jump();
    return onWindowFocusChanged((focused) => {
      if (focused) jump();
    });
  }, [removable]);
  return (
    <IconButton label="Clean up worktrees" shortcut="⇧⌘K" onClick={openCleanUp}>
      <BrushCleaning className={cn("size-4", jumping && "animate-jump")} />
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
        <CleanUpButton />
        <PullsSidebarButtons />
        <SidebarToggle collapsed={false} onToggle={onToggle} />
      </div>
      <PullsSidebar local={<LocalPullsSection />} />
    </aside>
  );
}
