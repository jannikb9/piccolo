import type { Worktree } from "../../types";
import { plural } from "./utils";

/**
 * What a pull request's worktree has that GitHub doesn't, so merging would leave it out:
 * "uncommitted changes and 2 unpushed commits". Null when there's nothing, it isn't checked out, or
 * its branch isn't on the remote to compare with and nothing is uncommitted.
 */
export function localChanges(worktree: Pick<Worktree, "dirty" | "unpushed"> | undefined): string | null {
  if (!worktree) return null;
  const parts = [worktree.dirty && "uncommitted changes", !!worktree.unpushed && plural(worktree.unpushed, "unpushed commit")];
  return parts.filter(Boolean).join(" and ") || null;
}
