import { useQueryClient } from "@tanstack/react-query";
import { GitPullRequest, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api, confirmAction, onPullLinks, pickRepoFolder, showError } from "../lib/api";
import { keys } from "../lib/queries";
import { useStore } from "../store";

/** Pull requests asked for in the app (the Pull requests tab), waiting for `PullLinks` to open them. */
const requested: { url: string; showWorktree: boolean }[] = [];
let wake: (() => void) | null = null;

/**
 * Opens a GitHub pull request's branch in its worktree, as a `piccolo://pull` link does. With
 * `showWorktree` false, the sidebar stays on the Pull requests tab: the pull request view then
 * shows the worktree's code itself.
 */
export function openPullInWorktree(url: string, { showWorktree = true }: { showWorktree?: boolean } = {}) {
  requested.push({ url, showWorktree });
  wake?.();
}

/**
 * Opens pull requests from `piccolo://pull?url=…` links that other apps open (see links.rs), and
 * from the Pull requests tab: the worktree with the pull request's branch is selected, once it's
 * fetched and checked out, on the Worktrees tab. Without the repository in Piccolo, offers to add
 * it.
 */
export function PullLinks() {
  const client = useQueryClient();
  const selectWorktree = useStore((s) => s.selectWorktree);
  const setSidebarTab = useStore((s) => s.setSidebarTab);
  /** `<owner>/<repo>#<number>` of the pull request being opened. */
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    const open = async (url: string, showWorktree = true) => {
      const [, repo, number] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url) ?? [];
      setOpening(`${repo}#${number}`);
      try {
        let opened = await api.openPull(url);
        while (opened.kind === "missingRepo") {
          const add = await confirmAction(
            `${opened.repo} isn't in Piccolo`,
            `To open pull request #${number}, add your clone of ${opened.repo}.`,
            "Add Repository…",
          );
          const folder = add ? await pickRepoFolder() : null;
          if (!folder) return;
          await api.addRepo(folder);
          opened = await api.openPull(url);
        }
        // Also while the worktrees aren't shown (from the Pull requests tab): the new worktree must
        // be listed before it's selected, or the selection falls back to another one.
        await client.invalidateQueries({ queryKey: keys.repos, refetchType: "all" });
        selectWorktree(opened.path);
        if (showWorktree) setSidebarTab("worktrees");
      } catch (e) {
        await showError(`Couldn't open pull request ${repo}#${number}`, String(e));
      } finally {
        setOpening(null);
      }
    };
    // One at a time, in the order they arrived; links that launched the app are already waiting.
    let queue = Promise.resolve();
    const take = () => {
      queue = queue.then(async () => {
        for (const url of await api.takePullLinks()) await open(url);
        for (const { url, showWorktree } of requested.splice(0)) await open(url, showWorktree);
      });
    };
    const unlisten = onPullLinks(take);
    wake = take;
    take();
    return () => {
      wake = null;
      unlisten();
    };
  }, [client, selectWorktree, setSidebarTab]);

  if (!opening) return null;
  return (
    <div
      role="status"
      className="fixed bottom-15 left-1/2 z-50 flex h-8 -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-bg-raised px-3 text-[12.5px] text-fg shadow-lg shadow-black/30"
    >
      <GitPullRequest className="size-3.5 text-fg-muted" />
      Opening {opening}
      <LoaderCircle className="size-3.5 animate-spin text-fg-subtle" />
    </div>
  );
}
