import { describe, expect, it } from "vitest";
import type { PullLists, PullSummary } from "../types";
import { addedElsewhere, arrangePulls, groupStacks, mergedSince, SORTS, type PullSort } from "./lists";

const pull = (id: string, title = id, labels: string[] = [], updatedAt = "2026-01-01"): PullSummary =>
  ({ id, repo: "o/r", number: 1, title, author: null, labels: labels.map((name) => ({ name, color: "fff" })), reasons: ["author"], updatedAt }) as unknown as PullSummary;

describe("arrangePulls", () => {
  it("lists dismissed pull requests apart, filtered like the rest", () => {
    const lists: PullLists = { viewer: "me", mine: [pull("a", "Fix login"), pull("b", "Old thing")], reviewRequested: [pull("c")], involved: [], added: [], merged: [] };
    const { sections, dismissed } = arrangePulls(lists, "", { b: true, c: true });
    expect(sections.map((s) => s.pulls.map((p) => p.id))).toEqual([["a"], [], [], [], []]);
    expect(dismissed.map((p) => p.id)).toEqual(["b", "c"]);
    expect(arrangePulls(lists, "old", { b: true }).dismissed.map((p) => p.id)).toEqual(["b"]);
    expect(arrangePulls(lists, "login", { b: true }).dismissed).toEqual([]);
  });

  it("lists the ones waiting for a review first under My reviews, then the others", () => {
    const lists: PullLists = { viewer: "me", mine: [], reviewRequested: [pull("c")], involved: [pull("d", "d", [], "2026-01-05"), pull("c")], added: [], merged: [] };
    const reviews = arrangePulls(lists, "", {}).sections.find((s) => s.key === "involved")!;
    expect(reviews.title).toBe("My reviews");
    expect(reviews.pulls.map((p) => p.id)).toEqual(["c", "d"]);
  });

  it("lists pull requests labelled prototype under Prototypes, from every list", () => {
    const lists: PullLists = {
      viewer: "me",
      mine: [pull("a"), pull("b", "b", ["Prototype"], "2026-01-02")],
      reviewRequested: [pull("c", "c", ["prototype"], "2026-01-03")],
      involved: [pull("d", "d", ["prototypes"])],
      added: [],
      merged: [],
    };
    const { sections } = arrangePulls(lists, "", {});
    expect(Object.fromEntries(sections.map((s) => [s.key, s.pulls.map((p) => p.id)]))).toEqual({
      mine: ["a"],
      involved: ["d"],
      added: [],
      prototypes: ["c", "b"],
      merged: [],
    });
    expect(arrangePulls(lists, "", { c: true }).sections.find((s) => s.key === "prototypes")!.pulls.map((p) => p.id)).toEqual(["b"]);
  });

  it("lists pull requests added by hand under Added, unless another list has them", () => {
    const lists: PullLists = {
      viewer: "me",
      mine: [pull("a")],
      reviewRequested: [],
      involved: [],
      added: [pull("a"), pull("x", "Old fix", ["prototype"]), pull("y", "Other")],
      merged: [],
    };
    const added = (filter: string, dismissed: Record<string, true> = {}) =>
      arrangePulls(lists, filter, dismissed).sections.find((s) => s.key === "added")!.pulls.map((p) => p.id);
    expect(added("")).toEqual(["x", "y"]);
    expect(added("", { x: true })).toEqual(["x", "y"]);
    expect(added("fix")).toEqual(["x"]);
    expect(arrangePulls(lists, "", {}).sections.find((s) => s.key === "prototypes")!.pulls).toEqual([]);
  });

  it("lists the viewer's own open pull requests added by hand with theirs, newest first", () => {
    const own = (id: string, updatedAt: string, state = "open") => ({ ...pull(id, id, [], updatedAt), state }) as PullSummary;
    const lists: PullLists = {
      viewer: "me",
      mine: [own("a", "2026-01-02")],
      reviewRequested: [],
      involved: [],
      added: [own("new", "2026-01-03"), own("merged", "2026-01-04", "merged"), { ...own("theirs", "2026-01-05"), reasons: [] }],
      merged: [],
    };
    const ids = (key: string) => arrangePulls(lists, "", {}).sections.find((s) => s.key === key)!.pulls.map((p) => p.id);
    expect(ids("mine")).toEqual(["new", "a"]);
    expect(ids("added")).toEqual(["theirs", "merged"]);
  });

  it("lists the viewer's merged pull requests since the range's start under Merged, and in no other list", () => {
    const merged = (id: string, mergedAt: string) => ({ ...pull(id), state: "merged", mergedAt }) as PullSummary;
    const lists: PullLists = {
      viewer: "me",
      // GitHub's search still has "b" open.
      mine: [pull("a"), pull("b")],
      reviewRequested: [],
      involved: [],
      added: [],
      merged: [merged("b", "2026-12-14T09:00:00"), merged("c", "2026-12-13T18:00:00"), merged("d", "2026-12-01T12:00:00")],
    };
    const now = new Date("2026-12-14T15:00:00");
    const ids = (range: "today" | "week", key: string) =>
      arrangePulls(lists, "", {}, mergedSince(range, now)).sections.find((s) => s.key === key)!.pulls.map((p) => p.id);
    expect(ids("today", "merged")).toEqual(["b"]);
    expect(ids("week", "merged")).toEqual(["b", "c"]);
    expect(ids("today", "mine")).toEqual(["a"]);
  });
});

