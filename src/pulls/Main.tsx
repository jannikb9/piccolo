import { useEffect, type ReactNode } from "react";
import { PullsProvider } from ".";
import { localIdOf, localKey, useLocalItems } from "../components/LocalPulls";
import { LocalPullView } from "../components/LocalPullView";
import { MediaViewer } from "./components/MediaViewer";
import { PullView } from "./components/PullView";
import { useVisiblePulls } from "./components/Sidebar";
import { openLink } from "./lib/api";
import { usePullLists } from "./lib/queries";
import { cn } from "./lib/utils";
import { pullKey, useStore } from "./store";

/**
 * The pull request picked in the sidebar, local or on GitHub, or the first one listed. `leading` goes first in its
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

function Main({ leading }: { leading?: ReactNode }) {
  const lists = usePullLists();
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const filter = useStore((s) => s.filter);
  const visible = useVisiblePulls(lists.data, filter);
  const local = useLocalItems(filter);
  // In the sidebar's order: local ones first, unless their section is hidden.
  const localHidden = useStore((s) => !!s.hiddenSections.local);
  const keys = [...(localHidden ? [] : local.items.map((i) => localKey(i.local.id))), ...visible.map(pullKey)];

  // Nothing chosen yet: the first pull request.
  const first = local.loading ? undefined : keys[0];
  useEffect(() => {
    if (!selected && first) select(first);
  }, [selected, first, select]);

  useKeyboard(keys, selected, select);

  const localId = localIdOf(selected);
  if (localId !== null) return <LocalPullView key={selected} id={localId} leading={leading} />;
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
      } else if (e.key === "o" && selected && localIdOf(selected) === null) {
        const [repo, number] = selected.split("#");
        openLink(`https://github.com/${repo}/pull/${number}`);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keys, selected, select]);
}
