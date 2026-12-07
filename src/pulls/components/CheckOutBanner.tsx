import { FolderGit2 } from "lucide-react";
import { openPullInWorktree } from "../../components/PullLinks";

/**
 * Above a pull request's read-only diff while no worktree has its branch: checking it out makes
 * Files changed the worktree's review, with comments for agents. Without the repository added,
 * checking out first asks for its clone.
 */
export function CheckOutBanner({ url, repo, added }: { url: string; repo: string; added: boolean }) {
  return (
    <div className="mb-4 flex items-center gap-3 rounded-lg border border-border-subtle bg-bg-raised px-4 py-3">
      <FolderGit2 size={18} className="shrink-0 text-fg-subtle" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-fg">Check out this branch to comment and ask agents</p>
        <p className="text-[12px] text-fg-subtle">
          {added
            ? "It gets a worktree next to the repository. Until then, the code here is read-only."
            : `Add your clone of ${repo} first. Until then, the code here is read-only.`}
        </p>
      </div>
      <button
        type="button"
        onClick={() => openPullInWorktree(url, { showWorktree: false })}
        className="h-7 shrink-0 rounded-md bg-primary px-3 text-[12px] font-medium text-white hover:bg-primary/90"
      >
        Check out
      </button>
    </div>
  );
}
