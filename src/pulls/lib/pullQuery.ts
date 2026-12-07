/** What was typed to find a pull request. */
export type PullQuery =
  /** A link, or "owner/repo#123". */
  | { kind: "exact"; repo: string; number: number }
  /** "web-apps 4327" or "web-apps#4327": a repository without its owner. */
  | { kind: "repo"; name: string; number: number }
  /** "4327" or "#4327". */
  | { kind: "number"; number: number }
  /** Words of the title. */
  | { kind: "text"; text: string };

const NAME = "[\\w.-]+";

export function parsePullQuery(input: string): PullQuery | null {
  const text = input.trim();
  if (!text) return null;
  const url = new RegExp(`github\\.com/(${NAME}/${NAME})/pull/(\\d+)`, "i").exec(text);
  if (url) return { kind: "exact", repo: url[1], number: Number(url[2]) };
  const full = new RegExp(`^(${NAME}/${NAME})(?:\\s*#\\s*|\\s+|/pull/)(\\d+)$`).exec(text);
  if (full) return { kind: "exact", repo: full[1], number: Number(full[2]) };
  const named = new RegExp(`^(${NAME})(?:\\s*#\\s*|\\s+)(\\d+)$`).exec(text);
  if (named) return { kind: "repo", name: named[1], number: Number(named[2]) };
  const number = /^#?(\d+)$/.exec(text);
  if (number) return { kind: "number", number: Number(number[1]) };
  return { kind: "text", text };
}
