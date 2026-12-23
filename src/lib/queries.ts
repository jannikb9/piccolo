import { focusManager, QueryClient, useMutation, useMutationState, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useStore } from "../store";
import type { DraftImage } from "./images";
import { toUpload } from "./images";
import type { AgentSession, ReviewRequest, SessionActivity, Commit, DiffOptions, DiffScope, GeneralThread, GithubSource, LineRange, LocalPull, PullRequest, Repo, ScopeMode, Thread, Worktree } from "../types";
import {
  api,
  confirmAction,
  onCommentsChanged,
  onFilesChanged,
  onRepoChanged,
  onSessionsChanged,
  onWindowFocusChanged,
  pickRepoFolder,
  showError,
} from "./api";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Cached data renders immediately when switching back to a worktree; it refreshes in the background.
      staleTime: 5_000,
      retry: 1,
    },
  },
});

export const keys = {
  repos: ["repos"] as const,
  localPulls: ["localPulls"] as const,
  /** Whether it's merged can only change when the worktree's commit or the base's does. */
  merged: (path: string, base: string | null, head: string, baseHead: string | null) => ["merged", path, base, head, baseHead] as const,
  pulls: (repoId: string, branches: string[]) => ["pulls", repoId, branches] as const,
  commits: (path: string, base: string | null) => ["commits", path, base] as const,
  files: (path: string, base: string | null, scope: DiffScope, options: DiffOptions) =>
    ["files", path, base, scope, options] as const,
  patch: (path: string, base: string | null, scope: DiffScope, options: DiffOptions, reveal: number[]) =>
    ["patch", path, base, scope, options, reveal] as const,
  /** `revision` identifies the diff; threads are re-positioned whenever it changes. */
  threads: (path: string, base: string | null, scope: DiffScope, revision: number) =>
    ["threads", path, base, scope, revision] as const,
  sessions: (paths: string[]) => ["sessions", paths] as const,
  activity: (path: string) => ["sessions", "activity", path] as const,
  symbol: (path: string, rev: string | null, name: string, from: string) => ["symbol", path, rev, name, from] as const,
  fileText: (path: string, rev: string | null, file: string) => ["file-text", path, rev, file] as const,
  branches: (repoId: string) => ["branches", repoId] as const,
  fetch: (repoId: string) => ["fetch", repoId] as const,
  worktrunk: ["worktrunk"] as const,
};

/** Keeps showing the previous result while switching scope or diff options, but never another worktree's. */
const sameWorktree =
  (path: string | undefined) =>
  <T>(previous: T | undefined, previousQuery?: { queryKey: readonly unknown[] }) =>
    previousQuery?.queryKey[1] === path ? previous : undefined;

export function useRepos() {
  return useQuery({ queryKey: keys.repos, queryFn: api.listRepos });
}

/**
 * The added repository and the worktree of a GitHub pull request (`slug` is "owner/name"): the
 * worktree on its branch, or on `pr/<number>`, as one from a fork is checked out. Reads with this
 * module's query client, so the pull request view (which has its own) can ask too.
 */
export function usePullWorktree(slug: string, number: number, headRef: string) {
  const repos = useQuery({ queryKey: keys.repos, queryFn: api.listRepos }, queryClient);
  const ids = repos.data?.map((r) => r.id);
  const path = useQuery(
    { queryKey: ["githubRepoPath", slug, ids], queryFn: () => api.githubRepoPath(slug), enabled: !!ids, staleTime: Infinity },
    queryClient,
  );
  const repo = path.data ? repos.data?.find((r) => r.id === path.data || r.path === path.data) : undefined;
  const worktree = repo?.worktrees.find((w) => w.branch === headRef || w.branch === `pr/${number}`);
  return { repo, worktree, loading: repos.isPending || path.isPending };
}

function mergedQuery(repo: Repo | undefined, worktree: Worktree | undefined, base: string | null) {
  // The base's commit is known for the default branch; another base (a stacked pull request's) is
  // asked about again when the worktree's commit changes, and its pull request says when it's merged.
  const baseHead = base && base === repo?.defaultBranch ? (repo.defaultBranchHead ?? null) : null;
  return {
    queryKey: keys.merged(worktree?.path ?? "", base, worktree?.head ?? "", baseHead),
    queryFn: () => api.worktreeMerged(worktree!.path, base),
    enabled: !!worktree,
    staleTime: Infinity,
    // Keeps the last answer while the base changes (when a pull request's base arrives).
    placeholderData: sameWorktree(worktree?.path),
  };
}

