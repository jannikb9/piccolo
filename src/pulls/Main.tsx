import { useCallback, useEffect, type ReactNode } from "react";
import { PullsProvider } from ".";
import { useStore as useAppStore } from "../store";
import type { Repo, Worktree } from "../types";
import { MediaViewer } from "./components/MediaViewer";
import { PullView } from "./components/PullView";
import { useVisiblePulls } from "./components/Sidebar";
import { openLink } from "./lib/api";
import { FollowContext } from "./lib/follow";
import { usePullDetail, usePullLists } from "./lib/queries";
import { cn } from "./lib/utils";
import { pullKey, useStore } from "./store";

/**
 * The pull request picked in the sidebar, or the first one listed. `leading` goes first in its
 * header: with the sidebar hidden, the button to show it again.
 */
export default function PullsMain({ leading }: { leading?: ReactNode }) {
  return (
    <PullsProvider>
      <Main leading={leading} />
      <MediaViewer />
    </PullsProvider>
  );
}

/**
 * The pull request of the worktree picked on the Worktrees tab, opened on Files changed: its
 * review. A pull request linked from it shows on the Pull requests tab, which goes back to this one.
 * When GitHub can't give the pull request (offline, or gh signed out), `fallback` shows instead:
 * the review alone.
 */
export function WorktreePull(props: WorktreePullProps) {
  return (
    <PullsProvider>
      <WorktreePullView {...props} />
      <MediaViewer />
    </PullsProvider>
  );
}

type WorktreePullProps = { repo: string; number: number; checkedOut: { repo: Repo; worktree: Worktree }; leading?: ReactNode; fallback: ReactNode };

function WorktreePullView({ repo, number, checkedOut, leading, fallback }: WorktreePullProps) {
  const lists = usePullLists();
  const detail = usePullDetail(repo, number);
  const setSidebarTab = useAppStore((s) => s.setSidebarTab);
  const follow = useCallback(
    (key: string) => {
      useStore.setState({ selected: key, previous: pullKey({ repo, number }) });
      setSidebarTab("pulls");
    },
    [repo, number, setSidebarTab],
  );
  if (detail.isError && !detail.data) return fallback;
  return (
    <FollowContext.Provider value={follow}>
      <PullView repo={repo} number={number} viewer={lists.data?.viewer ?? ""} leading={leading} initialTab="files" back={false} checkedOut={checkedOut} />
    </FollowContext.Provider>
  );
}

function Main({ leading }: { leading?: ReactNode }) {
  const lists = usePullLists();
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const filter = useStore((s) => s.filter);
  const visible = useVisiblePulls(lists.data, filter);

  // Nothing chosen yet: the first pull request.
  useEffect(() => {
    if (!selected && visible[0]) select(pullKey(visible[0]));
  }, [selected, visible, select]);

  useKeyboard(visible.map(pullKey), selected, select);

  const match = selected ? /^(.+)#(\d+)$/.exec(selected) : null;
  return match ? (
    <PullView key={selected} repo={match[1]} number={Number(match[2])} viewer={lists.data?.viewer ?? ""} leading={leading} />
  ) : (
    <main className="flex h-full flex-col bg-bg">
      <header data-tauri-drag-region className={cn("flex h-13 shrink-0 items-center px-5", leading && "pl-[86px]")}>
        {leading}
      </header>
      <div className="flex flex-1 items-center justify-center text-fg-faint">{lists.isPending || lists.isError ? "" : "No pull requests to watch"}</div>
    </main>
  );
}

/** J/K or ↓/↑ move through the list, O opens the pull request on GitHub. Not while typing. */
function useKeyboard(keys: string[], selected: string | null, select: (key: string) => void) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]")) return;
      const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (step && keys.length) {
        e.preventDefault();
        const i = selected ? keys.indexOf(selected) : -1;
        const next = keys[Math.min(keys.length - 1, Math.max(0, i + step))];
        select(next);
      } else if (e.key === "o" && selected) {
        const [repo, number] = selected.split("#");
        openLink(`https://github.com/${repo}/pull/${number}`);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keys, selected, select]);
}
