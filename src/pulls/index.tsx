/**
 * GitHub pull requests: the sidebar's Pull requests tab and the pull request it shows. They read
 * GitHub with the `gh` CLI's account (src-tauri/src/github.rs), through a query client of their
 * own, which refreshes when the window comes back to the front and on ⌥⌘R (lib/queries.ts).
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { queryClient, usePullLists, useRefreshFromMenu } from "./lib/queries";
import { useNews } from "./lib/useNews";
import { PullList, PullsHeaderButtons } from "./components/Sidebar";
import { useStore } from "./store";

/** Gives the pull requests' parts their query client; each part is wrapped on its own. */
export function PullsProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/**
 * Keeps the lists read and sends notifications of news on them, on either tab: rendered always.
 * The first lists ever read count as seen, so only what changes afterwards shows as new.
 */
export function PullsBackground() {
  return (
    <PullsProvider>
      <Background />
    </PullsProvider>
  );
}

function Background() {
  useRefreshFromMenu();
  const lists = usePullLists();
  useNews(lists.data?.viewer);
  const baseline = useStore((s) => s.baseline);
  useEffect(() => {
    if (lists.data) baseline([...lists.data.mine, ...lists.data.reviewRequested, ...lists.data.involved]);
  }, [lists.data, baseline]);
  return null;
}

/** The sidebar's header buttons for the pull requests: add one by hand, and refresh. */
export function PullsSidebarButtons() {
  return (
    <PullsProvider>
      <PullsHeaderButtons />
    </PullsProvider>
  );
}

/** The sidebar's list, after `local`: the local pull requests. */
export function PullsSidebar({ local }: { local?: ReactNode }) {
  return (
    <PullsProvider>
      <PullList local={local} />
    </PullsProvider>
  );
}