/** Whether the worktree's commits are in `base`, so it can go. */
export function useWorktreeMerged(repo: Repo | undefined, worktree: Worktree | undefined, base: string | null) {
  return !!useQuery(mergedQuery(repo, worktree, base)).data;
}

const pullsCacheKey = (repoId: string) => `pulls:${repoId}`;

/** The pull requests last read for the repository, kept in the browser storage for the next launch. */
function cachedPulls(repoId: string): Record<string, PullRequest> | undefined {
  try {
    return JSON.parse(localStorage.getItem(pullsCacheKey(repoId)) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

/** The query for `usePullRequests`, also asked for all repositories at once (`useWorktreeOverview`). */
function pullRequestsQuery(repo: Repo | undefined) {
  // The base branch's own pull requests aren't of interest.
  const base = repo?.defaultBranch?.replace(/^origin\//, "");
  const branches = [...new Set((repo?.worktrees ?? []).flatMap((w) => (w.branch && w.branch !== base ? [w.branch] : [])))].sort();
  const repoId = repo?.id ?? "";
  return {
    queryKey: keys.pulls(repoId, branches),
    queryFn: async () => {
      const pulls = await api.pullRequests(repo!.path, branches);
      try {
        localStorage.setItem(pullsCacheKey(repoId), JSON.stringify(pulls));
      } catch {
        // Only a head start for the next launch.
      }
      return pulls;
    },
    enabled: branches.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    placeholderData: (previous: Record<string, PullRequest> | undefined, previousQuery?: { queryKey: readonly unknown[] }) =>
      (previousQuery?.queryKey[1] === repoId ? previous : undefined) ?? cachedPulls(repoId),
  };
}

/**
 * The GitHub pull requests of the repository's worktree branches, by branch. Asking GitHub takes
 * a network request, so they're read again only every few minutes, not on each change. Meanwhile
 * (at launch, or when a worktree is added and the branches change) the last ones read are shown.
 */
export function usePullRequests(repo: Repo | undefined) {
  return useQuery(pullRequestsQuery(repo)).data ?? {};
}

/**
 * Whether a pull request still says something about the worktree's branch. GitHub only knows the
 * pushed commits: a closed or merged pull request applies while the branch has no newer commit.
 */
export function pullApplies(pull: PullRequest, worktree: Worktree) {
  return pull.state === "open" || pull.tip.startsWith(worktree.head);
}

/**
 * The worktree's pull request, the branch its changes are compared with (the pull request's base
 * when it goes into another branch than the default one, e.g. stacked on another pull request),
 * and whether it's merged: one answer for the sidebar, the toolbar and the diff.
 */
export function useBranchState(repo: Repo | undefined, worktree: Worktree | undefined) {
  const found = usePullRequests(repo)[worktree?.branch ?? ""];
  const pull = worktree && found && pullApplies(found, worktree) ? found : undefined;
  const base = pull?.base ?? repo?.defaultBranch ?? null;
  // Merged as far as git can tell, or its pull request was merged (a squash merge git can't see).
  const merged = useWorktreeMerged(repo, worktree, base) || pull?.state === "merged";
  return { pull, base, merged };
}

/**
 * Whether the worktree is merged, asked again right now instead of from what's on screen, which
 * may be minutes old: deleting it without asking depends on it.
 */
async function stillMerged(worktree: Worktree, base: string | null) {
  if (await api.worktreeMerged(worktree.path, base)) return true;
  if (!worktree.branch) return false;
  const pulls = await api.pullRequests(worktree.repoId, [worktree.branch]).catch(() => ({}) as Record<string, PullRequest>);
  return pulls[worktree.branch]?.state === "merged";
}

/** Local pull requests, which agents open with `piccolo pr create`. With this module's query client. */
export function useLocalPulls() {
  return useQuery({ queryKey: keys.localPulls, queryFn: api.localPulls }, queryClient);
}

/** Where a worktree's branch stands: its pull request is open, merged or closed, or it has none. */
export type WorktreeState = "open" | "merged" | "closed" | "none";

export type WorktreeEntry = {
  repo: Repo;
  worktree: Worktree;
  /** Its branch's local pull request, open or closed. */
  local: LocalPull | undefined;
  /** Its branch's pull request on GitHub, while it applies to the branch as it is. */
  github: PullRequest | undefined;
  /** The branch its changes go into: the GitHub pull request's base, else the default branch. */
  base: string | null;
  merged: boolean;
  state: WorktreeState;
};

/**
 * Every worktree of the repositories Piccolo knows, with its pull requests: the sidebar's local
 * pull requests and Clean Up Worktrees. Reads with this module's query client, as the sidebar's
 * pull requests have their own. A repository first seen with a local pull request (an agent ran
 * `piccolo pr create` in it) is read again, so its worktrees show.
 */
export function useWorktreeOverview(): { loading: boolean; entries: WorktreeEntry[]; repos: Repo[] } {
  const repos = useQuery({ queryKey: keys.repos, queryFn: api.listRepos }, queryClient);
  const locals = useLocalPulls();
  const list = repos.data ?? NO_REPOS;
  // A repository with an open local pull request is asked every minute, so one moved to GitHub
  // (an agent ran `gh pr create`) soon leaves the local ones.
  const moving = new Set(locals.data?.filter((l) => !l.closed).map((l) => l.repo));
  const pulls = useQueries(
    { queries: list.map((repo) => ({ ...pullRequestsQuery(repo), refetchInterval: moving.has(repo.id) ? 60_000 : false })) },
    queryClient,
  );
  const worktrees = list.flatMap((repo, i) =>
    repo.worktrees.map((worktree) => {
      const found = pulls[i]?.data?.[worktree.branch ?? ""];
      const github = found && pullApplies(found, worktree) ? found : undefined;
      return { repo, worktree, github, base: github?.base ?? repo.defaultBranch ?? null };
    }),
  );
  const merged = useQueries({ queries: worktrees.map(({ repo, worktree, base }) => mergedQuery(repo, worktree, base)) }, queryClient);

  const unknownRepo = locals.data?.some((l) => !list.some((r) => r.id === l.repo));
  useEffect(() => {
    if (unknownRepo && repos.data) queryClient.invalidateQueries({ queryKey: keys.repos });
  }, [unknownRepo, repos.data]);

  const entries = worktrees.map(({ repo, worktree, github, base }, i): WorktreeEntry => {
    const local = worktree.branch ? locals.data?.find((l) => l.repo === repo.id && l.branch === worktree.branch) : undefined;
    // The default branch is what others merge into, not merged itself.
    const onBase = !!worktree.branch && worktree.branch === repo.defaultBranch?.replace(/^origin\//, "");
    const isMerged = !onBase && (!!merged[i]?.data || github?.state === "merged");
    const state: WorktreeState = isMerged
      ? "merged"
      : github
        ? github.state === "closed" ? "closed" : "open"
        : local
          ? local.closed ? "closed" : "open"
          : "none";
    return { repo, worktree, local, github, base, merged: isMerged, state };
  });
  return { loading: repos.isPending || locals.isPending, entries, repos: list };
}

const NO_REPOS: Repo[] = [];

/** Changes a local pull request's title and/or description (`null` keeps it). */
export function useEditLocalPull() {
  return useMutation(
    {
      mutationFn: ({ id, title, body }: { id: number; title: string | null; body: string | null }) => api.editLocalPull(id, title, body),
      onError: (error) => showError("Couldn't change the pull request", String(error)),
      onSettled: () => queryClient.invalidateQueries({ queryKey: keys.localPulls }),
    },
    queryClient,
  );
}

export function useSetLocalPullClosed() {
  return useMutation(
    {
      mutationFn: ({ id, closed }: { id: number; closed: boolean }) => api.setLocalPullClosed(id, closed),
      onError: (error) => showError("Couldn't change the pull request", String(error)),
      onSettled: () => queryClient.invalidateQueries({ queryKey: keys.localPulls }),
    },
    queryClient,
  );
}

/**
 * Moves a local pull request to GitHub, see `api.createGithubPull`; resolves to its URL.
 * `onCreated` hears of it before the local pull requests are read again, which have it closed.
 */
export function useCreateGithubPull(onCreated?: (id: number, url: string) => void) {
  return useMutation(
    {
      mutationKey: ["createGithubPull"],
      mutationFn: ({ id, worktree, base }: { id: number; worktree: Worktree; base: string | null }) => api.createGithubPull(id, worktree.path, base),
      onSuccess: (url, { id }) => onCreated?.(id, url),
      onError: (error) => showError("Couldn't create the pull request on GitHub", String(error)),
      onSettled: () => Promise.all([keys.localPulls, keys.repos, ["pulls"]].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
    },
    queryClient,
  );
}

/** The branch's own commits, newest first. */
export function useCommits(worktree: Worktree | undefined, base: string | null) {
  return useQuery({
    queryKey: keys.commits(worktree?.path ?? "", base),
    queryFn: () => api.commits(worktree!.path, base),
    enabled: !!worktree,
  });
}

/**
 * What the diff shows when nothing was chosen: everything while there are uncommitted changes,
 * else the branch's commits. Without a base there are no commits to compare, only the working tree.
 */
export function defaultScope(worktree: Worktree, base: string | null): ScopeMode {
  return worktree.dirty || !base ? "all" : "committed";
}

/**
 * The scope chosen for the worktree, while it still applies: a commit that left the branch
 * (amended, rebased away) or uncommitted changes that got committed fall back to the default.
 */
export function resolveScope(
  worktree: Worktree,
  base: string | null,
  chosen: DiffScope | undefined,
  commits: Commit[] | undefined,
): DiffScope {
  if (!chosen) return defaultScope(worktree, base);
  const applies =
    typeof chosen === "object"
      ? // The commit changes were requested at may be where the branch forked, so not one of its own.
        "since" in chosen || !commits || commits.some((c) => c.sha === chosen.commit)
      : chosen === "committed"
        ? !!base
        : worktree.dirty;
  return applies ? chosen : defaultScope(worktree, base);
}

/** What the diff shows: the scope chosen in the commit picker, or else the worktree's default. */
export function useDiffScope(worktree: Worktree | undefined, base: string | null): DiffScope {
  const chosen = useStore((s) => (worktree ? s.scopes[worktree.id] : undefined));
  const commits = useCommits(worktree, base).data;
  return useMemo(() => (worktree ? resolveScope(worktree, base, chosen, commits) : "all"), [worktree, base, chosen, commits]);
}

export function useChangedFiles(worktree: Worktree | undefined, base: string | null, scope: DiffScope, options: DiffOptions) {
  return useQuery({
    queryKey: keys.files(worktree?.path ?? "", base, scope, options),
    queryFn: () => api.changedFiles(worktree!.path, base, scope, options),
    enabled: !!worktree,
    placeholderData: sameWorktree(worktree?.path),
  });
}

const NONE: number[] = [];

export function useDiffPatch(worktree: Worktree | undefined, base: string | null, scope: DiffScope, options: DiffOptions) {
  const reveal = useStore((s) => (worktree ? s.revealedThreads[worktree.id] : undefined)) ?? NONE;
  return useQuery({
    queryKey: keys.patch(worktree?.path ?? "", base, scope, options, reveal),
    queryFn: () => api.diffPatch(worktree!.path, base, scope, options, reveal),
    enabled: !!worktree,
    placeholderData: sameWorktree(worktree?.path),
  });
}

export function useThreads(worktree: Worktree | undefined, base: string | null, scope: DiffScope, revision: number) {
  return useQuery({
    queryKey: keys.threads(worktree?.path ?? "", base, scope, revision),
    queryFn: () => api.listThreads(worktree!.path, base, scope),
    enabled: !!worktree,
    placeholderData: sameWorktree(worktree?.path),
  });
}

const NO_SESSIONS: AgentSession[] = [];

/**
 * Agent sessions working on each worktree, read again whenever Claude Code's registry or the
 * comments database changes (see `useLiveGitData`). The slow poll only catches sessions that
 * crashed, which leave their registry file behind.
 */
function useAllSessions() {
  const repos = useRepos().data;
  const paths = useMemo(() => repos?.flatMap((r) => r.worktrees.map((w) => w.path)).sort() ?? [], [repos]);
  return useQuery({
    queryKey: keys.sessions(paths),
    queryFn: () => api.listSessions(paths),
    enabled: paths.length > 0,
    refetchInterval: 30_000,
    placeholderData: (previous) => previous,
  });
}

/** Agent sessions working on the worktree: running in it, or having run `piccolo` on it. */
export function useSessions(worktree: Worktree | undefined): AgentSession[] {
  return useAllSessions().data?.[worktree?.path ?? ""] ?? NO_SESSIONS;
}

/** Asks any agent for work and copies the prompt, to paste into one. */
export function useCopyPrompt(worktree: Worktree) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (kind: ReviewRequest["kind"]) => {
      const prompt = api.copyPrompt(worktree.path, kind);
      // WebKit only lets a click write to the clipboard, so the text is handed over as a promise.
      const text = prompt.then((p) => new Blob([p], { type: "text/plain" }));
      return navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).then(() => prompt);
    },
    onError: (error) => showError("Couldn't copy the prompt", String(error)),
    onSettled: () => client.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

const NO_ACTIVITY: SessionActivity = { unseen: {}, toSend: {}, open: [], startedBy: {}, written: {}, requests: [] };

/** What each of the worktree's sessions hasn't seen, and the reviews requested on it. */
export function useSessionActivity(worktree: Worktree): SessionActivity {
  return (
    useQuery({
      queryKey: keys.activity(worktree.path),
      queryFn: () => api.sessionActivity(worktree.path),
      placeholderData: sameWorktree(worktree.path),
    }).data ?? NO_ACTIVITY
  );
}

/** Sends the comments a running session hasn't seen to it, to address. */
export function useSendComments(worktree: Worktree) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (session: string) => api.sendComments(worktree.path, session),
    onError: (error) => showError("Couldn't send the comments", String(error)),
    onSettled: () => client.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

/** Asks a running session to review the worktree. */
export function useRequestReview(worktree: Worktree) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (session: string) => api.requestReview(worktree.path, session),
    onError: (error) => showError("Couldn't request a review", String(error)),
    onSettled: () => client.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

/** Asks a running session to bring a pull request's description up to date: GitHub's at `pull`, or the local one's (`null`). */
export function useRequestDescription(worktree: Worktree, pull: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (session: string) => api.requestDescription(worktree.path, session, pull),
    onError: (error) => showError("Couldn't ask for the description", String(error)),
    // Until it's among the requests, so the button doesn't flash back.
    onSettled: () => client.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

/** Stops waiting for a request whose agent won't say it's done. */
export function useStopRequest() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.stopRequest(id),
    onError: (error) => showError("Couldn't stop waiting", String(error)),
    onSettled: () => client.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

/** Where `name` is defined and used, at `rev` (`null`: the working tree). */
export function useSymbolSearch(worktreePath: string, rev: string | null, name: string, from: string) {
  return useQuery({
    queryKey: keys.symbol(worktreePath, rev, name, from),
    queryFn: () => api.findSymbol(worktreePath, rev, name, from),
  });
}

/** One file's contents at `rev` (`null`: the working tree). */
export function useFileText(worktreePath: string, rev: string | null, file: string) {
  return useQuery({
    queryKey: keys.fileText(worktreePath, rev, file),
    queryFn: () => api.fileText(worktreePath, rev, file),
  });
}

/** Wraps a comment mutation so the threads refresh once it lands. */
function useCommentMutation<T>(mutationFn: (args: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => {
      client.invalidateQueries({ queryKey: ["threads"] });
      // What sessions haven't seen changes with every comment.
      client.invalidateQueries({ queryKey: ["sessions", "activity"] });
    },
  });
}

export function useAddThread(worktree: Worktree, base: string | null, scope: DiffScope) {
  return useCommentMutation(
    ({ images, ...args }: { file: string; oldFile: string | null; range: LineRange; body: string; images: DraftImage[] }) =>
      api.addThread({ path: worktree.path, base, scope, ...args, images: images.map(toUpload) }),
  );
}

/** A comment on the worktree's branch as a whole. */
export const useAddGeneralThread = (worktree: Worktree) =>
  useCommentMutation(({ body, images }: { body: string; images: DraftImage[] }) =>
    api.addGeneralThread(worktree.path, body, images.map(toUpload)),
  );

/**
 * A comment from GitHub added to the branch's review, so Request changes sends it to an agent:
 * on its lines where the branch's diff still has them (`at`), else on the branch as a whole. The
 * agent answers it on GitHub, too (`github`).
 */
export function useAddGithubComment(worktree: Worktree, base: string | null) {
  return useCommentMutation(async ({ body, at, github }: { body: string; at: { file: string; range: LineRange } | null; github: GithubSource }) => {
    if (at) {
      try {
        return await api.addThread({ path: worktree.path, base, scope: "all", file: at.file, oldFile: null, range: at.range, body, images: [], github });
      } catch {
        // The lines aren't in the diff any more: about the branch, then.
      }
    }
    return api.addGeneralThread(worktree.path, body, [], github);
  });
}

export const useReplyThread = () =>
  useCommentMutation((args: { id: number; body: string; images: DraftImage[] }) =>
    api.replyThread(args.id, args.body, args.images.map(toUpload)),
  );

/** A pasted image as a data URL. Attachments never change, so it's loaded once. */
export function useAttachment(id: number) {
  return useQuery({
    queryKey: ["attachment", id],
    queryFn: async () => `data:image/png;base64,${await api.attachmentData(id)}`,
    staleTime: Infinity,
  });
}

export const useEditComment = () =>
  useCommentMutation((args: { id: number; body: string; images: DraftImage[] }) =>
    api.editComment(args.id, args.body, args.images.map(toUpload)),
  );

/** Applied to the cached threads at once, so the thumb doesn't wait for the database. */
export function useSetThumbsUp() {
  const client = useQueryClient();
  const patch = (id: number, thumbsUp: boolean) =>
    client.setQueriesData<(Thread | GeneralThread)[]>({ queryKey: ["threads"] }, (threads) =>
      threads?.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, thumbsUp } : m)) })),
    );
  return useMutation({
    mutationFn: (args: { id: number; thumbsUp: boolean }) => api.setThumbsUp(args.id, args.thumbsUp),
    onMutate: (args) => patch(args.id, args.thumbsUp),
    onError: (_error, args) => patch(args.id, !args.thumbsUp),
    onSettled: () => client.invalidateQueries({ queryKey: ["threads"] }),
  });
}

