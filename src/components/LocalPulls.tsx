import { QueryClientProvider, useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { api } from "../lib/api";
import { motionRow, successors } from "../lib/listMotion";
import { queryClient, useLocalPulls, useSessions, useSetLocalPullClosed, useWorktreeOverview, type WorktreeEntry, type WorktreeState } from "../lib/queries";
import type { LocalPull, Repo, Worktree } from "../types";
import { listOpenedPull, usePullLists } from "../pulls/lib/queries";
import { cn, timeAgo } from "../lib/utils";
import { sortPulls } from "../pulls/lib/lists";
import { Section } from "../pulls/components/Section";
import { pullKey, useStore as usePullsStore } from "../pulls/store";
import { AgentIcon } from "./AgentIcon";
import { Tooltip } from "./ui";
import { PullClosed, PullDraft, PullMerged, PullOpen } from "./PullIcons";

/** How the sidebar's selection names a local pull request; GitHub's are `<owner>/<repo>#<number>`. */
export const localKey = (id: number) => `local:${id}`;

/** The local pull request a selection names, if it names one. */
export const localIdOf = (key: string | null) => (key?.startsWith("local:") ? Number(key.slice(6)) : null);

/**
 * A local pull request listed in the sidebar, with the worktree that has its branch checked out:
 * none while no worktree has it, or while git can't read the repository.
 */
export type LocalItem = Omit<WorktreeEntry, "worktree" | "local"> & { worktree: Worktree | undefined; local: LocalPull };

const NO_LOCALS: LocalPull[] = [];

/** When a local pull request last changed: its title or description, or anything in its worktree. */
const updatedAt = ({ local, worktree }: LocalItem) => Math.max(local.updatedAt, worktree?.updatedAt ?? 0);

/** A repository of a local pull request that isn't among those read (yet). */
const unreadRepo = (path: string): Repo => ({ id: path, name: path.split("/").pop() ?? path, path, defaultBranch: null, worktrees: [], error: null });

/** How long a local pull request moving to GitHub stays listed while the GitHub one is read. */
const MOVE_MS = 20_000;

/** How long one just opened on GitHub reads Draft before it leaves for My pull requests. */
const DRAFT_MS = 700;

/** A local pull request moving to GitHub: "owner/repo#number" of the GitHub one, and whether it's a draft there. */
type Move = { to: string; draft: boolean };

/**
 * Local pull requests moving to GitHub, by id. They stay listed, closed or not, until the GitHub
 * one is (or for `MOVE_MS`), so one row takes over from the other, moving there (`useListMotion`).
 */
const useMoves = create<{ moves: Record<number, Move>; start: (id: number, move: Move) => void }>((set) => ({
  moves: {},
  start: (id, move) => {
    set((s) => ({ moves: { ...s.moves, [id]: move } }));
    setTimeout(() => set((s) => (s.moves[id] === move ? { moves: Object.fromEntries(Object.entries(s.moves).filter(([k]) => Number(k) !== id)) } : s)), MOVE_MS);
  },
}));

/** Whether the local pull request `id` was just opened on GitHub as a draft, and is on its way there. */
export const useMovingAsDraft = (id: number) => useMoves((s) => !!s.moves[id]?.draft);

/**
 * The local pull request `id` became the GitHub one `to` ("owner/repo#number"). It stays listed
 * (reading Draft, if `draft`, for a moment first) until the GitHub one is, fetched by itself, and
 * moves there; the GitHub one opens in its place if it was open.
 */
export async function moveToGithub(id: number, to: string, draft: boolean) {
  useMoves.getState().start(id, { to, draft });
  await listOpenedPull(to, draft ? DRAFT_MS : 0);
  const pulls = usePullsStore.getState();
  if (pulls.selected === localKey(id)) pulls.select(to);
}

/** "owner/repo#number" of a GitHub pull request's URL. */
const keyOfUrl = (url: string) => {
  const [, slug, number] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url) ?? [];
  return slug ? `${slug}#${number}` : undefined;
};

