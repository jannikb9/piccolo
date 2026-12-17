import { useMemo } from "react";
import { openLink } from "../lib/api";
import { linearIssues, type LinearIssue } from "../lib/linear";
import type { PullDetail } from "../types";
import { IconButton, Tooltip } from "./ui";

/** Linear's mark, so its issues read as Linear's at a glance. */
export function LinearIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="currentColor" aria-hidden>
      <path d="M1.225 61.523c-.222-.949.908-1.546 1.597-.857l36.512 36.512c.69.69.092 1.82-.857 1.597-18.425-4.323-32.93-18.827-37.252-37.252ZM.002 46.889a.99.99 0 0 0 .29.76L52.35 99.709c.201.2.478.307.761.29 2.37-.149 4.694-.46 6.963-.927.764-.157 1.03-1.096.478-1.648L2.576 39.448c-.552-.551-1.491-.286-1.648.479a50.067 50.067 0 0 0-.926 6.962ZM4.21 29.705a.988.988 0 0 0 .208 1.1l64.776 64.776c.29.29.726.375 1.1.208a49.908 49.908 0 0 0 5.185-2.684c.552-.328.637-1.087.183-1.541L8.436 24.337c-.454-.454-1.213-.37-1.541.183a49.896 49.896 0 0 0-2.684 5.185Zm8.448-11.631c-.37-.37-.393-.964-.044-1.354C21.78 6.46 35.111 0 49.952 0 77.592 0 100 22.407 100 50.048c0 14.84-6.46 28.172-16.72 37.338-.39.348-.984.325-1.354-.045L12.659 18.074Z" />
    </svg>
  );
}

const useLinearIssues = (pull: Pick<PullDetail, "body" | "comments">) => useMemo(() => linearIssues(pull), [pull]);

const issueLabel = (issue: LinearIssue) => (issue.title ? `${issue.key} ${issue.title}` : `Open ${issue.key} in Linear`);

/** Opens the pull request's Linear issue, for the top bar. Several are listed on Overview instead (`LinearLinks`). */
export function LinearButton({ pull }: { pull: PullDetail }) {
  const issues = useLinearIssues(pull);
  if (issues.length !== 1) return null;
  const [issue] = issues;
  return (
    <IconButton label={issueLabel(issue)} onClick={() => openLink(issue.url)}>
      <LinearIcon size={14} />
    </IconButton>
  );
}

/** The pull request's Linear issues on a line, each a small link to it, when it has several; one is in the top bar (`LinearButton`). */
export function LinearLinks({ pull }: { pull: PullDetail }) {
  const issues = useLinearIssues(pull);
  if (issues.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {issues.map((issue) => (
        <Tooltip key={issue.key} label={issueLabel(issue)}>
          <button
            type="button"
            onClick={() => openLink(issue.url)}
            className="inline-flex h-5 items-center gap-1 rounded px-1 font-mono first:-ml-1 text-[11.5px] text-fg-subtle hover:bg-bg-hover hover:text-fg"
          >
            <LinearIcon />
            {issue.key}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
