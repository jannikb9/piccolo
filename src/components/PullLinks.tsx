import { useQueryClient } from "@tanstack/react-query";
import { GitPullRequest, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api, confirmAction, onPullLinks, pickRepoFolder, showError } from "../lib/api";
import { keys } from "../lib/queries";
import { useStore } from "../store";

/**
 * Opens pull requests from `piccolo://pull?url=…` links that other apps open (see links.rs): the
 * worktree with the pull request's branch is selected, once it's fetched and checked out. Without
 * the repository in Piccolo, offers to add it.
 */
export function PullLinks() {
  const client = useQueryClient();
  const selectWorktree = useStore((s) => s.selectWorktree);
  /** `<owner>/<repo>#<number>` of the pull request being opened. */
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    const open = async (url: string) => {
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
        await client.invalidateQueries({ queryKey: keys.repos });
        selectWorktree(opened.path);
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
      });
    };
    const unlisten = onPullLinks(take);
    take();
    return unlisten;
  }, [client, selectWorktree]);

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