/**
 * The GitHub pull request each local one became, by local id ("owner/repo#number"), and the ones
 * the sidebar lists. Found by its branch and repository among the listed ones, which an agent's
 * `gh pr create` lands in as soon as the lists are read; by the branch's own pull request, which
 * is asked every minute while a local one is open; or as Create on GitHub said (`moveToGithub`).
 * It may be merged already, if after the local one was opened.
 */
function useGithubTargets(entries: WorktreeEntry[]) {
  const lists = usePullLists().data;
  const moves = useMoves((s) => s.moves);
  const listedPulls = useMemo(
    () => (lists ? [...lists.mine, ...lists.reviewRequested, ...lists.involved, ...lists.added, ...(lists.merged ?? [])] : []),
    [lists],
  );
  const branches = new Set(entries.flatMap((e) => (e.local ? [e.local.branch] : [])));
  const candidates = listedPulls.filter((p) => (p.state === "open" || p.state === "merged") && branches.has(p.headRef));
  const slugs = [...new Set(candidates.map((p) => p.repo))].sort();
  // Asked again once another repository is known.
  const ids = [...new Set(entries.map((e) => e.repo.id))].sort();
  const paths = useQueries(
    { queries: slugs.map((slug) => ({ queryKey: ["githubRepoPath", slug, ids], queryFn: () => api.githubRepoPath(slug), staleTime: Infinity })) },
    queryClient,
  );
  const pathOf = new Map(slugs.map((slug, i) => [slug, paths[i]?.data]));
  const targets = new Map<number, string>();
  const merged = new Set<string>();
  for (const e of entries) {
    const local = e.local;
    if (!local) continue;
    const listed = candidates.find(
      (p) =>
        p.headRef === local.branch &&
        [e.repo.id, e.repo.path].includes(pathOf.get(p.repo) ?? "") &&
        // One merged before is an earlier pull request of a branch name used again.
        (p.state === "open" || Date.parse(p.mergedAt ?? "") > local.createdAt),
    );
    const own = e.github?.state === "open" || e.github?.state === "merged" ? keyOfUrl(e.github.url) : undefined;
    const target = (listed && pullKey(listed)) ?? own ?? moves[local.id]?.to;
    if (!target) continue;
    targets.set(local.id, target);
    if (listed ? listed.state === "merged" : !!own && e.github?.state === "merged") merged.add(target);
  }
  return { targets, merged, listed: new Set(listedPulls.map(pullKey)), moves };
}

/**
 * The local pull requests the sidebar lists, in the order chosen there, matching `filter`: the open
 * ones, as the database has them, each with its worktree when one has its branch checked out. Once the
 * branch's pull request on GitHub is listed among the GitHub ones, the local one isn't (and is
 * closed, `useAdoptGithubPulls`); one moving there stays until then.
 */
