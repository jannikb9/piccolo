import { focusManager, keepPreviousData, QueryClient, useMutation, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { budgetLeft, githubJobLog, githubMergeAsync, githubMutation, githubRerun, githubRest, onRefresh, onWindowFocusChanged, type MergeAsyncResult } from "./api";
import { readFailures } from "./failures";
import { addedElsewhere } from "./lists";
import { stackBelow } from "./stacks";
import { expectChange, expired, noteRead, pulseDelay, useWatch, watched, type Expectation } from "./watch";
import type { MergeMessage } from "./mergeMessage";
import { pullKey, useStore } from "../store";
import type { Check, Comment, Label, MergeMethod, RepoLabel, PullDetail, PullLists, PullSummary, ReactionContent, Reference } from "../types";
import {
  fetchCommitFiles,
  fetchPullCommits,
  fetchPullDetail,
  fetchPullFiles,
  fetchPullLists,
  fetchPullPulse,
  fetchPullSummaries,
  fetchReferences,
  fetchRepoLabels,
  fetchSearchOwners,
  searchPulls,
} from "./github";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      // Little polls: GitHub's rate limit is shared with everything using the account. Coming back
      // to Piccolo refreshes the lists, if they're older than half a minute, and ⌥⌘R everything at
      // once. Only the open pull request is watched: see `usePullDetail`.
      refetchOnWindowFocus: true,
    },
  },
});

// Tauri's window focus, not the document's visibility, says whether the app is in front.
focusManager.setEventListener((setFocused) => onWindowFocusChanged((focused) => setFocused(focused)));

export const keys = {
  lists: ["lists"] as const,
  detail: (repo: string, number: number) => ["detail", repo, number] as const,
  pulse: (repo: string, number: number) => ["pulse", repo, number] as const,
};

export const LISTS_CACHE = "piccolo.pulls.lists";

/** The lists as last fetched, so the app opens with them while it asks GitHub again. */
function cachedLists(): { data: PullLists; at: number } | undefined {
  try {
    const cached = JSON.parse(localStorage.getItem(LISTS_CACHE) ?? "null");
    // Lists cached before pull requests could be added have none.
    return cached?.data?.mine ? { ...cached, data: { added: [], merged: [], ...cached.data } } : undefined;
  } catch {
    return undefined;
  }
}

async function fetchAndCacheLists(): Promise<PullLists> {
  const fetched = withJustMerged(await fetchPullLists(useStore.getState().added));
  const elsewhere = addedElsewhere(fetched);
  for (const key of elsewhere) useStore.getState().remove(key);
  const data = { ...fetched, added: fetched.added.filter((p) => !elsewhere.includes(pullKey(p))) };
  try {
    localStorage.setItem(LISTS_CACHE, JSON.stringify({ data, at: Date.now() }));
  } catch {
    // Without storage the app just opens empty next time.
  }
  return data;
}

/** The sidebar's lists. With this module's client, so the local pull requests (which have their own) can read them too. */
export function usePullLists() {
  return useQuery(
    {
      queryKey: keys.lists,
      queryFn: fetchAndCacheLists,
      initialData: () => cachedLists()?.data,
      initialDataUpdatedAt: () => cachedLists()?.at,
    },
    queryClient,
  );
}

/** Reads the pull request whole, notes what it says about how soon to look again, and shows its CI in the lists. */
async function readDetail(repo: string, number: number): Promise<PullDetail> {
  const pull = noteRead(pullKey({ repo, number }), await fetchPullDetail(repo, number));
  // It was just read: its pulse isn't taken again until the next one is due.
  queryClient.setQueryData(keys.pulse(repo, number), pull.pulse);
  showChecksInLists(pull);
  return pull;
}

/**
 * How often one pulse has the pull request read again. Once is the rule; GitHub's servers can lag
 * behind each other for a moment, so it's read again a second time, and then taken for a pulse
 * that what's read doesn't match, not to read it for every pulse.
 */
const READS_PER_PULSE = 2;
const readFor = new Map<string, { pulse: string; times: number }>();

/**
 * Takes the pull request's pulse, and has it read whole again if that isn't the one of what's
 * shown, or if a change that was waited for never showed.
 */
