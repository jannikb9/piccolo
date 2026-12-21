import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api, confirmAction, onPullLinks, pickRepoFolder, showError } from "../lib/api";
import { keys } from "../lib/queries";
import { useStore as usePullsStore } from "../pulls/store";
import { PullOpen } from "./PullIcons";

/** Pull requests asked for in the app (Check out on Files changed), waiting for `PullLinks` to open them. */
const requested: string[] = [];
let wake: (() => void) | null = null;

/** Checks out a GitHub pull request's branch in a worktree, unless one has it, as a `piccolo://pull` link does. */
export function openPullInWorktree(url: string) {
  requested.push(url);
  wake?.();
}

/**
 * Opens pull requests from `piccolo://pull?url=…` links that other apps open (see links.rs), and
 * from Check out: the pull request's branch is fetched and checked out in a worktree, unless one
 * has it, and the pull request is selected, so Files changed shows that worktree's review.
 * Without a clone of the repository known to Piccolo, asks for one.
 */
export function PullLinks() {
  const client = useQueryClient();
  const select = usePullsStore((s) => s.select);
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
        // The new worktree must be listed before Files changed can find it.
        await client.invalidateQueries({ queryKey: keys.repos, refetchType: "all" });
        // Listed under Added unless another list has it, as the + adds one.
        const key = `${repo}#${number}`;
        const pulls = usePullsStore.getState();
        if (!pulls.added.includes(key)) pulls.add(key);
        if (pulls.selected !== key) select(key);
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
        for (const url of requested.splice(0)) await open(url);
      });
    };
    const unlisten = onPullLinks(take);
    wake = take;
    take();
    return () => {
      wake = null;
      unlisten();
    };
  }, [client, select]);

  if (!opening) return null;
  return (
    <div
      role="status"
      className="fixed bottom-15 left-1/2 z-50 flex h-8 -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-bg-raised px-3 text-[12.5px] text-fg shadow-lg shadow-black/30"
    >
      <PullOpen className="size-3.5 text-fg-muted" />
      Opening {opening}
      <LoaderCircle className="size-3.5 animate-spin text-fg-subtle" />
    </div>
  );
}
