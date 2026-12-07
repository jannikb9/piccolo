import { QueryClientProvider } from "@tanstack/react-query";
import { Group, useDefaultLayout } from "react-resizable-panels";
import { queryClient } from "../lib/queries";
import type { Repo, Worktree } from "../types";
import { ReviewPanels } from "./WorktreeReview";

const noop = () => {};

/**
 * A pull request's code in the worktree that has its branch, as the Worktrees tab shows it: the
 * changed files beside the diff, with local comments and agents. Its own query client, as it sits
 * in the pull request view.
 */
export function PullReview({ repo, worktree }: { repo: Repo; worktree: Worktree }) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "pull-review-layout", storage: localStorage });
  return (
    <QueryClientProvider client={queryClient}>
      <Group orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="h-full">
        <ReviewPanels repo={repo} worktree={worktree} sidebarCollapsed={false} onToggleSidebar={noop} />
      </Group>
    </QueryClientProvider>
  );
}
