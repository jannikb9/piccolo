import { create } from "zustand";
import type { PullDetail } from "../types";
import { budgetLeft } from "./api";

/**
 * How the open pull request is kept as GitHub has it. GitHub can't tell Piccolo when something
 * changes, so Piccolo takes the pull request's pulse (`fetchPullPulse`, one of GitHub's 5,000 points
 * an hour) and reads it whole (three points) only when that changed. How often depends on how soon a
 * change is due: see `pulseDelay`.
 */

const SECOND = 1000;
/** A change asked of GitHub shows within seconds, mostly: asked often at first, then less. */
const EXPECTING = [
  { within: 15 * SECOND, every: 3 * SECOND },
  { within: 45 * SECOND, every: 5 * SECOND },
  { within: Infinity, every: 10 * SECOND },
];
/** How long a change asked of GitHub is waited for before what GitHub says is shown regardless. */
const EXPECTED_WITHIN = 90 * SECOND;
/** GitHub works out whether it can merge when first asked, in a few seconds. */
const UNKNOWN = { every: 3 * SECOND, within: 30 * SECOND };
/** After a push or a change, checks are about to start. */
const HOT = { every: 5 * SECOND, within: 60 * SECOND };
/** While a check runs: with Piccolo in front, and behind. */
const RUNNING = { front: 10 * SECOND, behind: 60 * SECOND };
/** With nothing due: a review, a comment or a push may still come. */
const IDLE = { front: 30 * SECOND, behind: 5 * 60 * SECOND };
/** With little of GitHub's allowance left, everything is asked this much less often. */
const THRIFT = 3;

export type Watched = {
  pull: Pick<PullDetail, "state" | "checks">;
  /** Whether Piccolo is in front. */
  focused: boolean;
  /** Since when a change asked of GitHub is waited for. */
  expectingSince: number | null;
  /** Until when checks are about to start. */
  hotUntil: number;
  /** Since when GitHub hasn't said whether it can merge. */
  unknownSince: number | null;
  budget: "ok" | "low" | "out";
  now: number;
};

/**
 * How long until the pull request's pulse is taken again; false for never. A merged or closed one
 * isn't watched. An hour of an open one in front costs 120 points with nothing due and 360 while
 * checks run, plus 3 for each change. With GitHub's allowance nearly used up, only a change someone
 * asked for is waited for.
 */
export function pulseDelay(w: Watched): number | false {
  if (w.pull.state !== "open") return false;
  if (w.expectingSince !== null) {
    if (w.budget === "out") return EXPECTING.at(-1)!.every;
    const waited = w.now - w.expectingSince;
    return EXPECTING.find((step) => waited < step.within)!.every;
  }
  if (w.budget === "out") return false;
  const every =
    w.unknownSince !== null && w.now - w.unknownSince < UNKNOWN.within
      ? UNKNOWN.every
      : w.now < w.hotUntil
        ? HOT.every
        : w.pull.checks.some((c) => c.status === "pending")
          ? w.focused ? RUNNING.front : RUNNING.behind
          : w.focused ? IDLE.front : IDLE.behind;
  return w.budget === "low" ? every * THRIFT : every;
}

/** A change asked of GitHub that it doesn't show yet: until it does, what Piccolo shows is outdated. */
export type Expectation = {
  /** What GitHub is doing, for the pull request's header: "Updating the branch". Without it, it's waited for quietly. */
  what: string | null;
  since: number;
  until: number;
  /** Whether the pull request as just read shows the change. */
  settled: (pull: PullDetail) => boolean;
  /** How it's shown until then, so it doesn't go back to how it was before. */
  hold: (pull: PullDetail) => PullDetail;
};

/** The changes waited for, by "owner/repo#number". */
export const useWatch = create<{ expecting: Record<string, Expectation> }>(() => ({ expecting: {} }));

/** What Piccolo saw of each pull request, by "owner/repo#number", that says how soon to look again. */
const marks = new Map<string, { head: string | null; hotUntil: number; unknownSince: number | null }>();

const markOf = (key: string) => {
  let mark = marks.get(key);
  if (!mark) marks.set(key, (mark = { head: null, hotUntil: 0, unknownSince: null }));
  return mark;
};

/**
 * Waits for a change asked of GitHub: the pull request's pulse is taken every few seconds until
 * `settled` says it shows, or a minute and a half passed.
 */
export function expectChange(
  key: string,
  { what = null, settled, hold = (pull) => pull }: { what?: string | null; settled: Expectation["settled"]; hold?: Expectation["hold"] },
  now = Date.now(),
) {
  useWatch.setState((s) => ({ expecting: { ...s.expecting, [key]: { what, since: now, until: now + EXPECTED_WITHIN, settled, hold } } }));
}

function stopExpecting(key: string, now: number) {
  useWatch.setState((s) => {
    const { [key]: _, ...expecting } = s.expecting;
    return { expecting };
  });
  // What was asked for is done: checks may start for it.
  const mark = markOf(key);
  mark.hotUntil = Math.max(mark.hotUntil, now + HOT.within);
}

/** Gives up on a change that was waited for too long; true if one was, and what's shown should be read again. */
export function expired(key: string, now = Date.now()): boolean {
  const expected = useWatch.getState().expecting[key];
  if (!expected || now < expected.until) return false;
  stopExpecting(key, now);
  return true;
}

const cantTellMerge = (pull: PullDetail) => pull.state === "open" && (pull.mergeable === "unknown" || pull.mergeState === "unknown");

/**
 * Takes note of a pull request as just read, and returns it as it's to be shown: with a change that's
 * waited for and not in it yet held (see `Expectation`).
 */
export function noteRead(key: string, pull: PullDetail, now = Date.now()): PullDetail {
  const mark = markOf(key);
  const head = pull.headCommit?.oid ?? null;
  // Pushed to since it was last read: its checks are about to start.
  if (mark.head && head && head !== mark.head) mark.hotUntil = now + HOT.within;
  mark.head = head ?? mark.head;
  mark.unknownSince = cantTellMerge(pull) ? (mark.unknownSince ?? now) : null;
  const expected = useWatch.getState().expecting[key];
  if (!expected) return pull;
  if (now < expected.until && !expected.settled(pull)) return expected.hold(pull);
  stopExpecting(key, now);
  return pull;
}

/** What `pulseDelay` goes by for the pull request `key`, shown as `pull`. */
export function watched(key: string, pull: PullDetail, focused: boolean, now = Date.now()): Watched {
  const mark = markOf(key);
  return {
    pull,
    focused,
    expectingSince: useWatch.getState().expecting[key]?.since ?? null,
    hotUntil: mark.hotUntil,
    unknownSince: mark.unknownSince,
    budget: budgetLeft(now),
    now,
  };
}

/** Forgets everything noted: for tests. */
export function resetWatch() {
  marks.clear();
  useWatch.setState({ expecting: {} });
}
