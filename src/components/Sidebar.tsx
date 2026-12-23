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

/** When the clean-up button last jumped (ms), kept so it's once per calendar day. */
const JUMPED_KEY = "piccolo.cleanUpJumped";

/**
 * Opens Clean Up Worktrees (⇧⌘K). With many worktrees to delete, it has a dot, and its icon jumps a
 * little the first time each day the app comes to the front (or opens in front).
 */
function CleanUpButton() {
  const removable = useRemovableCount();
  const many = removable >= MANY_WORKTREES;
  const [jumping, setJumping] = useState(false);
  useEffect(() => {
    const jump = () => {
      if (!many) return;
      const last = new Date(Number(localStorage.getItem(JUMPED_KEY) ?? 0));
      if (last.toDateString() === new Date().toDateString()) return;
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
  }, [many]);
  return (
    <IconButton label={many ? `Clean up ${removable} worktrees` : "Clean up worktrees"} shortcut="⇧⌘K" className="relative" onClick={openCleanUp}>
      <BrushCleaning className={cn("size-4", jumping && "animate-jump")} />
      {many && <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-news" />}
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
