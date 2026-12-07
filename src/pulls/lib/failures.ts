/**
 * What a failed GitHub Actions job's log says went wrong, so it can be read without opening the
 * log and scrolling to its end. Vitest's summary of failed tests is read; a job without one shows
 * its errors, or else the last lines of the step that failed.
 */

export type FailedTest = {
  /** The monorepo package whose tests failed, from Turbo's prefix: "spoke-dispatch". */
  task: string | null;
  /** Vitest's project: "unit", "browser (chromium)". */
  project: string | null;
  file: string;
  /** The describe blocks around it, outermost first. */
  suites: string[];
  /** Null when the whole file failed, such as an import that threw. */
  name: string | null;
  /** The error's first line. */
  message: string;
  /** The error in full: message, diff, code and stack. */
  details: string;
  /** How often it ran and failed, when Vitest retries failed tests; the first error is kept. */
  attempts: number;
};

export type JobFailures =
  | { kind: "tests"; tests: FailedTest[] }
  /** The errors the job reported, other than its exit code. */
  | { kind: "errors"; lines: string[] }
  /** The last lines the step that failed printed. */
  | { kind: "end"; lines: string[] }
  | { kind: "none" };

const MAX_LINES = 40;

export function readFailures(log: string): JobFailures {
  const lines = cleanLines(log);
  const tests = vitestFailures(lines);
  if (tests.length > 0) return { kind: "tests", tests };
  const errors = lines
    .filter((l) => l.startsWith("##[error]"))
    .map((l) => l.slice("##[error]".length))
    .filter((l) => !/^Process completed with exit code \d+\.?$/.test(l));
  if (errors.length > 0) return { kind: "errors", lines: errors.slice(0, MAX_LINES) };
  const end = failedStepEnd(lines);
  return end.length > 0 ? { kind: "end", lines: end } : { kind: "none" };
}

/** Each line without its timestamp and colors. */
function cleanLines(log: string): string[] {
  return log
    .split("\n")
    .map((l) =>
      l
        .replace(/\r$/, "")
        .replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z ?/, "")
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""),
    );
}

const SUMMARY = /^(.*?)⎯{2,} Failed (?:Tests|Suites) \d+ ⎯{2,}\s*$/;
/** Between two failures: "⎯⎯⎯⎯[1/14]⎯". */
const SEPARATOR = /^⎯{2,}(\[\d+\/\d+\])?⎯*\s*$/;
/** Another of Vitest's sections, such as "Unhandled Errors", ends the failures. */
const SECTION = /^⎯{2,} .+ ⎯{2,}\s*$/;
const FAIL = /^\s*FAIL\s+(.+)$/;

/**
 * Vitest ends with a section per kind of failure, one block per failure:
 *
 *     ⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯
 *
 *      FAIL   unit  src/a.test.ts > suite > test
 *     AssertionError: expected 422 to be 400
 *      ❯ src/a.test.ts:161:33
 *
 *     ⎯⎯⎯⎯[1/2]⎯
 *
 * Tests that failed the same way share a block, their FAIL lines one after another, and so do a
 * retried test's attempts that failed alike; other attempts get blocks of their own. Turbo runs a
 * monorepo's packages at once and prefixes each line with its package and task
 * ("spoke-dispatch:test: "), so the lines of other packages are skipped.
 */
function vitestFailures(lines: string[]): FailedTest[] {
  const tests: FailedTest[] = [];
  lines.forEach((line, i) => {
    const summary = SUMMARY.exec(line);
    if (!summary) return;
    const prefix = summary[1].trimEnd();
    const task = prefix ? prefix.replace(/:$/, "").replace(/:[\w-]+$/, "") : null;
    let names: string[] = [];
    let error: string[] = [];
    const flush = () => {
      const details = error.join("\n").replace(/^\n+|\s+$/g, "");
      for (const name of names) {
        const test = { ...parseFail(name), task, message: details.split("\n")[0] ?? "", details, attempts: 1 };
        const before = tests.find((t) => t.task === task && t.project === test.project && t.file === test.file && t.name === test.name && t.suites.join() === test.suites.join());
        if (before) before.attempts++;
        else tests.push(test);
      }
      names = [];
      error = [];
    };
    for (const raw of lines.slice(i + 1)) {
      if (!raw.startsWith(prefix)) continue;
      const content = prefix ? raw.slice(prefix.length).replace(/^ /, "") : raw;
      if (/^\s*Test Files\s/.test(content) || SUMMARY.test(content) || (SECTION.test(content) && !SEPARATOR.test(content))) break;
      if (SEPARATOR.test(content)) {
        flush();
        continue;
      }
      const fail = FAIL.exec(content);
      if (fail) {
        if (error.some((l) => l.trim())) flush();
        names.push(fail[1]);
      } else if (names.length > 0) error.push(content);
    }
    flush();
  });
  return tests;
}

/** " FAIL   unit  src/a.test.ts > suite > test", or "src/a.test.ts [ src/a.test.ts ]" for a file. */
function parseFail(text: string): Pick<FailedTest, "project" | "file" | "suites" | "name"> {
  const [head, ...path] = text.replace(/\s+\[ .* \]\s*$/, "").split(" > ");
  const words = head.trim().split(/\s+/);
  const file = words.pop() ?? "";
  return { project: words.join(" ") || null, file, suites: path.slice(0, -1), name: path.at(-1) ?? null };
}

/**
 * The output of the step that failed: what it printed after its last group (the step's command,
 * which GitHub folds), up to the error that ended it.
 */
function failedStepEnd(lines: string[]): string[] {
  const end = lastIndex(lines, lines.length, (l) => l.startsWith("##[error]"));
  if (end < 0) return [];
  const start = lastIndex(lines, end, (l) => l.startsWith("##[endgroup]"));
  const output = lines
    .slice(start + 1, end)
    .filter((l) => !l.startsWith("##["))
    .join("\n")
    .replace(/^\n+|\s+$/g, "");
  return output ? output.split("\n").slice(-MAX_LINES) : [];
}

function lastIndex(lines: string[], before: number, match: (line: string) => boolean): number {
  for (let i = before - 1; i >= 0; i--) if (match(lines[i])) return i;
  return -1;
}
