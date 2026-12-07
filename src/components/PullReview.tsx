import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../lib/queries";
import type { Repo, Worktree } from "../types";
import { AgentActions, DiffControls } from "./ReviewPane";
import { ReviewGroup } from "./WorktreeReview";

const noop = () => {};

/**
 * A pull request's code in the worktree that has its branch, as the Worktrees tab shows it: the
 * changed files beside the diff, with local comments and agents. Its own query client, as it sits
 * in the pull request view. Its toolbar's parts are in the pull request's rows instead:
 * `PullAgentActions` and `PullDiffControls`.
 */
export function PullReview({ repo, worktree }: { repo: Repo; worktree: Worktree }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ReviewGroup repo={repo} worktree={worktree} sidebarCollapsed={false} onToggleSidebar={noop} toolbar={false} />
    </QueryClientProvider>
  );
}

/** The worktree's agents (Review, Address and its sessions), for a pull request's branch row. */
export function PullAgentActions({ worktree }: { worktree: Worktree }) {
  return (
    <QueryClientProvider client={queryClient}>
      <AgentActions worktree={worktree} />
    </QueryClientProvider>
  );
}

/** The diff's size, layout and filters, commit picker and push, for the Files changed tab's row. */
export function PullDiffControls({ repo, worktree }: { repo: Repo; worktree: Worktree }) {
  return (
    <QueryClientProvider client={queryClient}>
      <DiffControls repo={repo} worktree={worktree} />
    </QueryClientProvider>
  );
}
