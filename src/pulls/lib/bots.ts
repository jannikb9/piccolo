import { useStore } from "../../store";
import type { Actor } from "../types";

/** What GitHub's API says about an author, before it's mapped. */
export type RawActor = { login: string; avatarUrl?: string | null; __typename?: string } | null | undefined;

/** Accounts that post as a bot without being a GitHub App: CI users, review bots on a user account. */
const BOT_LOGIN = /(\[bot\]|-bot|^bot-|-ci|^ci-)$/i;

/**
 * The logins in what was typed into Settings' "Review bots", as they're compared: lower case,
 * without "@" or "[bot]", each once.
 */
export function parseLogins(text: string): string[] {
  const logins = text
    .split(/[\s,]+/)
    .map((l) => l.replace(/^@/, "").replace(/\[bot\]$/i, "").toLowerCase())
    .filter((l) => /^[a-z0-9][a-z0-9_-]*$/.test(l));
  return [...new Set(logins)];
}

/** Whether Settings names `login` as a review bot: an account nothing else tells from a person's. */
const isNamedBot = (login: string) => useStore.getState().reviewBots.includes(login.replace(/\[bot\]$/i, "").toLowerCase());

export function toActor(raw: RawActor): Actor | null {
  if (!raw) return null;
  return {
    login: raw.login,
    avatarUrl: raw.avatarUrl ?? null,
    isBot: raw.__typename === "Bot" || BOT_LOGIN.test(raw.login) || isNamedBot(raw.login),
  };
}

const KNOWN: Record<string, string> = {
  "github-actions": "GitHub Actions",
  vercel: "Vercel",
  netlify: "Netlify",
  "changeset-bot": "Changesets",
  dependabot: "Dependabot",
  renovate: "Renovate",
  codecov: "Codecov",
  "codecov-commenter": "Codecov",
  "copilot-pull-request-reviewer": "Copilot",
  "coderabbitai": "CodeRabbit",
  "sonarcloud": "SonarCloud",
  "linear": "Linear",
  "cursor": "Cursor",
};

/**
 * A bot's name as people call it: "github-actions" is "GitHub Actions", and an app that says who
 * it is in its name ("robin-aka-acme-review-bot") goes by that ("Robin").
 */
export function botName(login: string): string {
  const plain = login.replace(/\[bot\]$/i, "");
  if (KNOWN[plain.toLowerCase()]) return KNOWN[plain.toLowerCase()];
  const aka = /^(.+?)-aka-/i.exec(plain);
  const name = aka ? aka[1] : plain.replace(/[-_]?bot$/i, "");
  return name
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * A bot comment's text as people should read it: without the hidden markers bots keep state in
 * (`<!-- … -->`, Vercel's `[vc]: #…` line).
 */
export function cleanBody(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\[vc\]: #\S+\s*$/m, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Bots whose comments only repeat what Piccolo shows elsewhere: Vercel's and the GitHub Action's
 * preview links are under Previews, Linear's ticket is linked by the title, and Changesets' release
 * note says nothing about the pull request's state.
 */
const QUIET = /^(vercel|changeset-bot|linear|linear-code|linear-app)(\[bot\])?$/i;

export const isQuietBot = (login: string) => QUIET.test(login);

/**
 * Bots known to review code with AI, by name: they count as reviewers even before they leave a
 * review or a thread (a summary comment, a "reviewing…" note). Any account named a review bot does
 * too, in its login or in Settings.
 */
const AI_REVIEWER =
  /^(copilot(-pull-request-reviewer|-swe-agent)?|coderabbitai|claude|cursor|greptile(-apps|ai)?|sourcery-ai|ellipsis-dev|qodo-merge(-pro)?|gemini-code-assist|graphite-app|codex|chatgpt-codex-connector|devin-ai-integration)(\[bot\])?$|review-?bot/i;

export const isKnownReviewer = (login: string) => AI_REVIEWER.test(login) || isNamedBot(login);

export const isLinearBot = (login: string) => /^linear(-code|-app)?(\[bot\])?$/i.test(login);
