import { QueryClientProvider } from "@tanstack/react-query";
import { GitMerge, GitPullRequest, GitPullRequestClosed } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { queryClient, useSessions, useSetLocalPullClosed, useWorktreeOverview, type WorktreeEntry, type WorktreeState } from "../lib/queries";
import { cn, timeAgo } from "../lib/utils";
import { Section } from "../pulls/components/Sidebar";
import { useStore as usePullsStore } from "../pulls/store";
import { AgentIcon } from "./AgentIcon";
import { Tooltip } from "./ui";

/** How the sidebar's selection names a local pull request; GitHub's are `<owner>/<repo>#<number>`. */
export const localKey = (id: number) => `local:${id}`;

/** The local pull request a selection names, if it names one. */
export const localIdOf = (key: string | null) => (key?.startsWith("local:") ? Number(key.slice(6)) : null);

/** A local pull request listed in the sidebar: one open for a branch that a worktree has checked out. */
export type LocalItem = WorktreeEntry & { local: NonNullable<WorktreeEntry["local"]> };

/**
 * The local pull requests the sidebar lists, newest first, matching `filter`: open ones whose
 * branch is checked out in a worktree. Once the branch has a pull request on GitHub, that one is
 * listed instead, among the GitHub ones, and the local one is closed (`useAdoptGithubPulls`).
 */
export function useLocalItems(filter = "") {
  const { loading, entries } = useWorktreeOverview();
  const items = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return entries
      .filter((e): e is LocalItem => !!e.local && !e.local.closed && !e.github)
      .filter((e) => {
        const text = `${e.local.title} ${e.local.branch} ${e.repo.name}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
      .sort((a, b) => b.local.createdAt - a.local.createdAt);
  }, [entries, filter]);
  return { loading, items, entries };
}

/**
 * A local pull request's branch got a pull request on GitHub: it's listed with the GitHub ones from
 * then on, and the local one is closed, so it stays out of the local ones whatever becomes of the
 * GitHub one.
 */
function useAdoptGithubPulls(entries: WorktreeEntry[]) {
  const add = usePullsStore((s) => s.add);
  const { mutate: close } = useSetLocalPullClosed();
  const adopted = entries.flatMap((e) => {
    const slug = e.local && !e.local.closed && e.github?.state === "open" ? /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(e.github.url)?.[1] : undefined;
    return slug ? [`${e.local!.id}:${slug}#${e.github!.number}`] : [];
  });
  const key = adopted.join(" ");
  useEffect(() => {
    const added = usePullsStore.getState().added;
    for (const item of key.split(" ").filter(Boolean)) {
      const [id, pull] = [Number(item.slice(0, item.indexOf(":"))), item.slice(item.indexOf(":") + 1)];
      if (!added.includes(pull)) add(pull);
      close({ id, closed: true });
    }
  }, [key, add, close]);
}

/** The sidebar's first section: pull requests agents opened on this computer. */
export function LocalPullsSection() {
  return (
    <QueryClientProvider client={queryClient}>
      <Local />
    </QueryClientProvider>
  );
}

function Local() {
  const [collapsed, setCollapsed] = useState(false);
  const filter = usePullsStore((s) => s.filter);
  const selected = usePullsStore((s) => s.selected);
  const select = usePullsStore((s) => s.select);
  const { loading, items, entries } = useLocalItems(filter);
  useAdoptGithubPulls(entries);
  if (loading) return null;
  return (
    <Section title="Local" count={items.length} unread={false} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)}>
      {items.length === 0 ? (
        <p className="px-2 pb-1 text-[12px] text-fg-faint">
          {filter ? (
            "No matches"
          ) : (
            <>
              Agents open them with <code className="font-mono text-[11px]">piccolo pr create</code>
            </>
          )}
        </p>
      ) : (
        items.map((item) => (
          <LocalRow key={item.local.id} item={item} selected={selected === localKey(item.local.id)} onSelect={() => select(localKey(item.local.id))} />
        ))
      )}
    </Section>
  );
}

function LocalRow({ item, selected, onSelect }: { item: LocalItem; selected: boolean; onSelect: () => void }) {
  const { local, repo, worktree, state } = item;
  // Only running sessions, as on a worktree's row; the branch row lists the rest.
  const agents = [...new Set(useSessions(worktree).filter((s) => s.running).map((s) => s.agent))];
  return (
    <button
      type="button"
      data-pull={localKey(local.id)}
      onClick={onSelect}
      className={cn(
        "relative mb-px flex w-full flex-col gap-1 rounded-lg py-2 pr-2 pl-7 text-left",
        selected ? "bg-bg-active ring-1 ring-border ring-inset" : "hover:bg-bg-hover",
        state !== "open" && "opacity-60",
      )}
    >
      <span className="absolute top-2.5 left-2">
        <LocalStateIcon state={state} />
      </span>
      <span className="line-clamp-2 pr-4 text-[13px] leading-[18px] text-fg-muted">{local.title}</span>
      <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
        {local.authorName && <AgentIcon name={local.authorName} className="size-3.5 shrink-0" />}
        <span className="truncate">
          {repo.name} · {local.branch}
        </span>
        <span>·</span>
        <span className="shrink-0">{timeAgo(local.createdAt)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {worktree.dirty && (
            <Tooltip label="Uncommitted changes">
              <span className="size-1.5 rounded-full bg-mod" />
            </Tooltip>
          )}
          {agents.map((agent) => (
            <AgentIcon key={agent} name={agent} className="size-3 shrink-0" />
          ))}
        </span>
      </span>
    </button>
  );
}

/** A local pull request's state: open in the accent color, so it reads apart from GitHub's green. */
export function LocalStateIcon({ state, size = 14 }: { state: WorktreeState; size?: number }) {
  if (state === "merged") return <GitMerge size={size} className="text-merged" aria-label="Merged" />;
  if (state === "closed") return <GitPullRequestClosed size={size} className="text-del" aria-label="Closed" />;
  return <GitPullRequest size={size} className="text-accent" aria-label="Open local pull request" />;
}
