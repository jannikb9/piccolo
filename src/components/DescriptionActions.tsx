import { QueryClientProvider } from "@tanstack/react-query";
import { Check, LoaderCircle, Pencil } from "lucide-react";
import { useEffect, useRef } from "react";
import { queryClient, useRequestDescription } from "../lib/queries";
import { ago, agentLabel, sameCommit } from "../lib/utils";
import { IconButton, Tooltip } from "../pulls/components/ui";
import type { Worktree } from "../types";
import { AgentIcon } from "./AgentIcon";
import { isUnderway, sessionName, useAgents } from "./SessionList";

/**
 * What can be done to a pull request's description, in its card's corner: a pencil to edit it, on
 * hover, and a button for the agent on its `worktree` to bring it up to date. They float, so the
 * text flows around them: they go first in the element that holds it, in a `group/description`.
 * `pull` is its link on GitHub, `null` for a local one; `onUpdated` runs once the agent is done.
 */
export function DescriptionActions({
  onEdit,
  worktree,
  pull,
  onUpdated,
}: {
  onEdit: () => void;
  worktree: Worktree | undefined;
  pull: string | null;
  onUpdated?: () => void;
}) {
  return (
    <span className="float-right ml-3 flex items-center gap-1">
      <span className="flex opacity-0 group-hover/description:opacity-100 focus-within:opacity-100">
        <IconButton label="Edit the description" onClick={onEdit} className="size-6!">
          <Pencil size={14} />
        </IconButton>
      </span>
      {worktree && (
        <QueryClientProvider client={queryClient}>
          <UpdateButton key={worktree.path} worktree={worktree} pull={pull} onUpdated={onUpdated} />
        </QueryClientProvider>
      )}
    </span>
  );
}

/**
 * Asks the session building the branch, else another connected one, to check the description against the changes; nothing without one.
 * Once it's done, it says so until the branch has another commit.
 */
function UpdateButton({ worktree, pull, onUpdated }: { worktree: Worktree; pull: string | null; onUpdated?: () => void }) {
  const { activity, current, author, requestOf } = useAgents(worktree);
  const ask = useRequestDescription(worktree, pull);
  const request = activity.requests.find((r) => r.kind === "describe" && r.pull === pull && isUnderway(r));
  const asked = current.find((s) => s.id === request?.sessionId);
  const updating = ask.isPending || !!asked;

  const latest = useRef(onUpdated);
  latest.current = onUpdated;
  const wasUpdating = useRef(updating);
  useEffect(() => {
    if (wasUpdating.current && !updating) latest.current?.();
    wasUpdating.current = updating;
  }, [updating]);

  const session = asked ?? author ?? current.find((s) => s.reachable);
  if (!session) return null;
  // Newest first. One that was stopped is gone, so it doesn't count.
  const done = activity.requests.find((r) => r.kind === "describe" && !isUnderway(r));
  if (!updating && done?.head && sameCommit(done.head, worktree.head))
    return (
      <Tooltip label={`${agentLabel(done.agent)} checked the description against the changes ${ago(done.finishedAt!)}. You can ask again once there are new commits`}>
        <span className="flex h-6 items-center gap-1 px-1 text-[12px] text-fg-subtle">
          <Check className="size-3.5" />
          Updated
        </span>
      </Tooltip>
    );
  const last = requestOf(session);
  const busy = !updating && !!last && isUnderway(last);
  const name = sessionName(session);
  const tooltip = updating
    ? `${name} is updating the description`
    : busy
      ? `${name} is still busy with what you asked before`
      : `Ask ${name} to review the description against the changes, and update it`;
  return (
    <Tooltip label={tooltip}>
      {/* Not `disabled`, which would keep the tooltip saying why from showing. */}
      <button
        type="button"
        aria-label={updating ? "Updating the description" : "Update the description"}
        aria-disabled={updating || busy}
        onClick={updating || busy ? undefined : () => ask.mutate(session.id)}
        className={`flex h-6 items-center gap-1.5 rounded-md bg-bg-active px-2 text-[12px] font-medium text-fg ${busy ? "opacity-50" : updating ? "" : "hover:bg-border"}`}
      >
        <AgentIcon name={session.agent} className="size-3.5" />
        {updating ? "Updating" : "Update"}
        {updating && <LoaderCircle className="size-3 animate-spin text-mod" />}
      </button>
    </Tooltip>
  );
}
