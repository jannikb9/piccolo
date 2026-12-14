import { describe, expect, it } from "vitest";
import { groupPullLists, toCheck, toReference } from "./github";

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
      assigned: { nodes: [pull("p4", "2026-01-02")] },
      commented: { nodes: [pull("p4", "2026-01-02"), pull("p5", "2026-01-03"), pull("p3", "2026-01-05")] },
      reviewed: { nodes: [{}] },
    } as never);
    expect(lists.mine.map((p) => p.id)).toEqual(["p1"]);
    expect(lists.reviewRequested.map((p) => [p.id, p.reasons])).toEqual([["p2", ["review-requested"]]]);
    // p3 only asks a team of the viewer's for a review: it's listed because they commented.
    expect(lists.involved.map((p) => [p.id, p.reasons])).toEqual([
      ["p3", ["commented"]],
      ["p5", ["commented"]],
      ["p4", ["assigned", "commented"]],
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
