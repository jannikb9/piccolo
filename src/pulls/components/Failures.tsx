import { CircleX, ExternalLink, LoaderCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import type { FailedTest, JobFailures } from "../lib/failures";
import { useJobsFailures } from "../lib/queries";
import { ciChecks } from "../lib/status";
import { cn, plural } from "../lib/utils";
import type { Check, PullDetail } from "../types";
import { openLink } from "../lib/api";
import { CopyButton, IconButton, SectionTitle } from "./ui";

/** One thing to read: a failed test, or what a job without tests printed. Keyed `job:index`. */
type Entry = { key: string; check: Check } & ({ test: FailedTest } | { log: Exclude<JobFailures, { kind: "tests" | "none" }> });

/** Failed GitHub Actions jobs, as Checks lists them first. */
export const failedJobs = (pull: PullDetail) =>
  ciChecks(pull.checks)
    .filter((c) => c.status === "failure" && c.job !== null)
    .sort((a, b) => a.name.localeCompare(b.name));

/**
 * Failed actions: what the failed jobs' logs say, across all of them, with room to read it: the
 * failed tests (or a job's errors) on the left, the selected one's whole error on the right.
 * Narrow, they stack.
 */
export function Failures({ pull, selected, onSelect }: { pull: PullDetail; selected: string | null; onSelect: (key: string) => void }) {
  const jobs = failedJobs(pull);
  const results = useJobsFailures(
    pull.repo,
    jobs.map((c) => c.job!),
  );
  // Failed tests lead, then errors; the last lines of a step say least ("Can merge PR" failing too).
  const rank = (found: JobFailures | undefined) => ({ tests: 0, errors: 1, end: 3, none: 4 })[found?.kind ?? "none"] ?? 2;
  const groups = jobs
    .map((check, i) => ({ check, result: results[i], entries: entriesOf(check, results[i].data) }))
    .sort((a, b) => (a.result.isPending ? 2 : rank(a.result.data)) - (b.result.isPending ? 2 : rank(b.result.data)));
  const entries = groups.flatMap((g) => g.entries);
  const current = entries.find((e) => e.key === selected) ?? entries[0];
  const list = useRef<HTMLDivElement>(null);
  // Keeps what's selected in sight in the list, also when it's chosen from Checks.
  useEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>(`[data-entry="${current?.key}"]`);
    if (!box || !row) return;
    const header = box.querySelector<HTMLElement>("[data-job]")?.offsetHeight ?? 0;
    if (row.offsetTop - header < box.scrollTop) box.scrollTop = row.offsetTop - header;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [current?.key]);
  // After the hooks: React needs the same ones on every render.
  if (entries.length === 0 && !results.some((r) => r.isPending)) return null;
  return (
    <section id="failures" className="@container">
      <SectionTitle count={jobs.length}>Failed actions</SectionTitle>
      <div className="grid overflow-hidden rounded-lg border border-border-subtle bg-bg-raised @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div ref={list} className="relative max-h-72 overflow-auto border-b @3xl:max-h-[30rem] border-border-subtle pb-1.5 @3xl:border-r @3xl:border-b-0">
          {groups.map(({ check, result, entries }) => (
            <div key={check.id}>
              <p data-job className="sticky top-0 z-10 flex items-center gap-1.5 border-b border-border-subtle bg-bg-raised px-3 py-1.5 text-[12px]">
                <CircleX size={13} className="shrink-0 text-del" />
                <span className="truncate font-medium text-fg-muted">{check.name}</span>
                <span className="shrink-0 truncate text-fg-faint">{check.group}</span>
              </p>
              {result.isPending && (
                <p className="flex items-center gap-2 px-3 py-1.5 text-[11.5px] text-fg-faint">
                  <LoaderCircle size={11} className="animate-spin" /> Reading the log…
                </p>
              )}
              {result.isError && <p className="px-3 py-1.5 text-[11.5px] text-fg-faint">{logError(result.error)}</p>}
              <EntryList entries={entries} current={current} onSelect={onSelect} />
            </div>
          ))}
        </div>
        <div className="max-h-[30rem] min-w-0 overflow-auto p-3">{current ? <EntryDetail entry={current} /> : null}</div>
      </div>
    </section>
  );
}

function entriesOf(check: Check, found: JobFailures | undefined): Entry[] {
  if (!found || found.kind === "none") return [];
  if (found.kind === "tests") return found.tests.map((test, i) => ({ key: `${check.job}:${i}`, check, test }));
  return [{ key: `${check.job}:0`, check, log: found }];
}

