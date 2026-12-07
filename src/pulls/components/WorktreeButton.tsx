import { FolderGit2 } from "lucide-react";
import { useCallback } from "react";
import { openPullInWorktree } from "../../components/PullLinks";
import { useShortcut } from "../lib/shortcuts";
import { IconButton } from "./ui";

/**
 * Shows the pull request's code in the worktree with its branch, checking it out first if no
 * worktree has it, from the button or with P. The sidebar switches to the Worktrees tab.
 */
export function WorktreeButton({ url }: { url: string }) {
  const open = useCallback(() => openPullInWorktree(url), [url]);
  useShortcut("p", open);
  return (
    <IconButton label="Review the code in its worktree · P" onClick={open}>
      <FolderGit2 size={14} />
    </IconButton>
  );
}
