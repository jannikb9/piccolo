import { ArrowUp, ChevronRight, CircleAlert, CircleCheck, CircleMinus, CircleSlash, CircleX, LoaderCircle, RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { openLink } from "../lib/api";
import { useJobFailures, useRerun } from "../lib/queries";
import { ciChecks, rerunnable } from "../lib/status";
import { cn, duration, plural } from "../lib/utils";
import type { Check, CheckStatus, PullDetail } from "../types";
import { logError } from "./Failures";
import { IconButton, SectionTitle, Tooltip } from "./ui";

const ORDER: CheckStatus[] = ["failure", "pending", "cancelled", "neutral", "skipped", "success"];

export function StatusIcon({ status, size = 14 }: { status: CheckStatus; size?: number }) {
  switch (status) {
    case "success":
      return <CircleCheck size={size} className="shrink-0 text-add" />;
    case "failure":
      return <CircleX size={size} className="shrink-0 text-del" />;
    case "pending":
      return <LoaderCircle size={size} className="shrink-0 animate-spin text-warn" />;
    case "cancelled":
      return <CircleSlash size={size} className="shrink-0 text-fg-faint" />;
    default:
      return <CircleMinus size={size} className="shrink-0 text-fg-faint" />;
  }
}

/**
 * CI on the newest commit. What needs attention (failing, running) is listed; what passed folds
 * into one line, as it rarely matters which. A failed GitHub Actions job says in a line what its
 * log found, which Failures shows in full. Where the signed-in user may, failed jobs can be rerun,
 * one or all.
 */
export function Checks({ pull, onShowFailures }: { pull: PullDetail; onShowFailures: (job: number) => void }) {
  const ci = ciChecks(pull.checks).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const attention = ci.filter((c) => c.status === "failure" || c.status === "pending");
  const rest = ci.filter((c) => !attention.includes(c));
  const [showRest, setShowRest] = useState(false);
  const passed = rest.filter((c) => c.status === "success").length;
  const rerun = useRerun(pull);
  const failed = pull.canEdit ? rerunnable(ci) : [];
  const rerunning = (c: Check) => rerun.isPending && (rerun.variables.all || rerun.variables.checks[0].id === c.id);
  return (
    <section id="checks">
      <SectionTitle
        count={ci.length}
        right={
          <>
            {rerun.error && (
              <Tooltip label={rerun.error.message}>
                <span className="flex max-w-60 items-center gap-1 truncate text-[12px] text-del">
                  <CircleAlert size={13} className="shrink-0" />
                  <span className="truncate">{rerun.error.message}</span>
                </span>
              </Tooltip>
            )}
            {failed.length > 0 && (
              <button
                type="button"
                disabled={rerun.isPending}
                onClick={() => rerun.mutate({ checks: failed, all: true })}
                className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-fg-subtle hover:bg-bg-hover hover:text-fg disabled:opacity-50"
              >
                {rerun.isPending && rerun.variables.all ? <LoaderCircle size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                {failed.length === 1 ? "Rerun failed job" : `Rerun ${failed.length} failed jobs`}
              </button>
            )}
          </>
        }
      >
        Checks
      </SectionTitle>
      {ci.length === 0 ? (
        <p className="text-[12.5px] text-fg-faint">No checks ran on the newest commit.</p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border-subtle bg-bg-raised">
          {attention.map((c) => (
            <div key={c.id} className="border-t border-border-subtle first:border-t-0">
              <CheckRow
                check={c}
                action={
                  failed.includes(c) && (
                    <IconButton label="Rerun this job and the jobs that need it" disabled={rerun.isPending} onClick={() => rerun.mutate({ checks: [c], all: false })} className="-my-1 size-6">
                      {rerunning(c) ? <LoaderCircle size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                    </IconButton>
                  )
                }
              />
              {c.status === "failure" && c.job !== null && <FailureNote repo={pull.repo} job={c.job} onShow={() => onShowFailures(c.job!)} />}
            </div>
          ))}
          {rest.length > 0 && (
            <button
              type="button"
              onClick={() => setShowRest((s) => !s)}
              className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12.5px] text-fg-subtle hover:bg-bg-hover"
            >
              <ChevronRight size={13} className={cn("transition-transform", showRest && "rotate-90")} />
              <CircleCheck size={14} className="text-add" />
              {passed} passed
              {rest.length > passed && <span className="text-fg-faint">· {rest.length - passed} skipped or neutral</span>}
            </button>
          )}
          {showRest &&
            rest.map((c) => (
              <div key={c.id} className="border-t border-border-subtle">
                <CheckRow check={c} />
              </div>
            ))}
        </div>
      )}
    </section>
  );
}

/** A check, which opens where it ran; `action` goes at its end. */
function CheckRow({ check, action }: { check: Check; action?: ReactNode }) {
  const time =
    check.startedAt && check.completedAt ? duration(check.startedAt, check.completedAt) : check.status === "pending" && check.startedAt ? "running" : null;
  return (
    <div className={cn("flex min-h-9 items-center gap-2 px-3 py-1.5 text-[12.5px]", check.url && "hover:bg-bg-hover")}>
      <button type="button" disabled={!check.url} onClick={() => check.url && openLink(check.url)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <StatusIcon status={check.status} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-fg-muted">{check.name}</span>
          <span className="block truncate text-[11.5px] text-fg-faint">{[check.group, check.description].filter(Boolean).join(" · ")}</span>
        </span>
        {check.required && (
          <Tooltip label="Required to merge">
            <span className="rounded border border-border px-1 text-[10.5px] text-fg-subtle">Required</span>
          </Tooltip>
        )}
        {time && <span className="tabular shrink-0 text-[11.5px] text-fg-faint">{time}</span>}
      </button>
      {action}
    </div>
  );
}

/** What a failed job's log found, in a line: Failures, above, shows it in full. */
function FailureNote({ repo, job, onShow }: { repo: string; job: number; onShow: () => void }) {
  const failures = useJobFailures(repo, job);
  const note = "pl-[34px] pb-2 text-[11.5px]";
  if (failures.isPending)
    return (
      <p className={cn(note, "flex items-center gap-2 text-fg-faint")}>
        <LoaderCircle size={11} className="animate-spin" /> Reading the log…
      </p>
    );
  if (failures.isError) return <p className={cn(note, "text-fg-faint")}>{logError(failures.error)}</p>;
  const found = failures.data;
  if (found.kind === "none") return null;
  const what = found.kind === "tests" ? plural(found.tests.length, "failed test") : found.kind === "errors" ? plural(found.lines.length, "error") : "What the failed step printed";
  return (
    <p className={note}>
      <button type="button" onClick={onShow} className="inline-flex items-center gap-1 text-fg-subtle hover:text-fg">
        {what}
        <ArrowUp size={11} />
      </button>
    </p>
  );
}