export const useSetThreadResolved = () =>
  useCommentMutation((args: { id: number; resolved: boolean }) => api.setThreadResolved(args.id, args.resolved));

export const useSetThreadDismissed = () =>
  useCommentMutation((args: { id: number; dismissed: boolean }) => api.setThreadDismissed(args.id, args.dismissed));

export const useDeleteComment = () => useCommentMutation((id: number) => api.deleteComment(id));

/** Picks a folder and adds its repository, so its worktrees are listed. */
export function useAddRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const folder = await pickRepoFolder();
      return folder ? api.addRepo(folder) : null;
    },
    onSuccess: async (root) => {
      if (root) await client.invalidateQueries({ queryKey: keys.repos });
    },
  });
}

/** Pushes a worktree's branch. */
export function usePushWorktree() {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["push"],
    mutationFn: (worktree: Worktree) => api.pushWorktree(worktree.path),
    onError: (error, worktree) => showError(`Couldn't push ${worktree.branch}`, String(error)),
    onSettled: () => client.invalidateQueries({ queryKey: keys.repos }),
  });
}

/**
 * What's being done to the worktree: being deleted (including the checks before asking); `null`
 * when nothing is.
 */
export function useWorktreeBusy(worktree: Worktree): "delete" | "switch" | null {
  const busy = useMutationState({
    filters: { mutationKey: ["worktree"], status: "pending" },
    select: (mutation) => ({
      path: (mutation.state.variables as { worktree: Worktree }).worktree.path,
      doing: mutation.options.mutationKey![1] as "delete" | "switch",
    }),
  });
  return busy.find((b) => b.path === worktree.path)?.doing ?? null;
}

