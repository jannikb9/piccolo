// GitHub, for the README demo: answers the browser build's `/__github` requests (which the dev
// server would otherwise pass to the `gh` CLI, and so show real pull requests) with the chess
// repository's. Two pull requests are open there from the start, and the story's joins them once
// the reviewer creates it (`publish`).
import { LISTS_CACHE } from "../pulls/lib/queries";
import { GITHUB, BRANCH, COMMITS, PULL } from "./story";

// The app opens with the lists it fetched last, which in this browser may be real ones.
localStorage.removeItem(LISTS_CACHE);

const circle = (fill: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="32" fill="${fill}"/></svg>`)}`;

const empty = { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null } };
const viewer = { id: "viewer", login: GITHUB.viewer, avatarUrl: circle("#2ea043"), __typename: "User", organizations: empty };
const teammate = { login: "sam", avatarUrl: circle("#8957e5"), __typename: "User" };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

type Listed = { number: number; title: string; branch: string; author: typeof teammate; minutes: number; draft?: boolean; checks: string | null; decision?: string };

const listed = ({ number, title, branch, author, minutes, draft = false, checks, decision }: Listed) => ({
  id: `pull-${number}`,
  number,
  title,
  url: `https://github.com/${GITHUB.repo}/pull/${number}`,
  isDraft: draft,
  state: "OPEN",
  createdAt: ago(minutes + 30),
  updatedAt: ago(minutes),
  mergedAt: null,
  headRefName: branch,
  repository: { nameWithOwner: GITHUB.repo },
  author,
  reviewDecision: decision ?? null,
  totalCommentsCount: 0,
  labels: empty,
  reviewThreads: empty,
  commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks } : null } }] },
  reviewRequests: empty,
  latestOpinionatedReviews: empty,
  stack: null,
  stackEntry: null,
});

const MINE: Listed = { number: 38, title: "Show legal moves on hover", branch: "feat/legal-moves", author: viewer, minutes: 95, checks: "SUCCESS", decision: "APPROVED" };
const TO_REVIEW: Listed = { number: 40, title: "Detect checkmate", branch: "feat/checkmate", author: teammate, minutes: 40, checks: "SUCCESS", decision: "REVIEW_REQUIRED" };
const story = (): Listed => ({ number: GITHUB.number, title: PULL.title, branch: BRANCH, author: viewer, minutes: 0, draft: true, checks: "PENDING" });

/** When the story's pull request was created on GitHub, if it has been. */
let published: number | null = null;

/** The story's pull request is on GitHub from here on. */
export function publish() {
  published = Date.now();
}

/** A check that started with the pull request and is still running. */
const check = () => ({
  __typename: "CheckRun",
  id: "check-1",
  databaseId: 1,
  name: "test",
  status: "IN_PROGRESS",
  conclusion: null,
  detailsUrl: null,
  startedAt: new Date(published ?? Date.now()).toISOString(),
  completedAt: null,
  isRequired: true,
  checkSuite: { app: { name: "GitHub Actions" }, workflowRun: { databaseId: 1, workflow: { name: "CI" } } },
});

/** The story's pull request in full, as a draft just created. */
function detail() {
  const now = new Date(published ?? Date.now()).toISOString();
  return {
    ...listed(story()),
    createdAt: now,
    updatedAt: now,
    body: PULL.body,
    bodyHTML: `<p>${PULL.body}</p>`,
    headRefOid: "6df1a5a0c2",
    mergeable: "MERGEABLE",
    mergeStateStatus: "DRAFT",
    viewerCanUpdate: true,
    viewerCanUpdateBranch: false,
    viewerCanMergeAsAdmin: false,
    repository: {
      nameWithOwner: GITHUB.repo,
      defaultBranchRef: { name: "main" },
      viewerPermission: "ADMIN",
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: true,
      viewerDefaultMergeMethod: "SQUASH",
      squashMergeCommitTitle: "PR_TITLE",
      squashMergeCommitMessage: "PR_BODY",
      mergeCommitTitle: "MERGE_MESSAGE",
      mergeCommitMessage: "PR_TITLE",
    },
    headRepositoryOwner: { login: GITHUB.viewer },
    baseRefName: "main",
    additions: 28,
    deletions: 0,
    changedFiles: 2,
    allCommits: { totalCount: 2 },
    comments: empty,
    reviews: empty,
    commits: {
      nodes: [
        {
          commit: {
            oid: "6df1a5a0c2",
            message: COMMITS.v2,
            committedDate: now,
            authoredDate: now,
            additions: 4,
            deletions: 1,
            parents: { totalCount: 1 },
            author: { name: "Claude", email: null, avatarUrl: null, user: null },
            checkSuites: { nodes: [{ createdAt: now }] },
            deployments: empty,
            statusCheckRollup: { state: "PENDING", contexts: { nodes: [check()] } },
          },
        },
      ],
      pageInfo: empty.pageInfo,
    },
  };
}

/** What GitHub would answer to `query`: the lists by what they search for, and the story's pull request by number. */
function answer(query: string) {
  const search = /search\(query: "([^"]*)"/.exec(query)?.[1] ?? "";
  let nodes: unknown[] = [];
  if (search.includes("is:open") && search.includes(" author:@me")) nodes = [...(published ? [listed(story())] : []), listed(MINE)];
  else if (search.includes("user-review-requested:@me")) nodes = [listed(TO_REVIEW)];
  const pull = published ? detail() : null;
  const repository = { pullRequest: pull, labels: empty, pullRequests: empty };
  return {
    rateLimit: { remaining: 5000, limit: 5000, resetAt: new Date(Date.now() + 3_600_000).toISOString() },
    viewer,
    search: { nodes },
    // The searches the sidebar runs side by side, under the names it gives them.
    involves: { nodes: [] },
    reviewed: { nodes: [] },
    repository,
    p0: repository,
  };
}

const fetchPage = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, location.href).pathname;
  if (!path.startsWith("/__github")) return fetchPage(input, init);
  const request = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
  // Files, logs and changes aren't part of the story.
  const data = path === "/__github" ? answer(request.query ?? "") : path === "/__github/rest" ? [] : null;
  return new Response(JSON.stringify({ data }), { headers: { "content-type": "application/json" } });
};
