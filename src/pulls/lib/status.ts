import type { Check, MergeState, PullDetail, Reviewer, RollupState } from "../types";
import { plural } from "./utils";

export type Tone = "ok" | "bad" | "warn" | "neutral" | "pending";

/** CI checks, as opposed to deployments (Vercel's statuses are shown as previews). */
export const ciChecks = (checks: Check[]) => checks.filter((c) => c.group !== "Vercel");

/**
 * Failed GitHub Actions jobs that can be rerun: GitHub reruns a workflow run's jobs only once all
 * of them have finished.
 */
export function rerunnable(checks: Check[]): Check[] {
  const running = new Set(checks.filter((c) => c.status === "pending" && c.run !== null).map((c) => c.run));
  return checks.filter((c) => c.status === "failure" && c.job !== null && c.run !== null && !running.has(c.run));
}

export type CheckSummary = { tone: Tone; title: string; detail: string };

export function summarizeChecks(checks: Check[]): CheckSummary {
  const ci = ciChecks(checks);
  if (ci.length === 0) return { tone: "neutral", title: "No checks", detail: "Nothing runs on this branch" };
  const failed = ci.filter((c) => c.status === "failure");
  const pending = ci.filter((c) => c.status === "pending");
  const passed = ci.filter((c) => c.status === "success");
  if (failed.length > 0) {
    const required = failed.filter((c) => c.required).length;
    return {
      tone: "bad",
      title: `${failed.length} failing`,
      detail: [failed.map((c) => c.name).slice(0, 2).join(", ") + (failed.length > 2 ? "…" : ""), required ? `${required} required` : ""]
        .filter(Boolean)
        .join(" · "),
    };
  }
  if (pending.length > 0) return { tone: "pending", title: `${pending.length} running`, detail: `${passed.length} of ${ci.length} passed so far` };
  return { tone: "ok", title: "All passed", detail: plural(passed.length, "check") };
}

export type ReviewSummary = { tone: Tone; title: string; detail: string };

export function summarizeReviews(pull: Pick<PullDetail, "verdicts" | "pendingReviewers" | "reviewDecision">): ReviewSummary {
  const approved = pull.verdicts.filter((v) => v.state === "approved").map((v) => v.author.login);
  const changes = pull.verdicts.filter((v) => v.state === "changes_requested").map((v) => v.author.login);
  const waiting = pull.pendingReviewers.map(reviewerName);
  if (changes.length > 0) return { tone: "bad", title: "Changes requested", detail: `by ${names(changes)}` };
  if (pull.reviewDecision === "approved" || (approved.length > 0 && pull.reviewDecision !== "review_required"))
    return { tone: "ok", title: "Approved", detail: `by ${names(approved)}` };
  if (waiting.length > 0)
    return {
      tone: "warn",
      title: approved.length > 0 ? `Approved by ${approved.length}, needs more` : "Waiting for review",
      detail: `from ${names(waiting)}`,
    };
  if (approved.length > 0) return { tone: "warn", title: "Needs more approvals", detail: `approved by ${names(approved)}` };
  return { tone: pull.reviewDecision === "review_required" ? "warn" : "neutral", title: "No reviewers", detail: "Nobody was asked to review" };
}

const reviewerName = (r: Reviewer) => (r.isTeam ? `@${r.name}` : r.name);

const names = (list: string[]) => (list.length <= 2 ? list.join(" and ") : `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`);

export function summarizeThreads(pull: Pick<PullDetail, "threads">): { tone: Tone; title: string; detail: string } {
  const open = pull.threads.filter((t) => !t.resolved);
  const humans = open.filter((t) => !t.comments[0]?.author?.isBot).length;
  if (pull.threads.length === 0) return { tone: "neutral", title: "No threads", detail: "No comments on the code" };
  if (open.length === 0) return { tone: "ok", title: "All resolved", detail: plural(pull.threads.length, "thread") };
  return {
    tone: humans > 0 ? "warn" : "neutral",
    title: `${open.length} unresolved`,
    detail: [humans ? `${humans} from people` : "", open.length - humans ? `${open.length - humans} from bots` : ""].filter(Boolean).join(", "),
  };
}

/** Whether it can be merged, and what's in the way. */
export function summarizeMerge(pull: Pick<PullDetail, "mergeState" | "mergeable" | "draft" | "state" | "reviewDecision" | "checks">): {
  tone: Tone;
  title: string;
  detail: string;
} {
  if (pull.state === "merged") return { tone: "ok", title: "Merged", detail: "" };
  if (pull.state === "closed") return { tone: "neutral", title: "Closed", detail: "" };
  if (pull.draft) return { tone: "neutral", title: "Draft", detail: "Mark it ready to merge" };
  if (pull.mergeable === "conflicting" || pull.mergeState === "dirty") return { tone: "bad", title: "Conflicts", detail: "Resolve them with the base branch" };
  const states: Record<MergeState, { tone: Tone; title: string; detail: string }> = {
    clean: { tone: "ok", title: "Ready to merge", detail: "Nothing in the way" },
    has_hooks: { tone: "ok", title: "Ready to merge", detail: "Merge hooks will run" },
    unstable: { tone: "warn", title: "Can merge", detail: "Optional checks are failing" },
    behind: { tone: "warn", title: "Behind base", detail: "Update the branch first" },
    blocked: { tone: "warn", title: "Blocked", detail: blockedBy(pull) },
    dirty: { tone: "bad", title: "Conflicts", detail: "" },
    draft: { tone: "neutral", title: "Draft", detail: "" },
    unknown: { tone: "pending", title: "Checking…", detail: "GitHub is working it out" },
  };
  return states[pull.mergeState];
}

/** What keeps a blocked pull request from merging: "Needs approval, required checks failing". */
export function blockedBy(pull: Pick<PullDetail, "reviewDecision" | "checks">): string {
  const reasons: string[] = [];
  if (pull.reviewDecision === "review_required") reasons.push("needs approval");
  if (pull.reviewDecision === "changes_requested") reasons.push("changes requested");
  const ci = ciChecks(pull.checks).filter((c) => c.required);
  if (ci.some((c) => c.status === "failure")) reasons.push("required checks failing");
  else if (ci.some((c) => c.status === "pending")) reasons.push("required checks running");
  return reasons.length ? capitalize(reasons.join(", ")) : "By a branch rule";
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const rollupTone = (state: RollupState | null): Tone =>
  state === "success" ? "ok" : state === "failure" || state === "error" ? "bad" : state ? "pending" : "neutral";

export const toneText: Record<Tone, string> = {
  ok: "text-add",
  bad: "text-del",
  warn: "text-warn",
  pending: "text-warn",
  neutral: "text-fg-subtle",
};