/** Whether the worktree's branch is being pushed, from the toolbar or the sidebar. */
export function usePushing(worktree: Worktree) {
  return useMutationState({
    filters: { mutationKey: ["push"], status: "pending" },
    select: (mutation) => (mutation.state.variables as Worktree).path,
  }).includes(worktree.path);
}

/**
 * Deletes a worktree's folder, keeping its branch.
 * Asks first, unless the branch is merged (checked again first) and nothing uncommitted would be lost.
 * Checking and deleting show as busy in the worktree's row; the question in between doesn't.
 */
export function useDeleteWorktree() {
  const client = useQueryClient();
  const check = useMutation({
    mutationKey: ["worktree", "delete"],
    mutationFn: ({ worktree, base, merged }: { worktree: Worktree; base: string | null; merged: boolean }) =>
      merged && !worktree.dirty ? stillMerged(worktree, base) : Promise.resolve(false),
  });
  const remove = useMutation({
    mutationKey: ["worktree", "delete"],
    mutationFn: ({ worktree }: { worktree: Worktree }) => api.removeWorktree(worktree.repoId, worktree.path, worktree.dirty),
    // Still busy until the row is gone.
    onSuccess: () => client.invalidateQueries({ queryKey: keys.repos }),
    onError: (error) => showError("Couldn't delete the worktree", String(error)),
  });
  return {
    /** Resolves to whether the worktree was deleted. */
    mutate: async (variables: { worktree: Worktree; base: string | null; merged: boolean }) => {
      const { worktree } = variables;
      const merged = await check.mutateAsync(variables).catch(() => false);
      if (!merged && !(await confirmAction(`Are you sure you want to delete ${worktree.name}?`, "", "Delete"))) return false;
      return remove.mutateAsync({ worktree }).then(
        () => true,
        () => false,
      );
    },
  };
}

