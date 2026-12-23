import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../lib/queries";
import type { Repo, Worktree } from "../types";
import { AgentActions, DiffControls } from "./ReviewPane";
import { ReviewGroup } from "./WorktreeReview";

/**
 * A pull request's code in the worktree that has its branch, for Files changed: the
 * changed files beside the diff, with local comments and agents. Its own query client, as it sits
 * in the pull request view. The diff's controls and the agents are in the pull request's row of tabs:
 * `PullAgentActions` and `PullDiffControls`.
 */
export function PullReview({ repo, worktree }: { repo: Repo; worktree: Worktree }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ReviewGroup repo={repo} worktree={worktree} />
    </QueryClientProvider>
  );
}

/** The worktree's agents (Review or Request changes, and its sessions), for a pull request's row of tabs. */
export function PullAgentActions({ worktree }: { worktree: Worktree }) {
  return (
    <QueryClientProvider client={queryClient}>
      <AgentActions worktree={worktree} />
    </QueryClientProvider>
  );
}

/**
 * The diff's layout and filters and the commit picker, for the Files changed tab's row. `push` adds
 * the Push button, for pull requests on GitHub: a local one is pushed by Create on GitHub.
 */
export function PullDiffControls({ repo, worktree, push }: { repo: Repo; worktree: Worktree; push?: boolean }) {
  return (
    <QueryClientProvider client={queryClient}>
      <DiffControls repo={repo} worktree={worktree} push={push} />
    </QueryClientProvider>
  );
}
