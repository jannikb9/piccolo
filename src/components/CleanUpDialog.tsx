import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CircleCheck, FolderGit2, GitBranch, LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, confirmAction, isTauri, onCleanUpWorktrees } from "../lib/api";
import { keys, useAddRepo, useDeleteWorktree, useSwitchToDefault, useWorktreeBusy, useWorktreeOverview, type WorktreeEntry } from "../lib/queries";
import { cn } from "../lib/utils";
import { LocalStateIcon } from "./LocalPulls";
import { Button, IconButton, Tooltip } from "./ui";
import { PullOpen } from "./PullIcons";

/**
 * Every worktree of the repositories Piccolo knows, with where its pull request stands, to delete
 * the ones that are done. Opened with File > Clean Up Worktrees… (⇧⌘K) or the sidebar's button.
 * Deleting a worktree keeps its branch.
 */
export function CleanUpDialog() {
  const [open, setOpen] = useState(false);
  useEffect(() => onCleanUpWorktrees(() => setOpen(true)), []);

  // In the desktop app the menu's accelerator handles this; the browser build needs a key handler.
  useEffect(() => {
    if (isTauri) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-64px)] w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-raised shadow-2xl shadow-black/40 outline-none"
        >
          {open && <Content />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Its pull request was merged or closed. */
const isDone = (e: WorktreeEntry) => e.state === "merged" || e.state === "closed";

/** The repository's default branch, as checked out locally. */
const defaultBranchOf = (e: WorktreeEntry) => e.repo.defaultBranch?.replace(/^origin\//, "");

/** The main worktree is the repository itself: it can't go, but it can go back to the default branch. */
const canSwitchBack = (e: WorktreeEntry) =>
  e.worktree.isMain && !!defaultBranchOf(e) && !!e.worktree.branch && e.worktree.branch !== defaultBranchOf(e);

/**
 * What the clean-up button does to a worktree whose pull request is done: delete it, or for the main
 * worktree switch it back to the default branch. Not with uncommitted changes, which would be lost
 * or come along: those are done one by one.
 */
function cleanUpAction(e: WorktreeEntry): "delete" | "switch" | null {
  if (!isDone(e) || e.worktree.dirty) return null;
  if (!e.worktree.isMain) return "delete";
  return canSwitchBack(e) ? "switch" : null;
}

/** How many worktrees Clean Up would delete: for the sidebar's button, which asks for it once there are many. */
export function useRemovableCount() {
  return useWorktreeOverview().entries.filter((e) => cleanUpAction(e) === "delete").length;
}

function Content() {
  const { loading, entries } = useWorktreeOverview();
  const client = useQueryClient();
  const addRepo = useAddRepo();
  const done = entries.filter((e) => cleanUpAction(e));
  // While cleaning up: the ones still to go, out of how many. Afterwards: what happened.
  const [working, setWorking] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [result, setResult] = useState<CleanUpResult | null>(null);
  const running = working.length > 0;
  // Deleted while the dialog is open: their rows stay, marked deleted, so the list doesn't shrink.
  const [deleted, setDeleted] = useState<string[]>([]);
  const markDeleted = (id: string) => setDeleted((ids) => [...ids, id]);
  // Main worktrees switched back to the default branch while the dialog is open, marked as such.
  const [switched, setSwitched] = useState<string[]>([]);
  const markSwitched = (id: string) => setSwitched((ids) => [...ids, id]);
  const shown = useKeepDeleted(loading ? null : entries, deleted);

  const cleanUp = async () => {
    const line = (e: WorktreeEntry) =>
      cleanUpAction(e) === "switch"
        ? `• ${e.repo.name}: switch back to ${defaultBranchOf(e)} (${e.worktree.branch} stays)`
        : `• ${e.local?.title ?? e.worktree.autoTitle} (${e.worktree.name})`;
    const ok = await confirmAction(
      `Clean up ${done.length} ${done.length === 1 ? "worktree" : "worktrees"}?`,
      `Their pull requests are merged or closed. Worktree folders go; main worktrees switch back to the default branch. The branches stay.\n\n${done.map(line).join("\n")}`,
      "Clean Up",
    );
    if (!ok) return;
    setResult(null);
    setTotal(done.length);
    setWorking(done.map((e) => e.worktree.id));
    // One failure doesn't stop the rest.
    const failed: CleanUpResult["failed"] = [];
    let deletedCount = 0;
    let switchedCount = 0;
    for (const e of done) {
      try {
        if (cleanUpAction(e) === "switch") {
          await api.switchToDefault(e.worktree.path);
          markSwitched(e.worktree.id);
          switchedCount++;
        } else {
          await api.removeWorktree(e.worktree.repoId, e.worktree.path, false);
          markDeleted(e.worktree.id);
          deletedCount++;
        }
      } catch (error) {
        failed.push({ name: e.worktree.isMain ? e.repo.name : e.worktree.name, error: String(error) });
      }
      setWorking((ids) => ids.filter((id) => id !== e.worktree.id));
    }
    await client.invalidateQueries({ queryKey: keys.repos });
    setResult({ deleted: deletedCount, switched: switchedCount, failed });
  };

  const repos = [...new Map(shown.map((e) => [e.repo.id, e.repo])).values()];
  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border-subtle pr-2 pl-4">
        <Dialog.Title className="text-[13px] font-medium">Clean Up Worktrees</Dialog.Title>
        <span className="text-[12px] text-fg-faint">
          {entries.length} {entries.length === 1 ? "worktree" : "worktrees"}
        </span>
        <Button variant="primary" className="ml-auto" disabled={done.length === 0 || running} onClick={cleanUp}>
          {running ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
          {running
            ? `Cleaning up ${total - working.length + 1} of ${total}…`
            : done.length === 0
              ? "Nothing merged or closed"
              : `Clean up ${done.length} merged or closed`}
        </Button>
        <Dialog.Close aria-label="Close" className="grid size-7 place-items-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg">
          <X className="size-4" />
        </Dialog.Close>
      </header>

      {result && <ResultNotice result={result} onDismiss={() => setResult(null)} />}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading ? (
          <p className="px-2 py-6 text-center text-[12.5px] text-fg-faint">Reading worktrees…</p>
        ) : repos.length === 0 ? (
          <p className="px-2 py-6 text-center text-[12.5px] text-fg-faint">
            No repositories yet: they show once an agent opens a pull request in one, or you add one.
          </p>
        ) : (
          repos.map((repo) => (
            <section key={repo.id} className="mb-2">
              <Tooltip label={<span className="font-mono">{repo.path}</span>}>
                <h3 className="flex h-7 w-fit items-center gap-1.5 px-2 text-[12px] font-medium text-fg-subtle">
                  <FolderGit2 className="size-3.5" />
                  {repo.name}
                </h3>
              </Tooltip>
              {repo.error && (
                <p className="flex items-start gap-1.5 px-2 py-1 text-[12px] text-fg-subtle">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-mod" />
                  {repo.error}
                </p>
              )}
              <ul>
                {shown
                  .filter((e) => e.repo.id === repo.id)
                  .map((e) => (
                    <Row
                      key={e.worktree.id}
                      entry={e}
                      working={working.includes(e.worktree.id)}
                      deleted={deleted.includes(e.worktree.id)}
                      switched={switched.includes(e.worktree.id)}
                      onDeleted={() => markDeleted(e.worktree.id)}
                      onSwitched={() => markSwitched(e.worktree.id)}
                    />
                  ))}
              </ul>
            </section>
          ))
        )}
      </div>

      <footer className="flex shrink-0 items-center gap-3 border-t border-border-subtle px-4 py-2.5">
        <p className="text-[12px] text-fg-faint">Piccolo looks in repositories where agents opened pull requests, and in ones you add.</p>
        <Button className="ml-auto" onClick={() => addRepo.mutate()} disabled={addRepo.isPending}>
          <Plus className="size-3.5" />
          Add Repository…
        </Button>
      </footer>
    </>
  );
}

/**
 * The entries to list: the current ones, plus the deleted ones where they were, until the dialog
 * closes. Worktrees that just vanish (removed outside Piccolo) aren't kept.
 */
function useKeepDeleted(entries: WorktreeEntry[] | null, deleted: string[]) {
  const last = useRef<WorktreeEntry[]>([]);
  if (!entries) return last.current;
  const now = new Map(entries.map((e) => [e.worktree.id, e]));
  const before = new Set(last.current.map((e) => e.worktree.id));
  const kept = last.current.flatMap((e) => {
    const current = now.get(e.worktree.id);
    return current ? [current] : deleted.includes(e.worktree.id) ? [e] : [];
  });
  const shown = [...kept, ...entries.filter((e) => !before.has(e.worktree.id))];
  last.current = shown;
  return shown;
}

type CleanUpResult = { deleted: number; switched: number; failed: { name: string; error: string }[] };

/** Says how cleaning up the merged or closed worktrees went, until dismissed or run again. */
function ResultNotice({ result, onDismiss }: { result: CleanUpResult; onDismiss: () => void }) {
  const { deleted, switched, failed } = result;
  const ok = failed.length === 0;
  const done = [
    deleted > 0 && `deleted ${deleted} ${deleted === 1 ? "worktree" : "worktrees"}`,
    switched > 0 && `switched ${switched} back to the default branch`,
  ].filter(Boolean);
  const sentence = done.length > 0 ? `${done.join(" and ").replace(/^./, (c) => c.toUpperCase())}. The branches stay.` : "";
  return (
    <div
      role="status"
      className={cn(
        "flex shrink-0 items-start gap-2 border-b border-border-subtle px-4 py-2.5 text-[12.5px]",
        ok ? "bg-ok-soft" : "bg-bad-soft",
      )}
    >
      {ok ? (
        <CircleCheck className="mt-px size-4 shrink-0 text-add" />
      ) : (
        <AlertTriangle className="mt-px size-4 shrink-0 text-del" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-fg">
          {sentence}
          {sentence && !ok && " "}
          {!ok && `Couldn't delete ${failed.length}:`}
        </p>
        {failed.map((f) => (
          <p key={f.name} className="mt-0.5 text-fg-subtle">
            <span className="font-medium text-fg-muted">{f.name}</span>: {f.error}
          </p>
        ))}
      </div>
      <IconButton label="Dismiss" onClick={onDismiss}>
        <X className="size-3.5" />
      </IconButton>
    </div>
  );
}

function Row({
  entry,
  working,
  deleted,
  switched,
  onDeleted,
  onSwitched,
}: {
  entry: WorktreeEntry;
  /** Being cleaned up by the dialog's button. */
  working: boolean;
  deleted: boolean;
  /** Switched back to the default branch while the dialog is open. */
  switched: boolean;
  onDeleted: () => void;
  onSwitched: () => void;
}) {
  const { worktree, local, github, state, base, merged } = entry;
  const remove = useDeleteWorktree();
  const switchToDefault = useSwitchToDefault();
  const doing = useWorktreeBusy(worktree);
  const busy = !!doing || working || deleted;
  const defaultBranch = defaultBranchOf(entry);
  const switching = doing === "switch" || (working && worktree.isMain);
  const title = local?.title ?? worktree.autoTitle;
  return (
    <li
      className={cn(
        "group flex items-center gap-3 rounded-md px-2 py-1.5",
        !deleted && "hover:bg-bg-hover",
        isDone(entry) && !deleted && "bg-merged-soft/40",
      )}
    >
      <span className="grid size-4 shrink-0 place-items-center">
        {deleted ? (
          <CircleCheck className="size-3.5 text-add" aria-label="Deleted" />
        ) : busy ? (
          <LoaderCircle className="size-3.5 animate-spin text-fg-subtle" aria-label={switching ? "Switching" : "Deleting"} />
        ) : state === "none" ? (
          <GitBranch className="size-3.5 text-fg-faint" aria-label="No pull request" />
        ) : github && state === "open" ? (
          <PullOpen className="size-3.5 text-add" aria-label="Open on GitHub" />
        ) : (
          <LocalStateIcon state={state} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[13px]", deleted ? "text-fg-faint" : "text-fg-muted")}>{title}</span>
        <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
          <span className="truncate">{worktree.branch ?? `detached @ ${worktree.head}`}</span>
          <span>·</span>
          <span className="truncate">{worktree.isMain ? "main worktree" : worktree.name}</span>
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2 text-[11.5px]">
        {deleted ? (
          <span className="text-add">Deleted, the branch stays</span>
        ) : switched && !busy ? (
          <span className="flex items-center gap-1 text-add">
            <CircleCheck className="size-3.5" />
            Switched to {defaultBranch}
          </span>
        ) : (
          <>
            {worktree.dirty && <span className="text-mod">Uncommitted changes</span>}
            {!!worktree.unpushed && !merged && <span className="tabular text-fg-faint">↑{worktree.unpushed} unpushed</span>}
            <StateLabel entry={entry} />
          </>
        )}
      </span>
      <span className="flex min-w-7 shrink-0 justify-end">
        {deleted ? null : canSwitchBack(entry) ? (
          <Tooltip label={`Check out ${defaultBranch} here; ${worktree.branch} stays`}>
            <Button className="-mr-1" disabled={busy} onClick={() => switchToDefault.mutate({ worktree }, { onSuccess: onSwitched })}>
              <GitBranch className="size-3.5" />
              Switch to {defaultBranch}
            </Button>
          </Tooltip>
        ) : (
          !worktree.isMain && (
            <IconButton
              label="Delete worktree (the branch stays)"
              disabled={busy}
              onClick={async () => (await remove.mutate({ worktree, base, merged })) && onDeleted()}
            >
              <Trash2 className="size-3.5" />
            </IconButton>
          )
        )}
      </span>
    </li>
  );
}

const onBase = ({ repo, worktree }: WorktreeEntry) => !!worktree.branch && worktree.branch === repo.defaultBranch?.replace(/^origin\//, "");

/** Which pull request it has and where it stands, in words. */
function StateLabel({ entry }: { entry: WorktreeEntry }) {
  const { local, github, state } = entry;
  const word = state === "merged" ? "merged" : state === "closed" ? "closed" : "open";
  const className = state === "merged" ? "text-merged" : state === "closed" ? "text-del" : "text-fg-subtle";
  if (github) return <span className={className}>#{github.number} {github.draft && state === "open" ? "draft" : word}</span>;
  if (local) return <span className={className}>Local {word}</span>;
  if (state === "merged") return <span className={className}>Merged</span>;
  if (onBase(entry)) return <span className="text-fg-faint">Default branch</span>;
  return <span className="text-fg-faint">No pull request</span>;
}
