import type {
  Check,
  CheckStatus,
  Comment,
  DiffFile,
  FileStatus,
  PullCommit,
  Label,
  RepoLabel,
  CommitMessages,
  MergeMethod,
  MergeState,
  PullDetail,
  PullLists,
  PullSummary,
  ReactionContent,
  Reason,
  Review,
  ReviewDecision,
  ReviewState,
  Reviewer,
  Reference,
  RollupState,
  Stack,
  StackLayer,
  Thread,
} from "../types";
import { githubQuery, githubRest, noteBudget, type RawBudget } from "./api";
import { toActor, type RawActor } from "./bots";
import { findPreviews, type RawDeployment } from "./previews";
import { parsePullQuery } from "./pullQuery";

const ACTOR = "login avatarUrl(size: 64) __typename";

const LIST_FIELDS = `
  fragment ListFields on PullRequest {
    id number title url isDraft state createdAt updatedAt mergedAt headRefName
    repository { nameWithOwner }
    author { ${ACTOR} }
    reviewDecision totalCommentsCount
    labels(first: 20) { nodes { name color } }
    reviewThreads(first: 100) { nodes { isResolved } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
    reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } ... on Team { name } ... on Bot { login } } } }
    latestOpinionatedReviews(first: 10) { nodes { author { login } state } }
    stack { number size } stackEntry { position }
  }`;

/**
 * Open pull requests, newest activity first, one search each. Review requests are the ones asking
 * the viewer by name: one asking a team they're on (`review-requested:@me`) is most of an
 * organization's pull requests.
 */
export const SEARCHES: Record<string, string> = {
  mine: "author:@me",
  userReview: "user-review-requested:@me",
  assigned: "assignee:@me",
  commented: "commenter:@me -author:@me",
  reviewed: "reviewed-by:@me -author:@me",
};

/** One search per query, run side by side: GitHub answers several small ones sooner than one big one. */
const searchQuery = (q: string) => `${LIST_FIELDS}
query { search(query: "is:open is:pr archived:false sort:updated-desc ${q}", type: ISSUE, first: 50) { nodes { ...ListFields } } }`;

type RawListPull = {
  id: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state?: string;
  createdAt: string;
  updatedAt: string;
  mergedAt?: string | null;
  headRefName: string;
  repository: { nameWithOwner: string };
  author: RawActor;
  reviewDecision: string | null;
  totalCommentsCount: number | null;
  labels: { nodes: Label[] };
  reviewThreads: { nodes: { isResolved: boolean }[] };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  reviewRequests: { nodes: { requestedReviewer: { login?: string; name?: string } | null }[] };
  latestOpinionatedReviews: { nodes: { author: { login: string } | null; state: string }[] };
  stack?: { number: number; size: number } | null;
  stackEntry?: { position: number } | null;
};

type ListResponse = { viewer: { login: string } } & Record<string, { nodes: (RawListPull | Record<string, never>)[] }>;

const lower = <T extends string>(s: string | null | undefined) => (s ? (s.toLowerCase() as T) : null);

function toSummary(raw: RawListPull, reasons: Reason[]): PullSummary {
  const verdicts = raw.latestOpinionatedReviews.nodes;
  return {
    id: raw.id,
    repo: raw.repository.nameWithOwner,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    headRef: raw.headRefName,
    draft: raw.isDraft,
    state: raw.state === "MERGED" ? "merged" : raw.state === "CLOSED" ? "closed" : "open",
    author: toActor(raw.author),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    mergedAt: raw.mergedAt ?? null,
    checks: lower<RollupState>(raw.commits.nodes[0]?.commit.statusCheckRollup?.state),
    reviewDecision: lower<ReviewDecision>(raw.reviewDecision),
    comments: raw.totalCommentsCount ?? 0,
    unresolvedThreads: raw.reviewThreads.nodes.filter((t) => !t.isResolved).length,
    pendingReviewers: raw.reviewRequests.nodes
      .map((r) => r.requestedReviewer?.login ?? r.requestedReviewer?.name)
      .filter((n): n is string => !!n),
    approvedBy: verdicts.filter((v) => v.state === "APPROVED" && v.author).map((v) => v.author!.login),
    changesRequestedBy: verdicts.filter((v) => v.state === "CHANGES_REQUESTED" && v.author).map((v) => v.author!.login),
    labels: raw.labels.nodes,
    reasons,
    stack: raw.stack && raw.stackEntry ? { number: raw.stack.number, size: raw.stack.size, position: raw.stackEntry.position } : null,
  };
}

/** How far back the Merged section goes: its "Last week". */
export const MERGED_DAYS = 7;

/** The viewer's pull requests merged since `since` (a date, which GitHub's search takes in UTC). */
const mergedSearch = (since: string) => `${LIST_FIELDS}
query { search(query: "is:pr is:merged archived:false author:@me merged:>=${since} sort:updated-desc", type: ISSUE, first: 100) { nodes { ...ListFields } } }`;