/** Checks out the repository's default branch in a worktree, e.g. the main one once its branch is merged. */
export function useSwitchToDefault() {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["worktree", "switch"],
    mutationFn: ({ worktree }: { worktree: Worktree }) => api.switchToDefault(worktree.path),
    onError: (error) => showError("Couldn't switch branches", String(error)),
    onSettled: () => client.invalidateQueries({ queryKey: keys.repos }),
  });
}

/**
 * Keeps git data fresh: refetch when the window regains focus, or a repository's worktrees, commits
 * or files change (an agent at work), and reload comments when they change (an agent replying from
 * the command line).
 */
export function useLiveGitData() {
  const client = useQueryClient();
  useEffect(() => {
    // The webview stays "visible" while another app is in front, so tell TanStack Query about
    // native window focus explicitly.
    const offFocus = onWindowFocusChanged((focused) => focusManager.setFocused(focused));
    // Whether a worktree is merged follows from the commits in `repos` (see `mergedQuery`).
    const offRepo = onRepoChanged(() => {
      client.invalidateQueries({ queryKey: keys.repos });
      client.invalidateQueries({ queryKey: ["commits"] });
      client.invalidateQueries({ queryKey: ["files"] });
      client.invalidateQueries({ queryKey: ["patch"] });
      client.invalidateQueries({ queryKey: ["threads"] });
    });
    // Only the worktree's status (which `repos` holds) and its diff.
    const offFiles = onFilesChanged((path) => {
      client.invalidateQueries({ queryKey: keys.repos });
      for (const kind of ["files", "patch", "threads"]) client.invalidateQueries({ queryKey: [kind, path] });
    });
    // A `piccolo` command run by a session also records that it works on the worktree.
    // So does `piccolo pr create`.
    const offComments = onCommentsChanged(() => {
      client.invalidateQueries({ queryKey: keys.localPulls });
      client.invalidateQueries({ queryKey: ["threads"] });
      client.invalidateQueries({ queryKey: ["sessions"] });
    });
    const offSessions = onSessionsChanged(() => client.invalidateQueries({ queryKey: ["sessions"] }));
    return () => {
      offFocus();
      offRepo();
      offFiles();
      offComments();
      offSessions();
    };
  }, [client]);
}

/** Whether worktrunk is installed and Homebrew is there to install it (`null` until known), and installing it. */
export function useWorktrunk() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: keys.worktrunk, queryFn: api.worktrunkStatus, staleTime: Infinity });
  const install = useMutation({
    mutationFn: api.installWorktrunk,
    onSuccess: () => client.invalidateQueries({ queryKey: keys.worktrunk }),
  });
  return { installed: status.data?.installed ?? null, homebrew: status.data?.homebrew ?? null, install };
}