async function readPulse(repo: string, number: number): Promise<string | null> {
  const pulse = await fetchPullPulse(repo, number);
  const key = pullKey({ repo, number });
  const detail = keys.detail(repo, number);
  const shown = queryClient.getQueryData<PullDetail>(detail);
  const gaveUp = expired(key);
  if (!shown || pulse === null || queryClient.isFetching({ queryKey: detail })) return pulse;
  const before = readFor.get(key);
  const times = before?.pulse === pulse ? before.times : 0;
  if (gaveUp || (pulse !== shown.pulse && times < READS_PER_PULSE)) {
    readFor.set(key, { pulse, times: times + 1 });
    void queryClient.refetchQueries({ queryKey: detail });
  }
  return pulse;
}

/** Whether Piccolo is in front; re-renders when that changes. */
function useFocused() {
  return useSyncExternalStore(
    (changed) => focusManager.subscribe(changed),
    () => focusManager.isFocused(),
  );
}

/** How fresh the pull request shown is, for its header to say. */
export type Freshness = {
  /** What GitHub is doing that doesn't show yet ("Updating the branch"): what's shown is outdated until it does. */
  waiting: string | null;
  /** Whether it's being read again. */
  fetching: boolean;
  /** Why it couldn't be read again, or its pulse taken: what's shown may be outdated. */
  error: string | null;
  /** When it was last as GitHub had it, in epoch ms; 0 before it was read. */
  checkedAt: number;
  /** How much of GitHub's allowance is left: with "low" it's checked less often, with "out" not at all. */
  budget: "ok" | "low" | "out";
  /** Reads it again now. */
  refresh: () => void;
};

/**
 * The pull request that's open, and how fresh it is. GitHub can't tell Piccolo when it changes, so
 * Piccolo takes its pulse, and reads it again when that changed: every 30 seconds in front, every
 * 10 while a check runs, every few seconds while a change someone made or a push is yet to show,
 * and far less while Piccolo is behind (see `pulseDelay`). Coming back to Piccolo takes it at once.
 */
export function usePullDetail(repo: string | null, number: number | null): { detail: UseQueryResult<PullDetail>; freshness: Freshness } {
  const key = pullKey({ repo: repo ?? "", number: number ?? 0 });
  const detail = useQuery({
    queryKey: keys.detail(repo ?? "", number ?? 0),
    queryFn: () => readDetail(repo!, number!),
    enabled: !!repo && !!number,
    // Coming back takes its pulse instead.
    refetchOnWindowFocus: false,
  });
  // How long until the next pulse is worked out again when either changes, and after every pulse.
  const focused = useFocused();
  const expecting: Expectation | undefined = useWatch((s) => s.expecting[key]);
  const pulse = useQuery({
    queryKey: keys.pulse(repo ?? "", number ?? 0),
    queryFn: () => readPulse(repo!, number!),
    enabled: detail.data?.state === "open",
    staleTime: 5_000,
    refetchOnMount: false,
    refetchInterval: () => {
      const shown = queryClient.getQueryData<PullDetail>(keys.detail(repo ?? "", number ?? 0));
      return shown ? pulseDelay(watched(key, shown, focused)) : false;
    },
    refetchIntervalInBackground: true,
    retry: false,
  });
  const failed = (detail.data && detail.error) || pulse.error;
  return {
    detail,
    freshness: {
      waiting: expecting?.what ?? null,
      fetching: detail.isRefetching,
      error: failed ? (failed.message ?? String(failed)) : null,
      checkedAt: Math.max(detail.dataUpdatedAt, pulse.dataUpdatedAt),
      budget: budgetLeft(),
      refresh: () => void detail.refetch(),
    },
  };
}

/** How long a pull request seen merged is listed so while GitHub's search doesn't know. */
const JUST_MERGED_MS = 10 * 60_000;

/** Pull requests seen merged, by id, as the Merged section lists them (or null, not the viewer's), and since when. */
const justMerged = new Map<string, { pull: PullSummary | null; at: number }>();

