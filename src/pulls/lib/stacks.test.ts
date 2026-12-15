import { describe, expect, it } from "vitest";
import type { Check, PullDetail, StackLayer } from "../types";
import { toStack } from "./github";
import { mergeability, stackBelow, stackUrl } from "./stacks";

const passed: Check = {
  id: "c",
  name: "test",
  group: "CI",
  status: "success",
  description: null,
  url: null,
  required: true,
  startedAt: null,
  completedAt: null,
  job: null,
  run: null,
};

const layer = (number: number, position: number, more: Partial<StackLayer> = {}): StackLayer => ({
  number,
  position,
  title: `Layer ${position}`,
  url: `https://github.com/o/r/pull/${number}`,
  state: "open",
  draft: false,
  headRef: `b${position}`,
  checks: "success",
  reviewDecision: "approved",
  mergeState: "clean",
  ...more,
});

/** Layer 3 of a stack of three, ready to merge on its own. */
const pull = (layers: StackLayer[] | null, more: Partial<PullDetail> = {}): PullDetail =>
  ({
    number: 3,
    state: "open",
    draft: false,
    headCommit: { oid: "a".repeat(40), date: "", pushedAt: null },
    mergeMethods: ["SQUASH"],
    checks: [passed],
    mergeState: "clean",
    canMerge: true,
    canBypass: false,
    stack: layers && { number: 9, size: layers.length, position: 3, base: "main", layers },
    ...more,
  }) as PullDetail;

describe("stackBelow", () => {
  it("is the open layers below, bottom first", () => {
    const layers = [layer(1, 1, { state: "merged" }), layer(2, 2), layer(3, 3), layer(4, 4)];
    expect(stackBelow(pull(layers)).map((l) => l.number)).toEqual([2]);
    expect(stackBelow(pull(null))).toEqual([]);
  });
});

describe("mergeability", () => {
  const layers = (two: Partial<StackLayer> = {}) => [layer(1, 1, { state: "merged" }), layer(2, 2, two), layer(3, 3)];

  it("merges as before outside a stack", () => {
    expect(mergeability(pull(null))).toMatchObject({ canMerge: true, canBypass: false, below: [] });
    expect(mergeability(pull(null, { checks: [] })).canMerge).toBe(false);
    expect(mergeability(pull(null, { mergeState: "blocked", canBypass: true }))).toMatchObject({ canMerge: false, canBypass: true });
    expect(mergeability(pull(null, { mergeState: "dirty", canBypass: true }))).toMatchObject({ canMerge: false, canBypass: false });
  });

  it("waits for the open layers below, which merge with it", () => {
    expect(mergeability(pull(layers()))).toMatchObject({ canMerge: true, below: [{ number: 2 }] });
    expect(mergeability(pull(layers({ checks: "pending" }))).canMerge).toBe(false);
    expect(mergeability(pull(layers({ checks: null }))).canMerge).toBe(false);
    expect(mergeability(pull(layers({ draft: true }))).canMerge).toBe(false);
    // A merged layer below is no longer in the way.
    expect(mergeability(pull(layers({ state: "merged", checks: "failure" }))).canMerge).toBe(true);
  });

  it("bypasses rules for a layer below only where the viewer may, and never conflicts", () => {
    expect(mergeability(pull(layers({ mergeState: "blocked" })))).toMatchObject({ canMerge: false, canBypass: false });
    expect(mergeability(pull(layers({ mergeState: "blocked" }), { canBypass: true }))).toMatchObject({ canMerge: false, canBypass: true });
    expect(mergeability(pull(layers({ mergeState: "dirty" }), { canBypass: true }))).toMatchObject({ canMerge: false, canBypass: false });
  });
});

describe("toStack", () => {
  const entry = (position: number, number: number, state = "OPEN") => ({
    position,
    pullRequest: {
      number,
      title: `#${number}`,
      url: "",
      state,
      isDraft: false,
      headRefName: `b${number}`,
      reviewDecision: "REVIEW_REQUIRED",
      mergeStateStatus: "BLOCKED",
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] },
    },
  });

  it("reads the layers bottom first, and the pull request's place", () => {
    const raw = { number: 5039, size: 2, baseRefName: "main", entries: { nodes: [entry(2, 5038), entry(1, 4772, "MERGED"), { position: 3, pullRequest: null }] } };
    const stack = toStack(raw, { position: 2 })!;
    expect(stack).toMatchObject({ number: 5039, size: 2, position: 2, base: "main" });
    expect(stack.layers.map((l) => [l.position, l.number, l.state, l.checks, l.mergeState])).toEqual([
      [1, 4772, "merged", "pending", "blocked"],
      [2, 5038, "open", "pending", "blocked"],
    ]);
    expect(toStack(null, null)).toBeNull();
  });
});

describe("stackUrl", () => {
  it("is the stack's page in its repository, by the stack's number", () => {
    expect(stackUrl("getcircuit/backend-services", { number: 5124 })).toBe("https://github.com/getcircuit/backend-services/stack/5124");
  });
});
