/** A line of a diff hunk, with its numbers in the old and new file; `null` where it has none. */
export type HunkLine = { kind: "add" | "del" | "context"; text: string; old: number | null; new: number | null };

/** How many lines show above a one-line comment, the commented one included, as on GitHub. */
const SHOWN = 4;

/**
 * The lines a code comment was made on, from the comment's diff hunk, which GitHub cuts off at the
 * commented line. A comment on a range shows the range, from `startLine` on `side`; a comment on one
 * line shows it with the few lines above.
 */
export function commentedLines(diffHunk: string, startLine: number | null, side: "LEFT" | "RIGHT"): HunkLine[] {
  const [header, ...rest] = diffHunk.split("\n");
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header ?? "");
  if (!m) return [];
  let oldNo = Number(m[1]);
  let newNo = Number(m[2]);
  const lines: HunkLine[] = [];
  for (const raw of rest) {
    if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
    const sign = raw[0];
    const text = raw.slice(1);
    if (sign === "+") lines.push({ kind: "add", text, old: null, new: newNo++ });
    else if (sign === "-") lines.push({ kind: "del", text, old: oldNo++, new: null });
    else lines.push({ kind: "context", text, old: oldNo++, new: newNo++ });
  }
  if (startLine == null) return lines.slice(-SHOWN);
  const number = (l: HunkLine) => (side === "LEFT" ? l.old : l.new);
  const first = lines.findIndex((l) => number(l) === startLine);
  return first === -1 ? lines.slice(-SHOWN) : lines.slice(first);
}

/** The lines as a patch of one hunk on `path`, for the highlighter, which picks the language by the path. */
export function linesPatch(path: string, lines: HunkLine[]): string {
  const olds = lines.filter((l) => l.old != null);
  const news = lines.filter((l) => l.new != null);
  const sign = { add: "+", del: "-", context: " " };
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${olds[0]?.old ?? 0},${olds.length} +${news[0]?.new ?? 0},${news.length} @@`,
    ...lines.map((l) => sign[l.kind] + l.text),
    "",
  ].join("\n");
}
