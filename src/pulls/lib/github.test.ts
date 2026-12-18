import { describe, expect, it } from "vitest";
import { groupPullLists, toCheck, toPulse, toReference, type RawPulse } from "./github";

const pull = (id: string, updatedAt: string) => ({
  id,
  number: Number(id.slice(1)),
  title: id,
  url: "",
  isDraft: false,
  createdAt: updatedAt,
  updatedAt,
  headRefName: "feat",
  repository: { nameWithOwner: "o/r" },
  author: { login: "someone", __typename: "User" },
  reviewDecision: "APPROVED",
  totalCommentsCount: 2,
  labels: { nodes: [] },
  reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  reviewRequests: { nodes: [{ requestedReviewer: { name: "web" } }] },
  latestOpinionatedReviews: { nodes: [{ author: { login: "ann" }, state: "APPROVED" }] },
});

describe("pull lists", () => {
  it("files each pull request once, by what involves the viewer", () => {
    const lists = groupPullLists({
      viewer: { login: "me" },
      mine: { nodes: [pull("p1", "2026-01-01")] },
      userReview: { nodes: [pull("p2", "2026-01-01")] },
      commented: { nodes: [pull("p4", "2026-01-02"), pull("p5", "2026-01-03"), pull("p3", "2026-01-05")] },
      reviewed: { nodes: [{}] },
    } as never);
    expect(lists.mine.map((p) => p.id)).toEqual(["p1"]);
    expect(lists.reviewRequested.map((p) => [p.id, p.reasons])).toEqual([["p2", ["review-requested"]]]);
    // p3 only asks a team of the viewer's for a review: it's listed because they commented.
    expect(lists.involved.map((p) => [p.id, p.reasons])).toEqual([
      ["p3", ["commented"]],
      ["p5", ["commented"]],
      ["p4", ["commented"]],
    ]);
    expect(lists.mine[0]).toMatchObject({ checks: "failure", reviewDecision: "approved", unresolvedThreads: 1, pendingReviewers: ["web"], approvedBy: ["ann"] });
  });

  it("names checks by their workflow and statuses by their app", () => {
    const run = toCheck({
      __typename: "CheckRun",
      id: "1",
      databaseId: 139395162198,
      name: "Validate PR / Validate types",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      isRequired: true,
      checkSuite: { app: { name: "GitHub Actions" }, workflowRun: { databaseId: 45667577889, workflow: { name: "Validate PR" } } },
    });
    expect([run.group, run.name, run.status, run.job, run.run]).toEqual(["Validate PR", "Validate types", "success", 139395162198, 45667577889]);
    const status = toCheck({ __typename: "StatusContext", id: "2", context: "Vercel – auth-dev", state: "PENDING", targetUrl: null, description: null, createdAt: "", isRequired: false });
    expect([status.group, status.name, status.status, status.job]).toEqual(["Vercel", "auth-dev", "pending", null]);
  });

  it("counts a run with a conclusion as finished, even when GitHub still says it's in progress", () => {
    const run = (status: string, conclusion: string | null) =>
      toCheck({
        __typename: "CheckRun",
        id: "1",
        databaseId: 1,
        name: "Validate GitHub Actions workflows",
        status,
        conclusion,
        detailsUrl: null,
        startedAt: "2026-12-17T18:47:38Z",
        completedAt: "2026-12-17T18:47:47Z",
        isRequired: false,
        checkSuite: null,
      }).status;
    expect(run("IN_PROGRESS", "SUCCESS")).toBe("success");
    expect(run("IN_PROGRESS", null)).toBe("pending");
    expect(run("QUEUED", null)).toBe("pending");
  });
});

describe("toReference", () => {
  const pull = { __typename: "PullRequest" as const, title: "Fix it", isDraft: false, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } };
  it("tells open, draft, merged and closed pull requests apart, with CI only while open", () => {
    expect(toReference({ ...pull, state: "OPEN" })).toEqual({ kind: "pull", title: "Fix it", state: "open", checks: "failure" });
    expect(toReference({ ...pull, state: "OPEN", isDraft: true }).state).toBe("draft");
    expect(toReference({ ...pull, state: "MERGED" })).toMatchObject({ state: "merged", checks: null });
    expect(toReference({ ...pull, state: "CLOSED" }).state).toBe("closed");
  });
  it("tells why an issue was closed", () => {
    const issue = { __typename: "Issue" as const, title: "Bug", state: "CLOSED", stateReason: "NOT_PLANNED" };
    expect(toReference(issue).state).toBe("not_planned");
    expect(toReference({ ...issue, stateReason: "COMPLETED" }).state).toBe("completed");
    expect(toReference({ ...issue, state: "OPEN", stateReason: null })).toMatchObject({ kind: "issue", state: "open" });
  });
});

describe("a pull request's pulse", () => {
  const raw = (over: Partial<RawPulse> = {}, checks: RawPulse["commits"]["nodes"][0]["commit"]["statusCheckRollup"] = null): RawPulse => ({
    updatedAt: "2026-01-01T00:00:00Z",
    state: "OPEN",
    isDraft: false,
    headRefOid: "a1",
    mergeable: "MERGEABLE",
    mergeStateStatus: "BLOCKED",
    reviewDecision: null,
    viewerCanUpdateBranch: false,
    reviewThreads: { nodes: [{ isResolved: false }] },
    commits: { nodes: [{ commit: { oid: "a1", deployments: { nodes: [] }, statusCheckRollup: checks } }] },
    ...over,
  });
  const run = (id: string, status: string, conclusion: string | null = null) => ({ __typename: "CheckRun" as const, id, status, conclusion });
  const rollup = (...nodes: ReturnType<typeof run>[]) => ({ state: "PENDING", contexts: { nodes } });

  it("is the same for the same state, in whatever order GitHub lists its checks", () => {
    const a = toPulse(raw({}, rollup(run("c1", "IN_PROGRESS"), run("c2", "COMPLETED", "SUCCESS"))));
    const b = toPulse(raw({}, rollup(run("c2", "COMPLETED", "SUCCESS"), run("c1", "IN_PROGRESS"))));
    expect(a).toBe(b);
    // What the whole pull request has besides doesn't count.
    expect(toPulse({ ...raw({}, rollup(run("c1", "IN_PROGRESS"), run("c2", "COMPLETED", "SUCCESS"))), title: "Another" } as RawPulse)).toBe(a);
  });

  it("changes with a check, a push, a comment, a resolved thread and whether it can merge", () => {
    const before = toPulse(raw({}, rollup(run("c1", "IN_PROGRESS"))));
    const changes: RawPulse[] = [
      raw({}, rollup(run("c1", "COMPLETED", "FAILURE"))),
      raw({}, rollup(run("c1", "IN_PROGRESS"), run("c2", "QUEUED"))),
      raw({ headRefOid: "b2" }, rollup(run("c1", "IN_PROGRESS"))),
      raw({ updatedAt: "2026-01-01T00:00:05Z" }, rollup(run("c1", "IN_PROGRESS"))),
      raw({ reviewThreads: { nodes: [{ isResolved: true }] } }, rollup(run("c1", "IN_PROGRESS"))),
      raw({ mergeStateStatus: "BEHIND", viewerCanUpdateBranch: true }, rollup(run("c1", "IN_PROGRESS"))),
      raw({}, null),
    ];
    for (const changed of changes) expect(toPulse(changed)).not.toBe(before);
  });
});
