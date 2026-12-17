import type { PullDetail } from "../types";
import { isLinearBot } from "./bots";

export type LinearIssue = { key: string; url: string; title: string | null };

const ISSUE_LINK = /https:\/\/linear\.app\/[\w-]+\/issue\/([A-Z][A-Z0-9]*-\d+)[^\s)"'<>\]]*/g;

/**
 * The Linear issues the pull request belongs to: the ones Linear's bot links to (with their
 * titles), then any its description links to.
 */
export function linearIssues(pull: Pick<PullDetail, "body" | "comments">): LinearIssue[] {
  const issues = new Map<string, LinearIssue>();
  const sources = [...pull.comments.filter((c) => c.author && isLinearBot(c.author.login)).map((c) => c.body), pull.body];
  for (const text of sources) {
    for (const match of text.matchAll(ISSUE_LINK)) {
      const key = match[1];
      // Linear's bot writes `<a href="…">KEY Title</a>` or `[KEY Title](…)`; the title may have brackets.
      const titled = new RegExp(`[>[]${key}\\s+([^<\\n]+?)\\s*(</a>|\\]\\()`).exec(text);
      const existing = issues.get(key);
      if (!existing) issues.set(key, { key, url: match[0], title: titled?.[1] ?? null });
      else if (!existing.title && titled) existing.title = titled[1];
    }
  }
  return [...issues.values()];
}