/** GitHub deletes logs after a while (90 days by default), and answers "Gone". */
export const logError = (error: Error) => (error.message.includes("HTTP 410") ? "GitHub no longer has this job's log." : `Couldn't read the log: ${error.message}`);

/** A job's entries; tests under their file. */
function EntryList({ entries, current, onSelect }: { entries: Entry[]; current: Entry | undefined; onSelect: (key: string) => void }) {
  let file: string | null = null;
  return entries.map((entry) => {
    const where = "test" in entry ? JSON.stringify([entry.test.task, entry.test.project, entry.test.file]) : null;
    const header = where !== null && where !== file && "test" in entry;
    file = where;
    return (
      <div key={entry.key}>
        {header && (
          <div className="px-3 pt-2 pb-0.5">
            <FileLine test={entry.test} />
          </div>
        )}
        <button
          type="button"
          data-entry={entry.key}
          onClick={() => onSelect(entry.key)}
          className={cn(
            "mx-1.5 flex w-[calc(100%-12px)] flex-col rounded px-1.5 py-1 text-left",
            entry.key === current?.key ? "bg-bg-active" : "hover:bg-bg-hover",
          )}
        >
          <span className="w-full truncate text-[12px] text-fg-muted">
            {"test" in entry ? (entry.test.name ?? <span className="italic">The whole file failed</span>) : entry.log.kind === "errors" ? plural(entry.log.lines.length, "error") : "End of the log"}
            {"test" in entry && entry.test.attempts > 1 && <span className="text-fg-faint"> · {entry.test.attempts} tries</span>}
          </span>
          <span className="w-full truncate font-mono text-[11px] text-del">{"test" in entry ? entry.test.message : entry.log.lines[0]}</span>
        </button>
      </div>
    );
  });
}

/** The selected failure in full: where it is, and its whole error. */
function EntryDetail({ entry }: { entry: Entry }) {
  const test = "test" in entry ? entry.test : null;
  const text = test ? test.details || test.message : "log" in entry ? entry.log.lines.join("\n") : "";
  const [first, ...rest] = text.split("\n");
  const title = test ? [...test.suites, test.name ?? "The whole file failed"].join(" › ") : entry.check.name;
  return (
    <div className="space-y-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          {test ? (
            <FileLine test={test} />
          ) : (
            <p className="truncate text-[11px] text-fg-faint">
              {entry.check.group} · {"log" in entry && entry.log.kind === "errors" ? "the errors it reported" : "the last lines of the step that failed"}
            </p>
          )}
          <h3 className="selectable text-[13.5px] leading-5 font-medium text-fg">
            {test && test.suites.length > 0 && <span className="font-normal text-fg-subtle">{test.suites.join(" › ")} › </span>}
            {test ? (test.name ?? <span className="italic">The whole file failed</span>) : entry.check.name}
          </h3>
          {test && test.attempts > 1 && <p className="text-[11.5px] text-fg-faint">Failed all {test.attempts} tries</p>}
        </div>
        <CopyButton text={test ? `${test.file} › ${title}\n\n${text}` : text} label="Copy the failure" />
        {entry.check.url && (
          <IconButton label="Open the job on GitHub" onClick={() => openLink(entry.check.url!)}>
            <ExternalLink size={13} />
          </IconButton>
        )}
      </div>
      <pre className="selectable rounded-md break-words whitespace-pre-wrap bg-bg-inset px-3 py-2.5 font-mono text-[12px] leading-[18px] text-fg-muted">
        <span className="text-del">{first}</span>
        {rest.length > 0 && `\n${rest.join("\n")}`}
      </pre>
    </div>
  );
}

/** The test file, its package and Vitest project. A long path loses its folders, not its name. */
function FileLine({ test }: { test: FailedTest }) {
  const slash = test.file.lastIndexOf("/") + 1;
  return (
    <p className="selectable flex min-w-0 font-mono text-[11px] whitespace-pre text-fg-faint" title={test.file}>
      {[test.task, test.project].filter(Boolean).map((label) => (
        <span key={label} className="shrink-0">
          {label} ·{" "}
        </span>
      ))}
      <span className="min-w-0 truncate">{test.file.slice(0, slash)}</span>
      <span className="shrink-0 text-fg-subtle">{test.file.slice(slash)}</span>
    </p>
  );
}