describe("arrangePulls' order", () => {
  const at = (id: string, repo: string, createdAt: string, updatedAt: string, more: Partial<PullSummary> = {}) => ({ ...pull(id), repo, createdAt, updatedAt, ...more });
  const lists: PullLists = {
    viewer: "me",
    mine: [
      at("a", "zed/api", "2026-01-01", "2026-01-09"),
      at("b", "acme/web", "2026-01-03", "2026-01-08"),
      at("c", "acme/api", "2026-01-02", "2026-01-07"),
    ],
    reviewRequested: [at("waiting", "acme/web", "2026-01-01", "2026-01-01")],
    involved: [at("other", "acme/api", "2026-01-05", "2026-01-05")],
    added: [],
    merged: [
      at("m1", "acme/web", "2026-01-01", "2026-01-04", { mergedAt: "2026-01-04" }),
      // Commented on after it was merged.
      at("m2", "acme/api", "2026-01-02", "2026-01-06", { mergedAt: "2026-01-03" }),
    ],
  };
  const ids = (sort: PullSort, key: string) => arrangePulls(lists, "", {}, 0, sort).sections.find((s) => s.key === key)!.pulls.map((p) => p.id);

  it("sorts each section by last update, creation, or repository name and then last update", () => {
    expect(ids("updated", "mine")).toEqual(["a", "b", "c"]);
    expect(ids("created", "mine")).toEqual(["b", "c", "a"]);
    expect(ids("repo", "mine")).toEqual(["a", "c", "b"]);
  });

  it("takes merging as the last update under Merged", () => {
    expect(ids("updated", "merged")).toEqual(["m1", "m2"]);
    expect(ids("created", "merged")).toEqual(["m2", "m1"]);
    expect(ids("repo", "merged")).toEqual(["m2", "m1"]);
  });

  it("keeps the ones waiting for a review first in every order", () => {
    for (const { key } of SORTS) expect(ids(key, "involved")).toEqual(["waiting", "other"]);
  });
});

describe("addedElsewhere", () => {
  it("finds the added pull requests another list has now", () => {
    const at = (id: string, number: number) => ({ ...pull(id), number });
    const lists: PullLists = { viewer: "me", mine: [at("a", 1)], reviewRequested: [], involved: [at("b", 2)], added: [at("a", 1), at("b", 2), at("c", 3)], merged: [at("d", 4)] };
    lists.added.push(at("d", 4));
    expect(addedElsewhere(lists)).toEqual(["o/r#1", "o/r#2", "o/r#4"]);
  });
});

describe("groupStacks", () => {
  const layer = (id: string, stack: number, position: number, repo = "o/r") =>
    ({ id, repo, stack: { number: stack, position, size: 3 } }) as unknown as PullSummary;
  const plain = (id: string) => ({ id, repo: "o/r", stack: null }) as unknown as PullSummary;

  it("keeps a stack's layers together where its first is listed, top layer first", () => {
    const pulls = [plain("a"), layer("s1", 7, 1), plain("b"), layer("s3", 7, 3), layer("s2", 7, 2), plain("c")];
    expect(groupStacks(pulls).map((p) => p.id)).toEqual(["a", "s3", "s2", "s1", "b", "c"]);
  });

  it("tells stacks of different repositories apart, and leaves pull requests without one alone", () => {
    const pulls = [layer("x1", 7, 1), layer("y2", 7, 2, "o/other"), plain("a"), layer("x2", 7, 2), layer("y1", 7, 1, "o/other")];
    expect(groupStacks(pulls).map((p) => p.id)).toEqual(["x2", "x1", "y2", "y1", "a"]);
    // Lists cached before stacks were read have none.
    expect(groupStacks([{ id: "old", repo: "o/r" } as unknown as PullSummary]).map((p) => p.id)).toEqual(["old"]);
  });
});