/**
 * The viewer's open pull requests, the open ones that involve them, the ones added by hand
 * (`added`, as "owner/repo#number"), and theirs merged lately. Added ones that can't be fetched
 * are left out for now.
 */
export async function fetchPullLists(added: string[] = []): Promise<PullLists> {
  // A day more, as the search's dates are UTC's: the Merged section counts back from now.
  const since = new Date(Date.now() - (MERGED_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
  const [viewer, addedRaw, merged, ...results] = await Promise.all([
    githubQuery<{ viewer: { login: string } }>("query { viewer { login } }"),
    added.length ? fetchRawPulls(added).catch(() => []) : Promise.resolve([]),
    githubQuery<{ search: { nodes: (RawListPull | Record<string, never>)[] } }>(mergedSearch(since)),
    ...Object.values(SEARCHES).map((q) => githubQuery<{ search: { nodes: RawListPull[] } }>(searchQuery(q))),
  ]);
  const data: ListResponse = { viewer: viewer.viewer } as ListResponse;
  Object.keys(SEARCHES).forEach((alias, i) => (data[alias] = results[i].search));
  return {
    ...groupPullLists(data),
    added: addedRaw.map((raw) => summaryFor(raw, viewer.viewer.login)),
    merged: merged.search.nodes
      .filter((n): n is RawListPull => "id" in n)
      .map((raw) => toSummary(raw, ["author"]))
      .sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? "")),
  };
}

/** A pull request found or added by hand: "author" is the only reason it can know. */
const summaryFor = (raw: RawListPull, viewer: string) => toSummary(raw, raw.author?.login === viewer ? ["author"] : []);

/** Pull requests as the sidebar lists them, by "owner/repo#number": `viewer`'s own are theirs. */
export async function fetchPullSummaries(keys: string[], viewer: string): Promise<PullSummary[]> {
  return (await fetchRawPulls(keys)).map((raw) => summaryFor(raw, viewer));
}

/** Pull requests by "owner/repo#number", in one query, in that order. Ones that don't exist are left out. */
async function fetchRawPulls(keys: string[]): Promise<RawListPull[]> {
  if (keys.length === 0) return [];
  const variables: Record<string, string | number> = {};
  const params: string[] = [];
  const fields = keys.map((key, i) => {
    const [repo, number] = key.split("#");
    const [owner, name] = repo.split("/");
    Object.assign(variables, { [`o${i}`]: owner, [`n${i}`]: name, [`i${i}`]: Number(number) });
    params.push(`$o${i}: String!, $n${i}: String!, $i${i}: Int!`);
    return `p${i}: repository(owner: $o${i}, name: $n${i}) { pullRequest(number: $i${i}) { ...ListFields } }`;
  });
  const data = await githubQuery<Record<string, { pullRequest: RawListPull | null } | null>>(
    `${LIST_FIELDS}\nquery(${params.join(", ")}) { ${fields.join("\n")} }`,
    variables,
  );
  return keys.map((_, i) => data?.[`p${i}`]?.pullRequest).filter((p): p is RawListPull => !!p);
}

/** Where pull requests are looked for: the viewer's own repositories and their organizations'. */
export type SearchScope = {
  viewer: string;
  orgs: string[];
  /** Repositories the lists show, "owner/name": where a bare number is looked up. */
  repos: string[];
};

/** The viewer and the organizations they're in. */
export async function fetchSearchOwners(): Promise<{ viewer: string; orgs: string[] }> {
  const data = await githubQuery<{ viewer: { login: string; organizations: { nodes: { login: string }[] } } }>(
    "query { viewer { login organizations(first: 100) { nodes { login } } } }",
  );
  return { viewer: data.viewer.login, orgs: data.viewer.organizations.nodes.map((o) => o.login) };
}

const scopeQualifiers = (scope: SearchScope) => [`user:${scope.viewer}`, ...scope.orgs.map((o) => `org:${o}`)].join(" ");

async function searchRaw<T extends object>(q: string, type: "ISSUE" | "REPOSITORY", fields: string, first: number): Promise<T[]> {
  const data = await githubQuery<{ search: { nodes: (T | Record<string, never>)[] } }>(
    `${type === "ISSUE" ? LIST_FIELDS : ""}\nquery($q: String!) { search(query: $q, type: ${type}, first: ${first}) { nodes { ${fields} } } }`,
    { q },
  );
  return data.search.nodes.filter((n): n is T => Object.keys(n).length > 0);
}

/**
 * Pull requests for what was typed: a link, "owner/repo#123", "web-apps 4327" (a repository of
 * the viewer's or their organizations', also part of its name), "#4327" in a listed repository,
 * or words of the title. Open or not, most recently updated first.
 */
