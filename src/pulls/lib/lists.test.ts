import { describe, expect, it } from "vitest";
import type { PullLists, PullSummary } from "../types";
import { addedElsewhere, arrangePulls, groupStacks } from "./lists";

const pull = (id: string, title = id, labels: string[] = [], updatedAt = "2026-01-01"): PullSummary =>
  ({ id, repo: "o/r", number: 1, title, author: null, labels: labels.map((name) => ({ name, color: "fff" })), reasons: ["author"], updatedAt }) as unknown as PullSummary;

describe("arrangePulls", () => {
  it("lists dismissed pull requests apart, filtered like the rest", () => {
    const lists: PullLists = { viewer: "me", mine: [pull("a", "Fix login"), pull("b", "Old thing")], reviewRequested: [pull("c")], involved: [], added: [] };
    const { sections, dismissed } = arrangePulls(lists, "", { b: true, c: true });
    expect(sections.map((s) => s.pulls.map((p) => p.id))).toEqual([["a"], [], [], [], []]);
    expect(dismissed.map((p) => p.id)).toEqual(["b", "c"]);
    expect(arrangePulls(lists, "old", { b: true }).dismissed.map((p) => p.id)).toEqual(["b"]);
    expect(arrangePulls(lists, "login", { b: true }).dismissed).toEqual([]);
  });

  it("lists pull requests labelled prototype under Prototypes, from every list", () => {
    const lists: PullLists = {
      viewer: "me",
      mine: [pull("a"), pull("b", "b", ["Prototype"], "2026-01-02")],
      reviewRequested: [pull("c", "c", ["prototype"], "2026-01-03")],
      involved: [pull("d", "d", ["prototypes"])],
      added: [],
    };
    const { sections } = arrangePulls(lists, "", {});
    expect(Object.fromEntries(sections.map((s) => [s.key, s.pulls.map((p) => p.id)]))).toEqual({
      mine: ["a"],
      reviewRequested: [],
      involved: ["d"],
      added: [],
      prototypes: ["c", "b"],
    });
    expect(arrangePulls(lists, "", { c: true }).sections.at(-1)!.pulls.map((p) => p.id)).toEqual(["b"]);
  });

  it("lists pull requests added by hand under Added, unless another list has them", () => {
    const lists: PullLists = {
      viewer: "me",
      mine: [pull("a")],
      reviewRequested: [],
      involved: [],
      added: [pull("a"), pull("x", "Old fix", ["prototype"]), pull("y", "Other")],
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
    };
    const ids = (key: string) => arrangePulls(lists, "", {}).sections.find((s) => s.key === key)!.pulls.map((p) => p.id);
    expect(ids("mine")).toEqual(["new", "a"]);
    expect(ids("added")).toEqual(["merged", "theirs"]);
  });
});

describe("addedElsewhere", () => {
  it("finds the added pull requests another list has now", () => {
    const at = (id: string, number: number) => ({ ...pull(id), number });
    const lists: PullLists = { viewer: "me", mine: [at("a", 1)], reviewRequested: [], involved: [at("b", 2)], added: [at("a", 1), at("b", 2), at("c", 3)] };
    expect(addedElsewhere(lists)).toEqual(["o/r#1", "o/r#2"]);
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
