import { useEffect } from "react";
import { pullKey, useStore } from "../store";
import { mayNotify, notify, onWindowFocusChanged } from "./api";
import { describe, fetchNewsPulls, findNews, summarize } from "./notifications";
import { keys, queryClient } from "./queries";
import type { PullLists } from "../types";

const NEWS = "piccolo.pulls.news";
/** The one thing Piccolo checks in the background: GitHub's rate limit is shared with everything using the account. */
const EVERY = 5 * 60_000;
/** Searches look a little further back than the last check, as GitHub's index lags behind. */
const MARGIN = 5 * 60_000;
/** After a long time away, only the last day's news is told. */
const AT_MOST = 24 * 60 * 60_000;
/** More news than this at once comes as one notification. */
const AT_ONCE = 3;

/** When news was last looked for, and the comments told since a little before then, with their time. */
type Checked = { since: string; told: Record<string, string> };

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

function read(): Checked | null {
  try {
    const checked = JSON.parse(localStorage.getItem(NEWS) ?? "null");
    return checked?.since ? checked : null;
  } catch {
    return null;
  }
}

function write(checked: Checked) {
  try {
    localStorage.setItem(NEWS, JSON.stringify(checked));
  } catch {
    // Without storage, news may be told twice.
  }
}

/**
 * Sends a desktop notification when someone comments on a pull request Piccolo lists, answers one
 * of the viewer's comments on GitHub or mentions them, checking every 5 minutes, also while Piccolo
 * is in the background. What was there at the first launch isn't told; neither is a comment on the
 * pull request in front of the viewer, nor one on a dismissed pull request unless it's for them.
 */
export function useNews(viewer: string | undefined) {
  useEffect(() => {
    if (!viewer) return;
    let focused = document.hasFocus();
    const unlisten = onWindowFocusChanged((f) => (focused = f));
    let running = false;

    const check = async () => {
      if (running) return;
      running = true;
      try {
        const now = Date.now();
        const checked = read();
        const from = iso(Math.max(now - AT_MOST, (checked ? Date.parse(checked.since) : now) - MARGIN));
        const told = Object.fromEntries(Object.entries(checked?.told ?? {}).filter(([, at]) => at > from));
        const lists = queryClient.getQueryData<PullLists>(keys.lists);
        const listed = new Set([lists?.mine, lists?.reviewRequested, lists?.involved, lists?.added].flatMap((l) => l ?? []).map((p) => p.id));
        const news = findNews(await fetchNewsPulls(from, useStore.getState().added, listed), viewer, from, new Set(Object.keys(told)));
        for (const n of news) told[n.id] = n.createdAt;
        write({ since: iso(now), told });
        if (!checked) return;

        const { selected, select, dismissed } = useStore.getState();
        const fresh = news.filter((n) => !(focused && selected === pullKey(n)) && !(n.kind === "comment" && dismissed[n.pullId]));
        if (fresh.length > AT_ONCE) {
          const { title, body } = summarize(fresh);
          await notify(title, body);
        } else {
          for (const n of fresh) {
            const { title, body } = describe(n);
            await notify(title, body, () => select(pullKey(n)));
          }
        }
      } catch {
        // GitHub didn't answer: the next check looks from the same time again.
      } finally {
        running = false;
      }
    };

    // Asks for permission at launch, not when the first news comes.
    mayNotify().catch(() => {});
    check();
    const timer = setInterval(check, EVERY);
    return () => {
      clearInterval(timer);
      unlisten();
    };
  }, [viewer]);
}