export async function searchPulls(input: string, scope: SearchScope): Promise<PullSummary[]> {
  const query = parsePullQuery(input);
  if (!query) return [];
  const found = (raws: RawListPull[]) => raws.map((raw) => summaryFor(raw, scope.viewer));
  if (query.kind === "exact") return found(await fetchRawPulls([`${query.repo}#${query.number}`]));
  if (query.kind === "repo" || query.kind === "number") {
    const owners = [...new Set([scope.viewer, ...scope.orgs, ...scope.repos.map((r) => r.split("/")[0])].map((o) => o.toLowerCase()))];
    const repos = query.kind === "number" ? scope.repos.slice(0, 20) : owners.map((o) => `${o}/${query.name}`);
    let raws = await fetchRawPulls(repos.map((r) => `${r}#${query.number}`));
    if (raws.length === 0 && query.kind === "repo") {
      // Part of the name: "web" for web-apps.
      const named = await searchRaw<{ nameWithOwner: string }>(`${query.name} in:name ${scopeQualifiers(scope)}`, "REPOSITORY", "... on Repository { nameWithOwner }", 10);
      raws = await fetchRawPulls(named.map((r) => `${r.nameWithOwner}#${query.number}`));
    }
    if (raws.length > 0) return found(raws);
  }
  const text = query.kind === "text" ? query.text : input.trim();
  return found(await searchRaw<RawListPull>(`is:pr in:title ${text} ${scopeQualifiers(scope)} sort:updated-desc`, "ISSUE", "...ListFields", 20));
}

