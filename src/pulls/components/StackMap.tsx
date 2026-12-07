import { CircleDot, ExternalLink, GitBranch, Link, UserCheck } from "lucide-react";
import type { MouseEvent } from "react";
import { openLink } from "../lib/api";
import { stackBelow, stackUrl } from "../lib/stacks";
import { cn } from "../lib/utils";
import { useStore } from "../store";
import type { PullDetail, Stack, StackLayer } from "../types";
import { ChecksIcon, PullStateIcon } from "./Sidebar";
import { CopyButton, IconButton, SectionTitle, Tooltip } from "./ui";

/**
 * The stack the pull request is a layer of, as GitHub's stack map shows it: top layer first, the
 * base branch at the bottom. A layer opens in Piccolo (⌘-click: on GitHub). The open layers below
 * this one merge with it. The stack's own page on GitHub can be copied or opened from its title.
 */
export function StackMap({ pull }: { pull: PullDetail & { stack: Stack } }) {
  const { stack } = pull;
  const follow = useStore((s) => s.follow);
  const below = new Set(stackBelow(pull).map((l) => l.number));
  const url = stackUrl(pull.repo, stack);
  const open = (layer: StackLayer) => (e: MouseEvent) => (e.metaKey ? openLink(layer.url) : follow(`${pull.repo}#${layer.number}`));
  return (
    <section id="stack">
      <SectionTitle
        count={stack.size}
        right={
          <>
            <CopyButton text={url} label="Copy the stack's link" icon={Link} size={13} className="size-6" />
            <IconButton label="Open the stack on GitHub" onClick={() => openLink(url)} className="size-6">
              <ExternalLink size={13} />
            </IconButton>
          </>
        }
      >
        Stack
      </SectionTitle>
      <ol className="overflow-hidden rounded-lg border border-border-subtle bg-bg-raised">
        {[...stack.layers].reverse().map((layer, i) => {
          const current = layer.number === pull.number;
          return (
            <li key={layer.number} className="relative border-b border-border-subtle">
              <Rail above={i > 0} below />
              <Tooltip label={current ? "The pull request shown" : "Open it · ⌘-click opens it on GitHub"} side="top">
                <button
                  type="button"
                  disabled={current}
                  onClick={open(layer)}
                  className={cn(
                    "flex w-full items-center gap-2.5 py-2 pr-3 pl-3 text-left text-[13px]",
                    current ? "bg-bg-active" : "hover:bg-bg-hover",
                    layer.state !== "open" && "opacity-60",
                  )}
                >
                  <span className="tabular w-4 shrink-0 text-right text-[11.5px] text-fg-faint">{layer.position}</span>
                  <span className="flex shrink-0 p-px">
                    <PullStateIcon pull={layer} />
                  </span>
                  <span className={cn("truncate", current ? "font-semibold text-fg" : "text-fg-muted")}>{layer.title}</span>
                  <span className="shrink-0 text-fg-faint">#{layer.number}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-[11.5px] text-fg-faint">
                    {current && <span className="text-fg-subtle">This one</span>}
                    {below.has(layer.number) && (
                      <Tooltip label={`Merging #${pull.number} merges this one too: a stack merges from the bottom up`}>
                        <span>Merges with it</span>
                      </Tooltip>
                    )}
                    <LayerReview layer={layer} />
                    {layer.state === "open" && <ChecksIcon state={layer.checks} />}
                  </span>
                </button>
              </Tooltip>
            </li>
          );
        })}
        <li className="relative flex items-center gap-2.5 py-2 pr-3 pl-3 text-[12px] text-fg-subtle">
          <Rail above below={false} />
          <span className="w-4 shrink-0" />
          <span className="flex shrink-0 p-px">
            <GitBranch size={14} className="text-fg-faint" />
          </span>
          <span className="rounded bg-bg-active px-1.5 py-0.5 font-mono text-[11.5px]">{stack.base}</span>
        </li>
      </ol>
    </section>
  );
}

/** The line the layers' icons sit on, down to the base branch. */
function Rail({ above, below }: { above: boolean; below: boolean }) {
  // Centered under the icons: the padding (12), the position's column (16), the gap (10), half an icon (8).
  // It stops short of the icon, which is drawn without a background.
  const line = "pointer-events-none absolute left-[45.5px] w-px bg-border h-[calc(50%-10px)]";
  return (
    <>
      {above && <span className={cn(line, "top-0")} />}
      {below && <span className={cn(line, "bottom-0")} />}
    </>
  );
}

/** Approved, or changes requested; nothing while it waits. */
function LayerReview({ layer }: { layer: StackLayer }) {
  if (layer.state !== "open") return null;
  if (layer.reviewDecision === "changes_requested")
    return (
      <Tooltip label="Changes requested">
        <CircleDot size={12} className="text-del" />
      </Tooltip>
    );
  if (layer.reviewDecision === "approved")
    return (
      <Tooltip label="Approved">
        <UserCheck size={12} className="text-add" />
      </Tooltip>
    );
  return null;
}