/** `lists` with the pull requests seen merged out of the open ones, and the viewer's in Merged, till the search has them there. */
function withJustMerged(lists: PullLists): PullLists {
  for (const [id, { pull, at }] of justMerged) {
    const searched = lists.merged.some((p) => p.id === id);
    const stale = (["mine", "reviewRequested", "involved"] as const).some((s) => lists[s].some((p) => p.id === id));
    if ((pull ? searched : !stale) || Date.now() - at > JUST_MERGED_MS) justMerged.delete(id);
  }
  if (justMerged.size === 0) return lists;
  const gone = (p: PullSummary) => !justMerged.has(p.id);
  const extra = [...justMerged.values()].flatMap(({ pull }) => (pull && !lists.merged.some((p) => p.id === pull.id) ? [pull] : []));
  return {
    ...lists,
    mine: lists.mine.filter(gone),
    reviewRequested: lists.reviewRequested.filter(gone),
    involved: lists.involved.filter(gone),
    merged: [...extra, ...lists.merged],
  };
}

/** How long a pull request seen merged reads Merged where it's listed, before it leaves that list. */
const MERGED_HOLD_MS = 500;

/**
 * `pull` was merged: its row reads Merged for a moment, then it leaves the open lists, and one of
 * the viewer's is listed under Merged (moving there), though GitHub's search knows only a little later.
 */
function showMergedInLists(pull: PullDetail) {
  const lists = queryClient.getQueryData<PullLists>(keys.lists);
  if (!lists || justMerged.has(pull.id) || lists.merged.some((p) => p.id === pull.id)) return;
  const sections = ["mine", "reviewRequested", "involved", "added"] as const;
  // Listed open: merged since the lists were read (not one added by hand that was merged long ago).
  const listed = sections.flatMap((s) => lists[s]).find((p) => p.id === pull.id && p.state === "open");
  if (!listed) return;
  const merged: PullSummary = { ...listed, state: "merged", mergedAt: new Date().toISOString() };
  const updated = { ...lists };
  for (const s of sections) updated[s] = lists[s].map((p) => (p.id === pull.id ? merged : p));
  // The rest of the lists is as old as it was: coming back to Piccolo still refreshes them.
  const setLists = (data: PullLists) => queryClient.setQueryData(keys.lists, data, { updatedAt: queryClient.getQueryState(keys.lists)?.dataUpdatedAt });
  setLists(updated);
  setTimeout(() => {
    const now = queryClient.getQueryData<PullLists>(keys.lists);
    if (!now) return;
    justMerged.set(pull.id, { pull: listed.reasons.includes("author") ? merged : null, at: Date.now() });
    setLists(withJustMerged(now));
  }, MERGED_HOLD_MS);
}

/** The sidebar row of `pull` with its CI as just read, so it needn't search again to show it. */
function showChecksInLists(pull: PullDetail) {
  if (pull.state === "merged") showMergedInLists(pull);
  const lists = queryClient.getQueryData<PullLists>(keys.lists);
  const sections = ["mine", "reviewRequested", "involved", "added"] as const;
  const changed = (p: PullSummary) => p.id === pull.id && p.checks !== pull.checkState;
  if (!lists || !sections.some((s) => lists[s].some(changed))) return;
  const updated = { ...lists };
  for (const s of sections) updated[s] = lists[s].map((p) => (changed(p) ? { ...p, checks: pull.checkState } : p));
  // The rest of the lists is as old as it was: coming back to Piccolo still refreshes them.
  queryClient.setQueryData(keys.lists, updated, { updatedAt: queryClient.getQueryState(keys.lists)?.dataUpdatedAt });
}


/** Adds a pull request to the sidebar, listed at once with what the search found. */
export async function addPull(pull: PullSummary) {
  useStore.getState().add(pullKey(pull));
  // A fetch already under way doesn't know it yet.
  await queryClient.cancelQueries({ queryKey: keys.lists });
  queryClient.setQueryData<PullLists>(keys.lists, (l) => l && { ...l, added: [pull, ...l.added.filter((p) => p.id !== pull.id)] });
}

/** Adds a pull request by "owner/repo#number" and reads the lists again, to list it. */
export function addPullByKey(key: string) {
  useStore.getState().add(key);
  return queryClient.invalidateQueries({ queryKey: keys.lists });
}

/**
 * Lists a pull request just opened (by "owner/repo#number") with the viewer's, fetched by itself:
 * GitHub's search finds it only a little later. Its page is read meanwhile, so it opens filled in.
 * Not listed before `notBefore` ms.
 */
