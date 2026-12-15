import { beforeEach, describe, expect, it } from "vitest";
import type { Check, PullDetail } from "../types";
import { expectChange, expired, noteRead, pulseDelay, resetWatch, useWatch, watched, type Watched } from "./watch";

const check = (status: Check["status"]) => ({ status }) as Check;

const pull = (over: Partial<PullDetail> = {}) =>
  ({ state: "open", checks: [], mergeable: "mergeable", mergeState: "clean", headCommit: { oid: "a1", date: "", pushedAt: null }, canUpdateBranch: true, ...over }) as PullDetail;

const watch = (over: Partial<Watched> = {}): Watched => ({
  pull: pull(),
  focused: true,
  expectingSince: null,
  hotUntil: 0,
  unknownSince: null,
  budget: "ok",
  now: 1_000_000,
  ...over,
});

describe("pulseDelay", () => {
  it("asks every half minute in front with nothing due, and rarely behind", () => {
    expect(pulseDelay(watch())).toBe(30_000);
    expect(pulseDelay(watch({ focused: false }))).toBe(300_000);
  });

  it("asks every 10 seconds while a check runs, every minute behind", () => {
    const running = pull({ checks: [check("success"), check("pending")] });
    expect(pulseDelay(watch({ pull: running }))).toBe(10_000);
    expect(pulseDelay(watch({ pull: running, focused: false }))).toBe(60_000);
  });

  it("doesn't watch a merged or closed pull request", () => {
    expect(pulseDelay(watch({ pull: pull({ state: "merged" }) }))).toBe(false);
    expect(pulseDelay(watch({ pull: pull({ state: "closed" }), expectingSince: 999_000 }))).toBe(false);
  });

  it("asks every few seconds for a change GitHub is making, less often the longer it takes", () => {
    const now = 1_000_000;
    expect(pulseDelay(watch({ expectingSince: now - 2_000, focused: false }))).toBe(3_000);
    expect(pulseDelay(watch({ expectingSince: now - 20_000 }))).toBe(5_000);
    expect(pulseDelay(watch({ expectingSince: now - 60_000 }))).toBe(10_000);
  });

  it("asks soon after a push, and while GitHub works out whether it can merge, for a while", () => {
    const now = 1_000_000;
    expect(pulseDelay(watch({ hotUntil: now + 1 }))).toBe(5_000);
    expect(pulseDelay(watch({ hotUntil: now }))).toBe(30_000);
    expect(pulseDelay(watch({ unknownSince: now - 10_000 }))).toBe(3_000);
    expect(pulseDelay(watch({ unknownSince: now - 31_000 }))).toBe(30_000);
  });

  it("asks a third as often with little of GitHub's allowance left, and with next to none only for a change asked for", () => {
    expect(pulseDelay(watch({ budget: "low" }))).toBe(90_000);
    expect(pulseDelay(watch({ budget: "low", pull: pull({ checks: [check("pending")] }) }))).toBe(30_000);
    expect(pulseDelay(watch({ budget: "out" }))).toBe(false);
    expect(pulseDelay(watch({ budget: "out", expectingSince: 999_000 }))).toBe(10_000);
  });
});

describe("a change asked of GitHub", () => {
  beforeEach(resetWatch);
  const key = "o/r#1";
  const updating = () =>
    expectChange(key, { what: "Updating the branch", settled: (p) => p.headCommit?.oid !== "a1", hold: (p) => ({ ...p, canUpdateBranch: false }) }, 0);

  it("stays as it was shown until GitHub shows it, then checks are due", () => {
    noteRead(key, pull(), 0);
    updating();
    expect(watched(key, pull(), true, 1_000).expectingSince).toBe(0);

    // GitHub still has the old commit: the button doesn't come back.
    expect(noteRead(key, pull(), 2_000).canUpdateBranch).toBe(false);
    expect(useWatch.getState().expecting[key]?.what).toBe("Updating the branch");

    const updated = pull({ headCommit: { oid: "b2", date: "", pushedAt: null } });
    expect(noteRead(key, updated, 5_000)).toBe(updated);
    expect(useWatch.getState().expecting[key]).toBeUndefined();
    // No check has started yet, but they're about to.
    expect(pulseDelay(watched(key, updated, true, 6_000))).toBe(5_000);
    expect(pulseDelay(watched(key, updated, true, 5_000 + 60_000))).toBe(30_000);
  });

  it("is given up on after a minute and a half", () => {
    updating();
    expect(expired(key, 89_000)).toBe(false);
    expect(expired(key, 90_000)).toBe(true);
    expect(useWatch.getState().expecting[key]).toBeUndefined();
    expect(expired(key, 91_000)).toBe(false);
    // What GitHub says shows again.
    expect(noteRead(key, pull(), 92_000).canUpdateBranch).toBe(true);
  });

  it("isn't needed to notice a push by someone else", () => {
    noteRead(key, pull(), 0);
    expect(watched(key, pull(), true, 1_000).hotUntil).toBe(0);
    const pushed = pull({ headCommit: { oid: "c3", date: "", pushedAt: null } });
    noteRead(key, pushed, 10_000);
    expect(pulseDelay(watched(key, pushed, true, 11_000))).toBe(5_000);
  });

  it("asks GitHub again soon while it can't tell whether it merges", () => {
    const unknown = pull({ mergeState: "unknown" });
    noteRead(key, unknown, 0);
    noteRead(key, unknown, 3_000);
    expect(pulseDelay(watched(key, unknown, true, 6_000))).toBe(3_000);
    // Still unknown half a minute on: no sooner than anything else.
    expect(pulseDelay(watched(key, unknown, true, 31_000))).toBe(30_000);
    noteRead(key, pull(), 40_000);
    expect(watched(key, pull(), true, 41_000).unknownSince).toBeNull();
  });
});