export function useLocalItems(filter = "") {
  const { loading, entries, repos } = useWorktreeOverview();
  const locals = useLocalPulls().data ?? NO_LOCALS;
  const { targets, merged, listed, moves } = useGithubTargets(entries);
  const sort = usePullsStore((s) => s.sort);
  const items = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = locals
      .map((local): LocalItem => {
        const entry = entries.find((e) => e.local?.id === local.id);
        if (entry) return { ...entry, local };
        const repo = repos.find((r) => r.id === local.repo) ?? unreadRepo(local.repo);
        return { repo, worktree: undefined, local, github: undefined, base: null, merged: false, state: local.closed ? "closed" : "open" };
      })
      .filter((e) => {
        const target = targets.get(e.local.id);
        return !(target && listed.has(target)) && (!e.local.closed || e.local.id in moves);
      })
      .filter((e) => {
        const text = `${e.local.title} ${e.local.branch} ${e.repo.name}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
      // One moving to GitHub is closed already, but not as far as anyone can tell.
      .map((e) => (e.local.closed && e.state === "closed" ? { ...e, state: "open" as const } : e));
    return sortPulls(shown, sort, (e) => ({ repo: e.repo.name, created: e.local.createdAt, updated: updatedAt(e) }));
  }, [locals, entries, repos, filter, targets, listed, moves, sort]);
  return { loading, items, entries, targets, merged, listed };
}

/**
 * A local pull request's branch got a pull request on GitHub: it's listed with the GitHub ones from
 * then on, and the local one is closed, so it stays out of the local ones whatever becomes of the
 * GitHub one. One the lists don't have yet is added to them, and stays listed here until they do.
 * If the local one was open, the GitHub one opens in its place.
 */
function useAdoptGithubPulls(entries: WorktreeEntry[], targets: Map<number, string>, merged: Set<string>, listed: Set<string>) {
  const { mutate: close } = useSetLocalPullClosed();
  const adopted = entries.flatMap((e) => {
    const target = e.local && !e.local.closed ? targets.get(e.local.id) : undefined;
    return target ? [`${e.local!.id}:${target}:${listed.has(target) ? 1 : 0}`] : [];
  });
  const key = adopted.join(" ");
  const handled = useRef(new Set<string>());
  useEffect(() => {
    for (const item of key.split(" ").filter(Boolean)) {
      if (handled.current.has(item)) continue;
      handled.current.add(item);
      const [id, to, isListed] = [Number(item.slice(0, item.indexOf(":"))), item.slice(item.indexOf(":") + 1, -2), item.endsWith(":1")];
      // Create on GitHub moves it itself.
      if (id in useMoves.getState().moves) continue;
      close({ id, closed: true });
      // A merged one is listed under Merged once the lists are read again.
      if (!isListed && !merged.has(to)) void moveToGithub(id, to, false);
      else if (usePullsStore.getState().selected === localKey(id)) usePullsStore.getState().select(to);
    }
  }, [key, close, merged]);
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
  const { loading, items, entries, targets, merged, listed } = useLocalItems(filter);
  useAdoptGithubPulls(entries, targets, merged, listed);
  // A local row that leaves for its GitHub pull request, once that's listed, moves to its row.
  successors.clear();
  for (const [id, to] of targets) if (listed.has(to)) successors.set(localKey(id), to);
  if (loading) return null;
  return (
    <Section id="local" title="Local" count={items.length} unread={false} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)}>
      {items.map((item) => (
        <LocalRow key={item.local.id} item={item} selected={selected === localKey(item.local.id)} onSelect={() => select(localKey(item.local.id))} />
      ))}
    </Section>
  );
}

function LocalRow({ item, selected, onSelect }: { item: LocalItem; selected: boolean; onSelect: () => void }) {
  const { local, repo, worktree, state } = item;
  // Only running sessions, as on a worktree's row; the branch row lists the rest.
  const agents = [...new Set(useSessions(worktree).filter((s) => s.running).map((s) => s.agent))];
  const draft = useMovingAsDraft(local.id);
  const sort = usePullsStore((s) => s.sort);
  return (
    <button
      type="button"
      data-pull={localKey(local.id)}
      {...motionRow(localKey(local.id))}
      onClick={onSelect}
      className={cn(
        "relative mb-px flex w-full flex-col gap-1 rounded-lg py-2 pr-2 pl-7 text-left",
        selected ? "bg-bg-active ring-1 ring-border ring-inset" : "hover:bg-bg-hover",
        state !== "open" && "opacity-60",
      )}
    >
      <span className="absolute top-2.5 left-2">
        {draft ? <PullDraft size={14} className="text-fg-subtle" aria-label="Draft pull request" /> : <LocalStateIcon state={state} />}
      </span>
      <span className="line-clamp-2 pr-4 text-[13px] leading-[18px] text-fg-muted">{local.title}</span>
      <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
        {local.authorName && <AgentIcon name={local.authorName} className="size-3.5 shrink-0" />}
        <span className="truncate">
          {repo.name} · {local.branch}
        </span>
        <span>·</span>
        <span className="shrink-0">{timeAgo(sort === "created" ? local.createdAt : updatedAt(item))}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {worktree?.dirty && (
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
  if (state === "merged") return <PullMerged size={size} className="text-merged" aria-label="Merged" />;
  if (state === "closed") return <PullClosed size={size} className="text-del" aria-label="Closed" />;
  return <PullOpen size={size} className="text-accent" aria-label="Open local pull request" />;
}