const COMMITS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(first: 100, after: $after) {
        nodes { commit { oid message authoredDate additions deletions parents { totalCount } author { name email avatarUrl(size: 64) user { login avatarUrl(size: 64) } } } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

type RawCommit = {
  oid: string;
  message: string;
  authoredDate: string;
  parents: { totalCount: number };
  additions: number;
  deletions: number;
  author: { name: string | null; email: string | null; avatarUrl: string | null; user: { login: string; avatarUrl: string | null } | null } | null;
};

type CommitsPage = {
  repository: { pullRequest: { commits: { nodes: { commit: RawCommit }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } | null;
};

/** A pull request's commits, oldest first. GitHub keeps at most 250 of them. */
export async function fetchPullCommits(repo: string, number: number): Promise<PullCommit[]> {
  const [owner, name] = repo.split("/");
  const commits: PullCommit[] = [];
  let after: string | null = null;
  for (let page = 0; page < 3; page++) {
    const data: CommitsPage = await githubQuery<CommitsPage>(COMMITS_QUERY, after ? { owner, name, number, after } : { owner, name, number });
    const found = data.repository?.pullRequest?.commits;
    if (!found) break;
    for (const { commit: c } of found.nodes) {
      const login = c.author?.user?.login ?? c.author?.name;
      // GitHub's own headline is cut at 72 characters, with the rest moved to the body.
      const [headline, ...body] = c.message.split("\n");
      commits.push({
        oid: c.oid,
        headline,
        body: body.join("\n").trim(),
        author: login ? { login, avatarUrl: c.author?.user?.avatarUrl ?? c.author?.avatarUrl ?? null, isBot: false } : null,
        signature: c.author?.name && c.author.email ? `${c.author.name} <${c.author.email}>` : null,
        merge: c.parents.totalCount > 1,
        date: c.authoredDate,
        additions: c.additions,
        deletions: c.deletions,
      });
    }
    if (!found.pageInfo.hasNextPage || !found.pageInfo.endCursor) break;
    after = found.pageInfo.endCursor;
  }
  return commits;
}

type RawFile = { filename: string; previous_filename?: string; status: FileStatus; additions: number; deletions: number; patch?: string };

const toFile = (f: RawFile): DiffFile => ({
  path: f.filename,
  previousPath: f.previous_filename ?? null,
  status: f.status,
  additions: f.additions,
  deletions: f.deletions,
  patch: f.patch ?? null,
});

/** GitHub lists at most 3000 files of a diff. */
const MAX_FILES = 3000;

/** What the pull request changes, all its commits together. `changedFiles` says how many pages to ask for at once. */
export async function fetchPullFiles(repo: string, number: number, changedFiles: number): Promise<DiffFile[]> {
  const PER_PAGE = 100;
  const pageCount = Math.min(MAX_FILES / PER_PAGE, Math.max(1, Math.ceil(changedFiles / PER_PAGE)));
  const page = (n: number) => githubRest<RawFile[]>(`repos/${repo}/pulls/${number}/files?per_page=${PER_PAGE}&page=${n}`);
  const pages = await Promise.all(Array.from({ length: pageCount }, (_, i) => page(i + 1)));
  // A push since the count was read can add pages.
  for (let n = pageCount + 1; pages.at(-1)!.length === PER_PAGE && n <= MAX_FILES / PER_PAGE; n++) pages.push(await page(n));
  return pages.flat().map(toFile);
}

/** What one commit changes. */
export async function fetchCommitFiles(repo: string, oid: string): Promise<DiffFile[]> {
  const PER_PAGE = 300;
  const files: RawFile[] = [];
  for (let n = 1; n <= MAX_FILES / PER_PAGE; n++) {
    const commit = await githubRest<{ files?: RawFile[] }>(`repos/${repo}/commits/${oid}?per_page=${PER_PAGE}&page=${n}`);
    files.push(...(commit.files ?? []));
    if ((commit.files?.length ?? 0) < PER_PAGE) break;
  }
  return files.map(toFile);
}

export function groupPullLists(data: ListResponse): PullLists {
  const pulls = (alias: string) => (data[alias]?.nodes ?? []).filter((n): n is RawListPull => "id" in n);
  const reasons = new Map<string, { raw: RawListPull; reasons: Reason[] }>();
  const add = (alias: string, reason: Reason) => {
    for (const raw of pulls(alias)) {
      const entry = reasons.get(raw.id) ?? { raw, reasons: [] };
      if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
      reasons.set(raw.id, entry);
    }
  };
  add("mine", "author");
  add("userReview", "review-requested");
  add("assigned", "assigned");
  add("commented", "commented");
  add("reviewed", "reviewed");

  const byUpdate = (a: PullSummary, b: PullSummary) => b.updatedAt.localeCompare(a.updatedAt);
  const all = [...reasons.values()].map(({ raw, reasons }) => toSummary(raw, reasons));
  const mine = all.filter((p) => p.reasons.includes("author")).sort(byUpdate);
  const asked = (p: PullSummary) => p.reasons.includes("review-requested");
  const reviewRequested = all.filter((p) => !p.reasons.includes("author") && asked(p)).sort(byUpdate);
  const involved = all.filter((p) => !p.reasons.includes("author") && !asked(p)).sort(byUpdate);
  return { viewer: data.viewer.login, mine, reviewRequested, involved, added: [], merged: [] };
}

// Who reacted would cost GitHub 50 times as much to answer: only how many.
const COMMENT = `id author { ${ACTOR} } body bodyHTML createdAt url isMinimized
  reactionGroups { content viewerHasReacted reactors { totalCount } }`;

/**
 * What tells that a pull request changed, for one of GitHub's points: its state and head commit,
 * whether it can merge, every check's and deployment's state, and its threads resolved or not.
 * `updatedAt` covers the rest (comments, reviews, labels, a new title). The whole pull request is
 * read with the same fields, so what's shown and a pulse read later compare.
 */
const PULSE_FIELDS = `
  fragment PulseFields on PullRequest {
    updatedAt state isDraft headRefOid mergeable mergeStateStatus reviewDecision viewerCanUpdateBranch
    reviewThreads(first: 100) { nodes { isResolved } }
    commits(last: 1) { nodes { commit {
      oid
      deployments(first: 50) { nodes { state latestStatus { state } } }
      statusCheckRollup { state contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { id status conclusion }
        ... on StatusContext { id state }
      } } }
    } } }
  }`;

/** What's left of GitHub's hourly allowance comes with an answer for free. */
const BUDGET = "rateLimit { remaining limit resetAt }";

const PULSE_QUERY = `${PULSE_FIELDS}
query($owner: String!, $name: String!, $number: Int!) {
  ${BUDGET}
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ...PulseFields } }
}`;

const DETAIL_QUERY = `${PULSE_FIELDS}
query($owner: String!, $name: String!, $number: Int!) {
  ${BUDGET}
  viewer { id login avatarUrl(size: 64) }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ...PulseFields
      id number title url body bodyHTML state isDraft createdAt updatedAt
      repository { nameWithOwner viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
        squashMergeCommitTitle squashMergeCommitMessage mergeCommitTitle mergeCommitMessage }
      headRefName headRepositoryOwner { login } baseRefName additions deletions changedFiles
      allCommits: commits { totalCount }
      author { ${ACTOR} }
      reviewDecision mergeable mergeStateStatus viewerCanUpdate viewerCanUpdateBranch viewerCanMergeAsAdmin
      labels(first: 30) { nodes { id name color } }
      stackEntry { position }
      stack { number size baseRefName entries(first: 25) { nodes { position pullRequest {
        number title url state isDraft headRefName reviewDecision mergeStateStatus
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      } } } }
      assignees(first: 10) { nodes { id login avatarUrl(size: 64) } }
      reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login avatarUrl(size: 64) } ... on Team { name avatarUrl(size: 64) } ... on Bot { login avatarUrl(size: 64) } } } }
      latestOpinionatedReviews(first: 20) { nodes { author { ${ACTOR} } state submittedAt } }
      comments(last: 100) { nodes { ${COMMENT} } }
      reviews(last: 100) { nodes { ${COMMENT} state submittedAt comments { totalCount } } }
      reviewThreads(first: 100) { nodes { id isResolved isOutdated viewerCanResolve viewerCanUnresolve path line originalStartLine diffSide hunk: comments(first: 1) { nodes { diffHunk } } comments(first: 50) { nodes { ${COMMENT} } } } }
      commits(last: 1) { nodes { commit {
        oid committedDate
        checkSuites(first: 1) { nodes { createdAt } }
        deployments(first: 50) { nodes { environment state createdAt latestStatus { environmentUrl logUrl state } } }
        statusCheckRollup { state contexts(first: 100) { nodes {
          __typename
          ... on CheckRun { id databaseId name status conclusion detailsUrl startedAt completedAt isRequired(pullRequestNumber: $number)
            checkSuite { app { name } workflowRun { databaseId workflow { name } } } }
          ... on StatusContext { id context state targetUrl description createdAt isRequired(pullRequestNumber: $number) }
        } } }
      } } }
    }
  }
}`;

type RawComment = {
  id: string;
  author: RawActor;
  body: string;
  bodyHTML: string;
  createdAt: string;
  url: string;
  isMinimized: boolean;
  reactionGroups?: { content: ReactionContent; viewerHasReacted: boolean; reactors: { totalCount: number } }[] | null;
};

type RawContext =
  | {
      __typename: "CheckRun";
      id: string;
      databaseId: number | null;
      name: string;
      status: string;
      conclusion: string | null;
      detailsUrl: string | null;
      startedAt: string | null;
      completedAt: string | null;
      isRequired: boolean;
      checkSuite: { app: { name: string } | null; workflowRun: { databaseId: number; workflow: { name: string } } | null } | null;
    }
  | {
      __typename: "StatusContext";
      id: string;
      context: string;
      state: string;
      targetUrl: string | null;
      description: string | null;
      createdAt: string;
      isRequired: boolean;
    };

export type RawDetail = {
  id: string;
  number: number;
  title: string;
  url: string;
  body: string;
  bodyHTML: string;
  state: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  repository: {
    nameWithOwner: string;
    viewerPermission: string | null;
    mergeCommitAllowed: boolean;
    squashMergeAllowed: boolean;
    rebaseMergeAllowed: boolean;
    viewerDefaultMergeMethod: MergeMethod;
    squashMergeCommitTitle: CommitMessages["squashTitle"];
    squashMergeCommitMessage: CommitMessages["squashBody"];
    mergeCommitTitle: CommitMessages["mergeTitle"];
    mergeCommitMessage: CommitMessages["mergeBody"];
  };
  headRefName: string;
  headRefOid: string;
  headRepositoryOwner: { login: string } | null;
  baseRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  allCommits: { totalCount: number };
  author: RawActor;
  reviewDecision: string | null;
  mergeable: string;
  mergeStateStatus: string;
  viewerCanUpdate: boolean;
  viewerCanUpdateBranch: boolean;
  viewerCanMergeAsAdmin: boolean;
  labels: { nodes: Label[] };
  stackEntry?: { position: number } | null;
  stack?: RawStack | null;
  assignees: { nodes: { id: string; login: string; avatarUrl: string }[] };
  reviewRequests: { nodes: { requestedReviewer: { __typename: string; login?: string; name?: string; avatarUrl?: string } | null }[] };
  latestOpinionatedReviews: { nodes: { author: RawActor; state: string; submittedAt: string | null }[] };
  comments: { nodes: RawComment[] };
  reviews: { nodes: (RawComment & { state: string; submittedAt: string | null; comments: { totalCount: number } })[] };
  reviewThreads: {
    nodes: { id: string; isResolved: boolean; isOutdated: boolean; viewerCanResolve: boolean; viewerCanUnresolve: boolean; path: string; line: number | null; originalStartLine: number | null; diffSide: "LEFT" | "RIGHT"; hunk: { nodes: { diffHunk: string }[] }; comments: { nodes: RawComment[] } }[];
  };
  commits: {
    nodes: {
      commit: {
        oid: string;
        committedDate: string;
        checkSuites: { nodes: { createdAt: string }[] } | null;
        deployments: { nodes: RawDeployment[] };
        statusCheckRollup: { state: string; contexts: { nodes: RawContext[] } } | null;
      };
    }[];
  };
};

type RawStack = {
  number: number;
  size: number;
  baseRefName: string;
  entries: {
    nodes: {
      position: number;
      pullRequest: {
        number: number;
        title: string;
        url: string;
        state: string;
        isDraft: boolean;
        headRefName: string;
        reviewDecision: string | null;
        mergeStateStatus: string;
        commits: RawListPull["commits"];
      } | null;
    }[];
  };
};

/** The stack and the pull request's place in it, bottom layer first. */
export function toStack(raw: RawStack | null | undefined, entry: { position: number } | null | undefined): Stack | null {
  if (!raw || !entry) return null;
  const layers: StackLayer[] = raw.entries.nodes
    .filter((e) => e.pullRequest)
    .map(({ position, pullRequest: p }): StackLayer => ({
      position,
      number: p!.number,
      title: p!.title,
      url: p!.url,
      state: p!.state === "MERGED" ? "merged" : p!.state === "CLOSED" ? "closed" : "open",
      draft: p!.isDraft,
      headRef: p!.headRefName,
      checks: lower<RollupState>(p!.commits.nodes[0]?.commit.statusCheckRollup?.state),
      reviewDecision: lower<ReviewDecision>(p!.reviewDecision),
      mergeState: lower<MergeState>(p!.mergeStateStatus) ?? "unknown",
    }))
    .sort((a, b) => a.position - b.position);
  return { number: raw.number, size: raw.size, position: entry.position, base: raw.baseRefName, layers };
}

export async function fetchPullDetail(repo: string, number: number): Promise<PullDetail> {
  const [owner, name] = repo.split("/");
  const data = await githubQuery<{ rateLimit?: RawBudget | null; viewer: PullDetail["viewer"]; repository: { pullRequest: RawDetail | null } | null }>(
    DETAIL_QUERY,
    { owner, name, number },
  );
  noteBudget(data.rateLimit);
  const raw = data.repository?.pullRequest;
  if (!raw) throw new Error(`${repo}#${number} wasn't found`);
  return toDetail(raw, data.viewer);
}

/** The fields of `PULSE_FIELDS`, which the whole pull request has too. */
export type RawPulse = {
  updatedAt: string;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  mergeable: string;
  mergeStateStatus: string;
  reviewDecision: string | null;
  viewerCanUpdateBranch: boolean;
  reviewThreads: { nodes: { isResolved: boolean }[] };
  commits: {
    nodes: {
      commit: {
        oid: string;
        deployments: { nodes: { state: string; latestStatus: { state: string } | null }[] };
        statusCheckRollup: {
          state: string;
          contexts: { nodes: ({ __typename: "CheckRun"; id: string; status: string; conclusion: string | null } | { __typename: "StatusContext"; id: string; state: string })[] };
        } | null;
      };
    }[];
  };
};

/** A pull request's pulse: equal for as long as nothing that's shown of it changed. */
export function toPulse(raw: RawPulse): string {
  const commit = raw.commits.nodes[0]?.commit;
  const checks = (commit?.statusCheckRollup?.contexts.nodes ?? []).map((c) => (c.__typename === "CheckRun" ? `${c.id}:${c.status}:${c.conclusion}` : `${c.id}:${c.state}`));
  return JSON.stringify([
    raw.updatedAt,
    raw.state,
    raw.isDraft,
    raw.headRefOid,
    raw.mergeable,
    raw.mergeStateStatus,
    raw.reviewDecision,
    raw.viewerCanUpdateBranch,
    raw.reviewThreads.nodes.length,
    raw.reviewThreads.nodes.filter((t) => t.isResolved).length,
    commit?.oid ?? null,
    commit?.statusCheckRollup?.state ?? null,
    // In any order: GitHub needn't list them the same way twice.
    checks.sort(),
    (commit?.deployments.nodes ?? []).map((d) => `${d.state}:${d.latestStatus?.state ?? ""}`).sort(),
  ]);
}

/** The pull request's pulse as GitHub has it now; null if it's gone. A third of the price of reading it whole. */
export async function fetchPullPulse(repo: string, number: number): Promise<string | null> {
  const [owner, name] = repo.split("/");
  const data = await githubQuery<{ rateLimit?: RawBudget | null; repository: { pullRequest: RawPulse | null } | null }>(PULSE_QUERY, { owner, name, number });
  noteBudget(data.rateLimit);
  const raw = data.repository?.pullRequest;
  return raw ? toPulse(raw) : null;
}

const toComment = (c: RawComment): Comment => ({
  id: c.id,
  author: toActor(c.author),
  body: c.body,
  bodyHtml: c.bodyHTML,
  createdAt: c.createdAt,
  url: c.url,
  minimized: c.isMinimized,
  reactions: (c.reactionGroups ?? [])
    .filter((g) => g.reactors.totalCount > 0)
    .map((g) => ({ content: g.content, count: g.reactors.totalCount, viewerHasReacted: g.viewerHasReacted })),
});

export function toCheck(c: RawContext): Check {
  if (c.__typename === "StatusContext") {
    // Statuses name their app first: "Vercel – auth", "ci/circleci: build".
    const split = /^(.+?)\s+[–—-]\s+(.+)$/.exec(c.context) ?? /^(.+?)[:/]\s*(.+)$/.exec(c.context);
    return {
      id: c.id,
      name: split ? split[2] : c.context,
      group: split ? split[1] : "Statuses",
      status: ({ SUCCESS: "success", FAILURE: "failure", ERROR: "failure", PENDING: "pending", EXPECTED: "pending" } as const)[
        c.state
      ] ?? "neutral",
      description: c.description,
      url: c.targetUrl,
      required: c.isRequired,
      startedAt: c.createdAt,
      completedAt: c.state === "PENDING" || c.state === "EXPECTED" ? null : c.createdAt,
      job: null,
      run: null,
    };
  }
  const workflow = c.checkSuite?.workflowRun?.workflow.name;
  // Jobs of reusable workflows are named "Caller / job": the caller is the workflow.
  const name = workflow && c.name.startsWith(`${workflow} / `) ? c.name.slice(workflow.length + 3) : c.name;
  return {
    id: c.id,
    name,
    group: workflow ?? c.checkSuite?.app?.name ?? "Checks",
    status: checkRunStatus(c.status, c.conclusion),
    description: null,
    url: c.detailsUrl,
    required: c.isRequired,
    startedAt: c.startedAt,
    completedAt: c.completedAt,
    // A GitHub Actions check run is its job: they share their number.
    job: c.checkSuite?.app?.name === "GitHub Actions" ? c.databaseId : null,
    run: c.checkSuite?.workflowRun?.databaseId ?? null,
  };
}

function checkRunStatus(status: string, conclusion: string | null): CheckStatus {
  if (status !== "COMPLETED") return "pending";
  switch (conclusion) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
    case "ACTION_REQUIRED":
      return "failure";
    case "CANCELLED":
      return "cancelled";
    case "SKIPPED":
      return "skipped";
    default:
      return "neutral";
  }
}

/** The ways the repository allows merging, the one the viewer last used first, as GitHub offers it. */
function mergeMethods(repo: RawDetail["repository"]): MergeMethod[] {
  const allowed = (["MERGE", "SQUASH", "REBASE"] as const).filter(
    (m) => ({ MERGE: repo.mergeCommitAllowed, SQUASH: repo.squashMergeAllowed, REBASE: repo.rebaseMergeAllowed })[m],
  );
  return allowed.sort((a, b) => Number(b === repo.viewerDefaultMergeMethod) - Number(a === repo.viewerDefaultMergeMethod));
}

export function toDetail(raw: RawDetail, viewer: PullDetail["viewer"]): PullDetail {
  const commit = raw.commits.nodes[0]?.commit;
  const checks = (commit?.statusCheckRollup?.contexts.nodes ?? []).map(toCheck);
  const comments = raw.comments.nodes.map(toComment);
  const reviews: Review[] = raw.reviews.nodes.map((r) => ({
    ...toComment(r),
    createdAt: r.submittedAt ?? r.createdAt,
    state: (lower<ReviewState>(r.state) ?? "commented") as ReviewState,
    lineComments: r.comments.totalCount,
  }));
  const threads: Thread[] = raw.reviewThreads.nodes
    .filter((t) => t.comments.nodes.length > 0)
    .map((t) => ({
      id: t.id,
      path: t.path,
      line: t.line,
      startLine: t.originalStartLine,
      side: t.diffSide,
      diffHunk: t.hunk.nodes[0]?.diffHunk ?? null,
      resolved: t.isResolved,
      outdated: t.isOutdated,
      canResolve: t.viewerCanResolve,
      canUnresolve: t.viewerCanUnresolve,
      comments: t.comments.nodes.map(toComment),
    }));
  const pendingReviewers: Reviewer[] = raw.reviewRequests.nodes
    .map((r) => r.requestedReviewer)
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => ({ name: r.login ?? r.name ?? "?", avatarUrl: r.avatarUrl ?? null, isTeam: r.__typename === "Team" }));
  return {
    id: raw.id,
    repo: raw.repository.nameWithOwner,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    body: raw.body,
    bodyHtml: raw.bodyHTML,
    state: (lower(raw.state) ?? "open") as PullDetail["state"],
    draft: raw.isDraft,
    author: toActor(raw.author),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    headRef: raw.headRefName,
    headOwner: raw.headRepositoryOwner?.login ?? raw.repository.nameWithOwner.split("/")[0],
    baseRef: raw.baseRefName,
    additions: raw.additions,
    deletions: raw.deletions,
    changedFiles: raw.changedFiles,
    commitCount: raw.allCommits.totalCount,
    // GitHub no longer says when a commit was pushed, but creates its first check suite right then.
    headCommit: commit ? { oid: commit.oid, date: commit.committedDate, pushedAt: commit.checkSuites?.nodes[0]?.createdAt ?? null } : null,
    reviewDecision: lower<ReviewDecision>(raw.reviewDecision),
    mergeable: (lower(raw.mergeable) ?? "unknown") as PullDetail["mergeable"],
    mergeState: lower<MergeState>(raw.mergeStateStatus) ?? "unknown",
    canEdit: raw.viewerCanUpdate,
    canUpdateBranch: raw.viewerCanUpdateBranch,
    canMerge: ["WRITE", "MAINTAIN", "ADMIN"].includes(raw.repository.viewerPermission ?? ""),
    canBypass: raw.viewerCanMergeAsAdmin,
    mergeMethods: mergeMethods(raw.repository),
    commitMessages: {
      squashTitle: raw.repository.squashMergeCommitTitle,
      squashBody: raw.repository.squashMergeCommitMessage,
      mergeTitle: raw.repository.mergeCommitTitle,
      mergeBody: raw.repository.mergeCommitMessage,
    },
    labels: raw.labels.nodes,
    assignees: raw.assignees.nodes.map((a) => ({ id: a.id, login: a.login, avatarUrl: a.avatarUrl, isBot: false })),
    viewer,
    pendingReviewers,
    verdicts: raw.latestOpinionatedReviews.nodes
      .map((v) => ({ author: toActor(v.author)!, state: (lower<ReviewState>(v.state) ?? "commented") as ReviewState, submittedAt: v.submittedAt }))
      .filter((v) => v.author),
    comments,
    reviews,
    threads,
    checks,
    checkState: lower<RollupState>(commit?.statusCheckRollup?.state),
    previews: findPreviews(comments, checks, commit?.deployments.nodes ?? []),
    stack: toStack(raw.stack, raw.stackEntry),
    pulse: toPulse(raw),
  };
}

const LABELS_QUERY = `
query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, after: $after, orderBy: { field: NAME, direction: ASC }) {
      nodes { id name color description }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

type LabelsPage = { repository: { labels: { nodes: Required<Label>[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null };

const LABEL_USE_QUERY = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(last: 100) { nodes { labels(first: 20) { nodes { id } } } }
  }
}`;

type LabelUsePage = { repository: { pullRequests: { nodes: { labels: { nodes: { id: string }[] } }[] } } | null };

/** Every label of `repo`, by name, with how many of its last 100 pull requests have it. */
export async function fetchRepoLabels(repo: string): Promise<RepoLabel[]> {
  const [owner, name] = repo.split("/");
  const labels: Required<Label>[] = [];
  let after: string | null = null;
  // Ten pages is a thousand labels: more than any repository should have.
  for (let page = 0; page < 10; page++) {
    const data: LabelsPage = await githubQuery<LabelsPage>(LABELS_QUERY, after ? { owner, name, after } : { owner, name });
    const found = data.repository?.labels;
    if (!found) break;
    labels.push(...found.nodes);
    if (!found.pageInfo.hasNextPage || !found.pageInfo.endCursor) break;
    after = found.pageInfo.endCursor;
  }
  // Without the counts the labels are still worth having.
  const uses = new Map<string, number>();
  const recent = await githubQuery<LabelUsePage>(LABEL_USE_QUERY, { owner, name }).catch(() => null);
  for (const pull of recent?.repository?.pullRequests.nodes ?? []) for (const { id } of pull.labels.nodes) uses.set(id, (uses.get(id) ?? 0) + 1);
  return labels.map((label) => ({ ...label, uses: uses.get(label.id) ?? 0 }));
}

type RawReference =
  | { __typename: "PullRequest"; title: string; state: string; isDraft: boolean; commits: RawListPull["commits"] }
  | { __typename: "Issue"; title: string; state: string; stateReason: string | null };

export function toReference(raw: RawReference): Reference {
  if (raw.__typename === "Issue")
    return {
      kind: "issue",
      title: raw.title,
      state: raw.state === "OPEN" ? "open" : raw.stateReason === "NOT_PLANNED" ? "not_planned" : "completed",
      checks: null,
    };
  const state = raw.state === "MERGED" ? "merged" : raw.state === "CLOSED" ? "closed" : raw.isDraft ? "draft" : "open";
  const open = state === "open" || state === "draft";
  return { kind: "pull", title: raw.title, state, checks: open ? lower(raw.commits.nodes[0]?.commit.statusCheckRollup?.state) : null };
}

/**
 * Pull requests and issues by "owner/repo#number", in one query: a description can link to many.
 * One that's gone or private comes back missing.
 */
export async function fetchReferences(keys: string[]): Promise<Map<string, Reference>> {
  const variables: Record<string, string | number> = {};
  const params: string[] = [];
  const fields = keys.map((key, i) => {
    const [repo, number] = key.split("#");
    const [owner, name] = repo.split("/");
    Object.assign(variables, { [`o${i}`]: owner, [`n${i}`]: name, [`i${i}`]: Number(number) });
    params.push(`$o${i}: String!, $n${i}: String!, $i${i}: Int!`);
    return `r${i}: repository(owner: $o${i}, name: $n${i}) { issueOrPullRequest(number: $i${i}) {
      __typename
      ... on PullRequest { title state isDraft commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
      ... on Issue { title state stateReason }
    } }`;
  });
  const data = await githubQuery<Record<string, { issueOrPullRequest: RawReference | null } | null>>(
    `query(${params.join(", ")}) { ${fields.join("\n")} }`,
    variables,
  );
  const found = new Map<string, Reference>();
  keys.forEach((key, i) => {
    const raw = data?.[`r${i}`]?.issueOrPullRequest;
    if (raw) found.set(key, toReference(raw));
  });
  return found;
}

/** A file's text at `ref`. GitHub sends files of up to 1 MB this way. */
export async function fetchFileContents(repo: string, path: string, ref: string): Promise<string> {
  const encoded = path.split("/").map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  const file = await githubRest<{ content?: string; encoding?: string }>(`repos/${repo}/contents/${encoded.join("/")}?ref=${encodeURIComponent(ref)}`);
  if (file.encoding !== "base64" || file.content === undefined) throw new Error(`${path} is too large to expand`);
  const bytes = Uint8Array.from(atob(file.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
