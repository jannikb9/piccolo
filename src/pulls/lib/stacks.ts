import type { MergeState, PullDetail, StackLayer, StackPlace } from "../types";
import { ciChecks } from "./status";

/** The stack's page on GitHub, which every layer's stack map links to. */
export function stackUrl(repo: string, stack: Pick<StackPlace, "number">): string {
  return `https://github.com/${repo}/stack/${stack.number}`;
}

/**
 * The open layers below the pull request in its stack, bottom first: merging it merges them too,
 * as a stack merges from the bottom up. None when it isn't in a stack.
 */
export function stackBelow(pull: Pick<PullDetail, "number" | "stack">): StackLayer[] {
  const stack = pull.stack;
  if (!stack) return [];
  return stack.layers.filter((l) => l.position < stack.position && l.state === "open" && l.number !== pull.number);
}

/** Merge states in which GitHub's merge button works: nothing in the way, or only optional checks failing (which Piccolo waits for anyway). */
const MERGEABLE: MergeState[] = ["clean", "unstable", "has_hooks"];
/** Merge states that only GitHub's rules cause (reviews, checks, being up to date), which those allowed may bypass. Conflicts can't be. */
const BYPASSABLE: MergeState[] = ["blocked", "behind"];

export type Mergeability = {
  /** GitHub would merge it now. */
  canMerge: boolean;
  /** GitHub's rules block it, and the signed-in user may bypass them. */
  canBypass: boolean;
  /** The open layers of its stack below it, which merge with it. */
  below: StackLayer[];
};

/**
 * Whether the pull request can be merged from Piccolo. Merging, also by bypassing GitHub's rules,
 * waits for CI: there must be checks, and every one has passed (or was skipped), none failed or
 * still running. Without checks, nothing says it works. In a stack, the open layers below merge
 * with it, so each of them must be ready for review with its CI passed, and mergeable as well.
 */
export function mergeability(pull: PullDetail): Mergeability {
  const below = stackBelow(pull);
  const checks = ciChecks(pull.checks);
  const allGreen = checks.length > 0 && checks.every((c) => c.status === "success" || c.status === "skipped" || c.status === "neutral");
  const belowReady = below.every((l) => !l.draft && l.checks === "success");
  const may = pull.state === "open" && !pull.draft && !!pull.headCommit && pull.mergeMethods.length > 0 && allGreen && belowReady;
  const states = [pull.mergeState, ...below.map((l) => l.mergeState)];
  const canMerge = may && pull.canMerge && states.every((s) => MERGEABLE.includes(s));
  const canBypass =
    may && pull.canBypass && states.every((s) => MERGEABLE.includes(s) || BYPASSABLE.includes(s)) && states.some((s) => BYPASSABLE.includes(s));
  return { canMerge, canBypass, below };
}
