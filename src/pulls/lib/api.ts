import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { openUrl } from "@tauri-apps/plugin-opener";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let pausedAt = 0;
let strikes = 0;

/**
 * Reads GitHub with `ask`, unless its rate limit was reached (the hourly one, or a secondary one
 * for bursts, shared with everything else using the account, such as `gh` and agents): then Piccolo asks
 * nothing for a minute, twice as long each time it's still reached, up to 15 minutes, as asking
 * while limited only prolongs it. Its reads fail at once meanwhile. Changes, which someone asked
 * for, are always sent.
 */
async function politely<T>(ask: () => Promise<T>): Promise<T> {
  if (Date.now() < pausedAt) {
    const at = new Date(pausedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    throw new Error(`GitHub's rate limit was reached; Piccolo asks again at ${at}`);
  }
  try {
    const answer = await ask();
    strikes = 0;
    return answer;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // Several reads under way fail together: they count once.
    if (/rate limit/i.test(message) && Date.now() >= pausedAt) {
      pausedAt = Date.now() + Math.min(60_000 * 2 ** strikes, 15 * 60_000);
      strikes++;
    }
    throw e instanceof Error ? e : new Error(message);
  }
}

/** Until when Piccolo asks GitHub nothing, its rate limit having been reached; 0 when it asks. */
export const pausedUntil = (now = Date.now()) => (now < pausedAt ? pausedAt : 0);

/** GitHub's `rateLimit`, which an answer can carry for free. */
export type RawBudget = { remaining: number; limit: number; resetAt: string };

let budget: { remaining: number; limit: number; resetAt: number } | null = null;

/** Keeps what an answer said is left of the hour's allowance. */
export function noteBudget(raw: RawBudget | null | undefined) {
  if (raw && raw.limit > 0) budget = { remaining: raw.remaining, limit: raw.limit, resetAt: Date.parse(raw.resetAt) };
}

/**
 * How much of GitHub's hourly allowance is left, which everything using the account shares: "low"
 * under a fifth, "out" under a twentieth, when what's left is for what someone asks for. GitHub's
 * count wavers by some hundred points between answers, so the lines are drawn well apart. Unknown
 * until an answer said, and again once the hour it counted is over, it's "ok".
 */
export function budgetLeft(now = Date.now()): "ok" | "low" | "out" {
  if (!budget || now >= budget.resetAt) return "ok";
  const left = budget.remaining / budget.limit;
  return left < 0.05 ? "out" : left < 0.2 ? "low" : "ok";
}

/** When the hour GitHub counts is over and the allowance is whole again, if an answer said. */
export const budgetResetAt = () => budget?.resetAt ?? null;

/**
 * Runs a GitHub GraphQL query with the `gh` CLI's account and returns its `data`. In a plain
 * browser (`pnpm dev`) the dev server runs `gh` instead.
 */
export async function githubQuery<T>(query: string, variables: Record<string, string | number> = {}): Promise<T> {
  return politely(() => askQuery<T>(query, variables));
}

async function askQuery<T>(query: string, variables: Record<string, string | number>): Promise<T> {
  if (isTauri) return invoke<T>("github_query", { query, variables });
  const res = await fetch("/__github", { method: "POST", body: JSON.stringify({ query, variables }) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "GitHub didn't answer");
  return json.data as T;
}

/** Reads a repository path of GitHub's REST API ("repos/o/r/pulls/1/files"), as the `gh` CLI's account. */
export async function githubRest<T>(path: string): Promise<T> {
  return politely(() => askRest<T>(path));
}

async function askRest<T>(path: string): Promise<T> {
  if (isTauri) return invoke<T>("github_rest", { path });
  const res = await fetch("/__github/rest", { method: "POST", body: JSON.stringify({ path }) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "GitHub didn't answer");
  return json.data as T;
}

/** The log of a GitHub Actions job, as plain text. */
export async function githubJobLog(repo: string, job: number): Promise<string> {
  return politely(() => askJobLog(repo, job));
}

async function askJobLog(repo: string, job: number): Promise<string> {
  if (isTauri) return invoke<string>("github_job_log", { repo, job });
  const res = await fetch("/__github/log", { method: "POST", body: JSON.stringify({ repo, job }) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "GitHub didn't answer");
  return json.data as string;
}

/**
 * Reruns a GitHub Actions job and the jobs that need it (`job`), or a workflow run's failed and
 * cancelled jobs (`run`).
 */
export async function githubRerun(repo: string, target: { job: number } | { run: number }): Promise<void> {
  if (isTauri) {
    if ("job" in target) await invoke("github_rerun_job", { repo, job: target.job });
    else await invoke("github_rerun_failed", { repo, run: target.run });
    return;
  }
  const res = await fetch("/__github/rerun", { method: "POST", body: JSON.stringify({ repo, ...target }) });
  if (!res.ok) throw new Error((await res.json()).error ?? "GitHub didn't answer");
}

/** The fields of GitHub's asynchronous merge, as its REST API names them. */
export type MergeAsyncRequest = {
  merge_method?: "merge" | "squash" | "rebase";
  merge_action?: "default" | "direct_merge" | "merge_queue";
  sha?: string;
  commit_title?: string;
  commit_message?: string;
  bypass_rules?: boolean;
};

/** Where an asynchronous merge stands; `details.uuid` names a pending one. */
export type MergeAsyncResult = {
  status: "pending" | "merged" | "enqueued" | "failed";
  details: { message: string; uuid?: string; sha?: string };
};

/**
 * Asks GitHub to merge a pull request in the background: the only way a pull request of a stack
 * merges, with the open ones below it. A merge already pending is answered with that one.
 */
export async function githubMergeAsync(repo: string, number: number, request: MergeAsyncRequest): Promise<MergeAsyncResult> {
  if (isTauri) return invoke<MergeAsyncResult>("github_merge_async", { repo, number, request });
  const res = await fetch("/__github/merge", { method: "POST", body: JSON.stringify({ repo, number, request }) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "GitHub didn't answer");
  return json.data as MergeAsyncResult;
}

export type MutationName =
  | "assign"
  | "unassign"
  | "addLabels"
  | "removeLabels"
  | "editPull"
  | "markReady"
  | "convertToDraft"
  | "close"
  | "reopen"
  | "updateBranch"
  | "merge"
  | "comment"
  | "replyToThread"
  | "resolveThread"
  | "unresolveThread"
  | "addReaction"
  | "removeReaction";

/** Makes one of the changes in `mutations.json` on GitHub, as the `gh` CLI's account. */
export async function githubMutation(name: MutationName, variables: Record<string, string | string[]>): Promise<void> {
  if (isTauri) {
    await invoke("github_mutation", { name, variables });
    return;
  }
  const res = await fetch("/__github/mutation", { method: "POST", body: JSON.stringify({ name, variables }) });
  if (!res.ok) throw new Error((await res.json()).error ?? "GitHub didn't answer");
}

/** Opens a web page in the default browser. Only web and mail links. */
export function openLink(href: string) {
  if (!/^(https?:|mailto:)/i.test(href)) return;
  if (isTauri) openUrl(href).catch(() => {});
  else window.open(href, "_blank", "noopener");
}

/** Asks once whether Piccolo may send desktop notifications; true if it may. */
export async function mayNotify(): Promise<boolean> {
  if (isTauri) return (await isPermissionGranted()) || (await requestPermission()) === "granted";
  if (!("Notification" in window)) return false;
  if (Notification.permission === "default") await Notification.requestPermission();
  return Notification.permission === "granted";
}

/**
 * Shows a desktop notification. In a browser, clicking it calls `onClick`; in the app, clicking it
 * brings Piccolo forward.
 */
export async function notify(title: string, body: string, onClick?: () => void): Promise<void> {
  if (!(await mayNotify())) return;
  if (isTauri) return sendNotification({ title, body });
  const notification = new Notification(title, { body });
  notification.onclick = () => {
    window.focus();
    onClick?.();
  };
}

/** Calls `handler` when "Refresh Pull Requests" (⌥⌘R) is chosen in the menu. */
export function onRefresh(handler: () => void): () => void {
  if (!isTauri) return () => {};
  const unlisten = listen("refresh-pulls", handler);
  return () => void unlisten.then((f) => f());
}

/** Calls `handler` when the window gains or loses focus. */
export function onWindowFocusChanged(handler: (focused: boolean) => void): () => void {
  if (!isTauri) {
    const onFocus = () => handler(true);
    const onBlur = () => handler(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }
  const unlisten = getCurrentWindow().onFocusChanged(({ payload }) => handler(payload));
  return () => void unlisten.then((f) => f());
}