export async function listOpenedPull(key: string, notBefore = 0) {
  const [repo, number] = key.split("#");
  const viewer = queryClient.getQueryData<PullLists>(keys.lists)?.viewer;
  void queryClient.prefetchQuery({ queryKey: keys.detail(repo, Number(number)), queryFn: () => readDetail(repo, Number(number)) });
  const [[pull]] = await Promise.all([
    viewer ? fetchPullSummaries([key], viewer).catch(() => []) : [],
    new Promise((done) => setTimeout(done, notBefore)),
  ]);
  return pull ? addPull(pull) : addPullByKey(key);
}

/** Takes a pull request added by hand off the sidebar. */
export async function removePull(key: string) {
  useStore.getState().remove(key);
  await queryClient.cancelQueries({ queryKey: keys.lists });
  queryClient.setQueryData<PullLists>(keys.lists, (l) => l && { ...l, added: l.added.filter((p) => pullKey(p) !== key) });
}

/** Pull requests for what was typed in "Add a pull request". */
export function useFindPulls(input: string) {
  const lists = usePullLists();
  const owners = useQuery({ queryKey: ["owners"], queryFn: fetchSearchOwners, staleTime: 60 * 60_000 });
  const repos = lists.data ? [...new Set([...lists.data.mine, ...lists.data.reviewRequested, ...lists.data.involved, ...lists.data.added].map((p) => p.repo))] : [];
  return useQuery({
    queryKey: ["find", input],
    queryFn: () => searchPulls(input, { ...owners.data!, repos }),
    enabled: !!input && !!owners.data,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * What the log of a failed GitHub Actions job says went wrong. A finished job's log doesn't
 * change, and a job run again is a new job; only what was read from the log is kept.
 */
export function useJobFailures(repo: string, job: number) {
  return useQuery(failuresQuery(repo, job));
}

/** What the logs of several failed jobs say, in their order. */
export function useJobsFailures(repo: string, jobs: number[]) {
  return useQueries({ queries: jobs.map((job) => failuresQuery(repo, job)) });
}

const failuresQuery = (repo: string, job: number) => ({
  queryKey: ["failures", repo, job],
  queryFn: async () => readFailures(await githubJobLog(repo, job)),
  staleTime: Infinity,
});

/** A pull request's commits, fetched again when it's pushed to. */
export function usePullCommits(pull: PullDetail, enabled = true) {
  return useQuery({
    queryKey: ["commits", pull.repo, pull.number, pull.headCommit?.oid],
    queryFn: () => fetchPullCommits(pull.repo, pull.number),
    staleTime: Infinity,
    enabled,
  });
}

/** What the pull request changes, or one of its commits (`commit`). A commit's changes never change. */
export function usePullFiles(pull: PullDetail, commit: string | null) {
  return useQuery({
    queryKey: commit ? ["commit-files", pull.repo, commit] : ["files", pull.repo, pull.number, pull.headCommit?.oid],
    queryFn: () => (commit ? fetchCommitFiles(pull.repo, commit) : fetchPullFiles(pull.repo, pull.number, pull.changedFiles)),
    staleTime: Infinity,
  });
}

/**
 * The references asked for in the same moment (all of a description's) are fetched together: one
 * query, not one each.
 */
let batch: { keys: Set<string>; result: Promise<Map<string, Reference>> } | null = null;

function fetchReference(key: string): Promise<Reference | null> {
  if (!batch) {
    const keys = new Set<string>();
    const result = new Promise<Map<string, Reference>>((resolve, reject) =>
      setTimeout(() => {
        batch = null;
        fetchReferences([...keys]).then(resolve, reject);
      }, 10),
    );
    batch = { keys, result };
  }
  batch.keys.add(key);
  return batch.result.then((found) => found.get(key) ?? null);
}

/** A pull request or issue a comment links to, by "owner/repo#number"; null if it can't be seen. */
export function useReference(key: string) {
  return useQuery({ queryKey: ["reference", key], queryFn: () => fetchReference(key), staleTime: 5 * 60_000 });
}

/** "Refresh Pull Requests" in the menu fetches everything again. */
export function useRefreshFromMenu() {
  useEffect(() => onRefresh(() => queryClient.invalidateQueries()), []);
}

// Version 2 has how often each label is used.
const LABELS_CACHE = "piccolo.pulls.labels.2";
const DAY = 24 * 60 * 60_000;

type CachedLabels = Record<string, { labels: RepoLabel[]; at: number }>;

function cachedLabels(): CachedLabels {
  try {
    return JSON.parse(localStorage.getItem(LABELS_CACHE) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

async function fetchAndCacheLabels(repo: string): Promise<RepoLabel[]> {
  const labels = await fetchRepoLabels(repo);
  try {
    localStorage.setItem(LABELS_CACHE, JSON.stringify({ ...cachedLabels(), [repo]: { labels, at: Date.now() } }));
  } catch {
    // Without storage they're fetched again next launch.
  }
  return labels;
}

/**
 * A repository's labels, kept across launches as they rarely change: shown at once, and fetched
 * again in the background once a day, or when the pull request has one they don't (`applied`),
 * which means one was added since.
 */
export function useRepoLabels(repo: string, applied: Label[], enabled: boolean) {
  return useQuery({
    queryKey: ["labels", repo],
    queryFn: () => fetchAndCacheLabels(repo),
    enabled,
    initialData: () => cachedLabels()[repo]?.labels,
    initialDataUpdatedAt: () => cachedLabels()[repo]?.at,
    staleTime: (query) => (applied.some((l) => l.id && !query.state.data?.some((known) => known.id === l.id)) ? 0 : DAY),
  });
}

/**
 * Changes a pull request on GitHub, showing the change at once: `apply` edits what's shown, which
 * goes back if GitHub refuses. With `confirmed` it's shown only once GitHub made it, for a button that
 * shows its progress itself and would be gone at once. The pull request and the lists are fetched
 * again either way. GitHub may take a while to show a change it accepted: `expect` says when it
 * does (and what GitHub is doing meanwhile, for the header), and until then the change stays as
 * `apply` shows it, with GitHub asked every few seconds.
 */
function useChange<V>(
  pull: PullDetail,
  send: (vars: V) => Promise<void>,
  apply: (pull: PullDetail, vars: V) => PullDetail,
  {
    confirmed = false,
    expect,
  }: {
    confirmed?: boolean;
    /** `before` is the pull request as it was when the change was asked for. */
    expect?: (vars: V, before: PullDetail) => { what?: string; settled: Expectation["settled"] } | null;
  } = {},
) {
  const key = keys.detail(pull.repo, pull.number);
  return useMutation({
    mutationFn: send,
    onMutate: async (vars: V) => {
      if (confirmed) return { before: queryClient.getQueryData<PullDetail>(key) };
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<PullDetail>(key);
      if (before) queryClient.setQueryData(key, apply(before, vars));
      return { before };
    },
    onSuccess: (_done, vars, context) => {
      if (confirmed) queryClient.setQueryData<PullDetail>(key, (p) => p && apply(p, vars));
      const expected = expect?.(vars, context.before ?? pull);
      if (expected) expectChange(pullKey(pull), { ...expected, hold: (p) => apply(p, vars) });
    },
    onError: (_error, _vars, context) => {
      if (!confirmed && context?.before) queryClient.setQueryData(key, context.before);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: keys.lists });
    },
  });
}

/** Assigns the signed-in user to the pull request (`assign`), or unassigns them. */
export function useAssignSelf(pull: PullDetail) {
  return useChange(
    pull,
    (assign: boolean) => githubMutation(assign ? "assign" : "unassign", { id: pull.id, users: [pull.viewer.id] }),
    (p, assign) => ({
      ...p,
      assignees: assign
        ? [...p.assignees.filter((a) => a.id !== p.viewer.id), { ...p.viewer, isBot: false }]
        : p.assignees.filter((a) => a.id !== p.viewer.id),
    }),
  );
}

/** Adds `label` to the pull request (`add`), or removes it. */
export function useToggleLabel(pull: PullDetail) {
  return useChange(
    pull,
    ({ label, add }: { label: Required<Label>; add: boolean }) => githubMutation(add ? "addLabels" : "removeLabels", { id: pull.id, labels: [label.id] }),
    (p, { label, add }) => ({
      ...p,
      labels: add ? [...p.labels.filter((l) => l.id !== label.id), label].sort((a, b) => a.name.localeCompare(b.name)) : p.labels.filter((l) => l.id !== label.id),
    }),
  );
}

/**
 * Changes the pull request's title and/or description on GitHub. Until GitHub renders the new
 * description, it's shown from its Markdown (`bodyHtml` is emptied).
 */
export function useEditPull(pull: PullDetail) {
  return useChange(
    pull,
    (edit: { title?: string; body?: string }) => githubMutation("editPull", { id: pull.id, ...edit }),
    (p, edit) => ({
      ...p,
      ...(edit.title !== undefined && { title: edit.title }),
      ...(edit.body !== undefined && { body: edit.body, bodyHtml: "" }),
    }),
  );
}

/** What can be done to a pull request from its header. */
export type PullAction = "markReady" | "convertToDraft" | "close" | "reopen" | "updateMerge" | "updateRebase";

export function usePullAction(pull: PullDetail) {
  return useChange(
    pull,
    (action: PullAction) =>
      action === "updateMerge" || action === "updateRebase"
        ? githubMutation("updateBranch", { id: pull.id, method: action === "updateRebase" ? "REBASE" : "MERGE" })
        : githubMutation(action, { id: pull.id }),
    (p, action) => ({
      ...p,
      draft: action === "markReady" ? false : action === "convertToDraft" ? true : p.draft,
      state: action === "close" ? "closed" : action === "reopen" ? "open" : p.state,
      canUpdateBranch: action === "updateMerge" || action === "updateRebase" ? false : p.canUpdateBranch,
    }),
    {
      confirmed: true,
      expect: (action, before) => {
        // GitHub updates the branch in the background: its new commit, and then its checks, show seconds later.
        if (action === "updateMerge" || action === "updateRebase")
          return { what: "Updating the branch", settled: (p) => p.headCommit?.oid !== before.headCommit?.oid };
        const draft = action === "markReady" ? false : action === "convertToDraft" ? true : null;
        if (draft !== null) return { settled: (p) => p.draft === draft };
        return { settled: (p) => p.state === (action === "close" ? "closed" : "open") };
      },
    },
  );
}

/**
 * Reruns failed GitHub Actions jobs: one, with the jobs that need it, or every failed job of the
 * workflow runs they're in. They show as running at once; GitHub takes a few seconds to start
 * them, and is asked every few until it has.
 */
export function useRerun(pull: PullDetail) {
  const key = keys.detail(pull.repo, pull.number);
  return useMutation({
    mutationFn: async ({ checks, all }: { checks: Check[]; all: boolean }) => {
      if (!all) return githubRerun(pull.repo, { job: checks[0].job! });
      await Promise.all([...new Set(checks.map((c) => c.run!))].map((run) => githubRerun(pull.repo, { run })));
    },
    onSuccess: async (_done, { checks }) => {
      const ids = new Set(checks.map((c) => c.id));
      // A job run again is a new check, or the same one running: either way none of these is finished any more.
      const finished = (c: Check) => ids.has(c.id) && c.status !== "pending";
      const hold = (p: PullDetail): PullDetail =>
        p.checks.some(finished)
          ? { ...p, checkState: "pending", checks: p.checks.map((c) => (finished(c) ? { ...c, status: "pending", startedAt: null, completedAt: null } : c)) }
          : p;
      expectChange(pullKey(pull), { what: checks.length > 1 ? "Starting the jobs" : "Starting the job", settled: (p) => !p.checks.some(finished), hold });
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<PullDetail>(key, (p) => p && hold(p));
      queryClient.invalidateQueries({ queryKey: keys.lists });
    },
  });
}

/**
 * Merges the pull request with `method` and the commit message shown (`message`; a rebase has
 * none). Only the commit that's shown: GitHub refuses if something was pushed since. One in a
 * stack merges with the open ones below it, through GitHub's asynchronous merge, as its GraphQL
 * merge refuses stacks; `bypass` says to skip the rules the signed-in user may skip, which GraphQL
 * does by itself.
 */
export function useMerge(pull: PullDetail) {
  return useChange(
    pull,
    async ({ method, message, bypass }: { method: MergeMethod; message: MergeMessage | null; bypass: boolean }) => {
      await (pull.stack
        ? mergeStacked(pull, method, message, bypass)
        : githubMutation("merge", {
            id: pull.id,
            method,
            head: pull.headCommit?.oid ?? "",
            ...(message && { headline: message.title, body: message.body }),
          }));
      showMergedInLists({ ...pull, state: "merged" });
    },
    (p) => ({ ...p, state: "merged" }),
    { confirmed: true, expect: () => ({ settled: (p) => p.state === "merged" }) },
  );
}

/** How long a stack's merge is waited for, and how often it's asked about meanwhile. */
const MERGE_WAIT = 2 * 60_000;
const MERGE_POLL = 1_500;

/**
 * Merges a pull request of a stack, and the open ones below it, and waits until GitHub has. With
 * layers below, each merges with the message GitHub suggests for it: one message can't be theirs.
 */
async function mergeStacked(pull: PullDetail, method: MergeMethod, message: MergeMessage | null, bypass: boolean) {
  const alone = stackBelow(pull).length === 0;
  let result: MergeAsyncResult = await githubMergeAsync(pull.repo, pull.number, {
    merge_method: method.toLowerCase() as "merge" | "squash" | "rebase",
    // Directly, as Piccolo's other merges: a merge queue would only take it in.
    merge_action: "direct_merge",
    sha: pull.headCommit?.oid,
    bypass_rules: bypass,
    ...(alone && message && { commit_title: message.title, commit_message: message.body }),
  });
  const uuid = result.details.uuid;
  const until = Date.now() + MERGE_WAIT;
  while (result.status === "pending" && uuid) {
    if (Date.now() > until) throw new Error("GitHub is still merging it");
    await new Promise((resolve) => setTimeout(resolve, MERGE_POLL));
    result = await githubRest<MergeAsyncResult>(`repos/${pull.repo}/pulls/${pull.number}/merge-async/${uuid}`);
  }
  // The other layers merged, or now stand on the base branch.
  queryClient.invalidateQueries({ queryKey: ["detail", pull.repo] });
  if (result.status === "failed") throw new Error(result.details.message || "GitHub couldn't merge it");
}

/** `pull` with the comment `id` changed by `change`, wherever it is: the conversation, a review, a thread. */
function editComment(pull: PullDetail, id: string, change: <C extends Comment>(c: C) => C): PullDetail {
  const edit = <C extends Comment>(c: C) => (c.id === id ? change(c) : c);
  return {
    ...pull,
    comments: pull.comments.map(edit),
    reviews: pull.reviews.map(edit),
    threads: pull.threads.map((t) => ({ ...t, comments: t.comments.map(edit) })),
  };
}

/** GitHub's reactions, in the order it lists them. */
export const REACTION_ORDER: ReactionContent[] = ["THUMBS_UP", "THUMBS_DOWN", "LAUGH", "HOORAY", "CONFUSED", "HEART", "ROCKET", "EYES"];

/** Reacts to a comment or review with `content` (`add`), or takes the reaction back. */
export function useReact(pull: PullDetail) {
  return useChange(
    pull,
    ({ subject, content, add }: { subject: string; content: ReactionContent; add: boolean }) =>
      githubMutation(add ? "addReaction" : "removeReaction", { id: subject, content }),
    (p, { subject, content, add }) =>
      editComment(p, subject, (c) => {
        const others = c.reactions.filter((r) => r.content !== content);
        const count = (c.reactions.find((r) => r.content === content)?.count ?? 0) + (add ? 1 : -1);
        const reactions = count > 0 ? [...others, { content, count, viewerHasReacted: add }] : others;
        return { ...c, reactions: reactions.sort((a, b) => REACTION_ORDER.indexOf(a.content) - REACTION_ORDER.indexOf(b.content)) };
      }),
  );
}

/** Resolves a code thread (`resolve`), or unresolves it. */
export function useResolveThread(pull: PullDetail) {
  return useChange(
    pull,
    ({ thread, resolve }: { thread: string; resolve: boolean }) => githubMutation(resolve ? "resolveThread" : "unresolveThread", { thread }),
    (p, { thread, resolve }) => ({
      ...p,
      threads: p.threads.map((t) => (t.id === thread ? { ...t, resolved: resolve, canResolve: !resolve, canUnresolve: resolve } : t)),
    }),
  );
}

/**
 * Comments on the pull request, or replies in a code thread (`thread`). It isn't shown until GitHub
 * has it: Piccolo can't render Markdown the way GitHub does. Settles once the pull request is
 * fetched again with it.
 */
export function useComment(pull: PullDetail) {
  const key = keys.detail(pull.repo, pull.number);
  return useMutation({
    mutationFn: ({ body, thread }: { body: string; thread?: string }) =>
      thread ? githubMutation("replyToThread", { thread, body }) : githubMutation("comment", { id: pull.id, body }),
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: key }), queryClient.invalidateQueries({ queryKey: keys.lists })]),
  });
}
