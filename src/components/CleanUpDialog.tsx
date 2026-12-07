import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, FolderGit2, GitBranch, GitPullRequest, LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, confirmAction, isTauri, onCleanUpWorktrees, showError } from "../lib/api";
import { keys, useAddRepo, useDeleteWorktree, useWorktreeBusy, useWorktreeOverview, type WorktreeEntry } from "../lib/queries";
import { cn } from "../lib/utils";
import { LocalStateIcon } from "./LocalPulls";
import { Button, IconButton, Tooltip } from "./ui";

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

/** Done: its pull request was merged or closed. Not the main worktree, which is the repository itself. */
const isDone = (e: WorktreeEntry) => !e.worktree.isMain && (e.state === "merged" || e.state === "closed");

function Content() {
  const { loading, entries } = useWorktreeOverview();
  const client = useQueryClient();
  const addRepo = useAddRepo();
  // Uncommitted changes would be lost: those are deleted one by one, which asks.
  const done = entries.filter((e) => isDone(e) && !e.worktree.dirty);
  const [deleting, setDeleting] = useState<string[]>([]);

  const deleteDone = async () => {
    const names = done.map((e) => `• ${e.local?.title ?? e.worktree.autoTitle} (${e.worktree.name})`);
    const ok = await confirmAction(
      `Delete ${done.length} ${done.length === 1 ? "worktree" : "worktrees"}?`,
      `Their pull requests are merged or closed. The folders go; the branches stay.\n\n${names.join("\n")}`,
      "Delete",
    );
    if (!ok) return;
    setDeleting(done.map((e) => e.worktree.id));
    try {
      for (const e of done) await api.removeWorktree(e.worktree.repoId, e.worktree.path, false);
    } catch (error) {
      await showError("Couldn't delete every worktree", String(error));
    } finally {
      await client.invalidateQueries({ queryKey: keys.repos });
      setDeleting([]);
    }
  };

  const repos = [...new Map(entries.map((e) => [e.repo.id, e.repo])).values()];
  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border-subtle pr-2 pl-4">
        <Dialog.Title className="text-[13px] font-medium">Clean Up Worktrees</Dialog.Title>
        <span className="text-[12px] text-fg-faint">
          {entries.length} {entries.length === 1 ? "worktree" : "worktrees"}
        </span>
        <Button variant="primary" className="ml-auto" disabled={done.length === 0 || deleting.length > 0} onClick={deleteDone}>
          <Trash2 className="size-3.5" />
          {done.length === 0 ? "Nothing merged or closed" : `Delete ${done.length} merged or closed`}
        </Button>
        <Dialog.Close aria-label="Close" className="grid size-7 place-items-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg">
          <X className="size-4" />
        </Dialog.Close>
      </header>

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
                {entries
                  .filter((e) => e.repo.id === repo.id)
                  .map((e) => (
                    <Row key={e.worktree.id} entry={e} deleting={deleting.includes(e.worktree.id)} />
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

function Row({ entry, deleting }: { entry: WorktreeEntry; deleting: boolean }) {
  const { worktree, local, github, state, base, merged } = entry;
  const remove = useDeleteWorktree();
  const busy = useWorktreeBusy(worktree) === "delete" || deleting;
  const title = local?.title ?? worktree.autoTitle;
  return (
    <li className={cn("group flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-bg-hover", isDone(entry) && "bg-merged-soft/40")}>
      <span className="grid size-4 shrink-0 place-items-center">
        {busy ? (
          <LoaderCircle className="size-3.5 animate-spin text-fg-subtle" aria-label="Deleting" />
        ) : state === "none" ? (
          <GitBranch className="size-3.5 text-fg-faint" aria-label="No pull request" />
        ) : github && state === "open" ? (
          <GitPullRequest className="size-3.5 text-add" aria-label="Open on GitHub" />
        ) : (
          <LocalStateIcon state={state} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-fg-muted">{title}</span>
        <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
          <span className="truncate">{worktree.branch ?? `detached @ ${worktree.head}`}</span>
          <span>·</span>
          <span className="truncate">{worktree.isMain ? "main worktree" : worktree.name}</span>
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2 text-[11.5px]">
        {worktree.dirty && <span className="text-mod">Uncommitted changes</span>}
        {!!worktree.unpushed && !merged && <span className="tabular text-fg-faint">↑{worktree.unpushed} unpushed</span>}
        <StateLabel entry={entry} />
      </span>
      <span className="w-7 shrink-0">
        {!worktree.isMain && (
          <IconButton
            label="Delete worktree (the branch stays)"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            disabled={busy}
            onClick={() => remove.mutate({ worktree, base, merged })}
          >
            <Trash2 className="size-3.5" />
          </IconButton>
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
