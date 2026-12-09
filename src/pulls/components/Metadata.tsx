import * as Popover from "@radix-ui/react-popover";
import { Check, LoaderCircle, Plus, Tag, UserPlus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useAssignSelf, useRepoLabels, useToggleLabel } from "../lib/queries";
import { cn } from "../lib/utils";
import type { Label, PullDetail, RepoLabel } from "../types";
import { LinearLinks, useLinearIssues } from "./Linear";
import { Avatar, LabelChip, Tooltip } from "./ui";

/**
 * Its Linear issues, its labels, with a picker, and who it's assigned to, with a button to assign
 * yourself (a cross on "Assigned to" unassigns you).
 */
export function PeopleAndLabels({ pull }: { pull: PullDetail }) {
  const assign = useAssignSelf(pull);
  const toggle = useToggleLabel(pull);
  const assigned = pull.assignees.some((a) => a.id === pull.viewer.id);
  const error = assign.error ?? toggle.error;
  const issues = useLinearIssues(pull);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {issues.length > 0 && (
          <>
            <LinearLinks issues={issues} />
            <span className="mx-1 h-4 w-px bg-border-subtle" />
          </>
        )}
        {pull.labels.map((l) => (
          <span key={l.name} className="group/label relative inline-flex">
            <LabelChip {...l} />
            {l.id && (
              <Tooltip label={`Remove ${l.name}`}>
                <button
                  type="button"
                  aria-label={`Remove ${l.name}`}
                  onClick={() => toggle.mutate({ label: l as Required<Label>, add: false })}
                  className="absolute -top-1 -right-1 hidden size-3.5 items-center justify-center rounded-full border border-border bg-bg-raised text-fg-subtle group-hover/label:flex hover:text-fg"
                >
                  <X size={9} strokeWidth={3} />
                </button>
              </Tooltip>
            )}
          </span>
        ))}
        <LabelPicker pull={pull} onToggle={(label, add) => toggle.mutate({ label, add })} />
        {pull.canEdit && <QuickLabels pull={pull} onAdd={(label) => toggle.mutate({ label, add: true })} />}
        <span className="mx-1 h-4 w-px bg-border-subtle" />
        {pull.assignees.length > 0 && (
          <span
            className={cn(
              "group/assignees relative flex h-6 items-center gap-1 rounded-md border border-transparent px-1.5 text-[12px] text-fg-faint",
              assigned && "hover:border-border-subtle",
              assign.isPending && "opacity-50",
            )}
          >
            Assigned to
            {pull.assignees.map((a) => (
              <Tooltip key={a.id} label={a.login}>
                <span>
                  <Avatar actor={a} size={18} />
                </span>
              </Tooltip>
            ))}
            {assigned && !assign.isPending && (
              <Tooltip label="Unassign me">
                <button
                  type="button"
                  aria-label="Unassign me"
                  onClick={() => assign.mutate(false)}
                  className="absolute -top-1.5 -right-1.5 hidden size-3.5 items-center justify-center rounded-full border border-border bg-bg-raised text-fg-subtle group-hover/assignees:flex hover:text-fg"
                >
                  <X size={9} strokeWidth={3} />
                </button>
              </Tooltip>
            )}
          </span>
        )}
        {!assigned && (
          <button
            type="button"
            disabled={assign.isPending}
            onClick={() => assign.mutate(true)}
            className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] text-fg-subtle hover:bg-bg-hover hover:text-fg disabled:opacity-60"
          >
            {assign.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <UserPlus size={13} />}
            Assign me
          </button>
        )}
      </div>
      {error && <p className="selectable text-[12px] text-del">Couldn't change it on GitHub: {error.message ?? String(error)}</p>}
    </div>
  );
}

/** How many of the repository's most used labels are offered to add in a click. */
const QUICK_LABELS = 3;

/**
 * The repository's most used labels (on its last 100 pull requests) that the pull request hasn't
 * got, to add in a click.
 */
function QuickLabels({ pull, onAdd }: { pull: PullDetail; onAdd: (label: RepoLabel) => void }) {
  const labels = useRepoLabels(pull.repo, pull.labels, true).data;
  const top = useMemo(() => {
    const applied = new Set(pull.labels.map((l) => l.id));
    return (labels ?? [])
      .filter((l) => l.uses > 1 && !applied.has(l.id))
      .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
      .slice(0, QUICK_LABELS);
  }, [labels, pull.labels]);
  return top.map((label) => (
    <Tooltip key={label.id} label={`Add ${label.name} · on ${label.uses} of the last 100 pull requests`}>
      <button
        type="button"
        onClick={() => onAdd(label)}
        className="inline-flex h-6 items-center gap-1.5 rounded-full border border-dashed border-border px-2 text-[11.5px] text-fg-subtle hover:border-fg-faint hover:bg-bg-hover hover:text-fg"
      >
        <Plus size={11} />
        <span className="size-2 rounded-full" style={{ background: `#${label.color}` }} />
        {label.name}
      </button>
    </Tooltip>
  ));
}

/**
 * The repository's labels, to add or remove one in a click. Type to filter; ↵ toggles the first
 * match.
 */
function LabelPicker({ pull, onToggle }: { pull: PullDetail; onToggle: (label: Required<Label>, add: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const labels = useRepoLabels(pull.repo, pull.labels, open);
  const applied = new Set(pull.labels.map((l) => l.id));
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const all = labels.data ?? [];
    return words.length ? all.filter((l) => words.every((w) => `${l.name} ${l.description ?? ""}`.toLowerCase().includes(w))) : all;
  }, [labels.data, filter]);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setFilter("");
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] text-fg-subtle hover:bg-bg-hover hover:text-fg data-[state=open]:bg-bg-active data-[state=open]:text-fg"
        >
          <Tag size={12} />
          {pull.labels.length ? "Edit labels" : "Add labels"}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          className="z-50 flex max-h-96 w-80 flex-col overflow-hidden rounded-lg border border-border bg-bg-raised shadow-xl shadow-black/30"
        >
          <input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shown[0]) onToggle(shown[0], !applied.has(shown[0].id));
            }}
            placeholder="Filter labels"
            spellCheck={false}
            className="h-9 shrink-0 border-b border-border-subtle bg-transparent px-3 text-[12.5px] text-fg outline-none placeholder:text-fg-faint"
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {labels.isPending ? (
              <p className="flex items-center gap-2 px-2 py-2 text-[12px] text-fg-faint">
                <LoaderCircle size={12} className="animate-spin" /> Loading labels…
              </p>
            ) : labels.isError ? (
              <p className="px-2 py-2 text-[12px] text-del">{labels.error.message}</p>
            ) : shown.length === 0 ? (
              <p className="px-2 py-2 text-[12px] text-fg-faint">{filter ? "No labels match" : "This repository has no labels"}</p>
            ) : (
              shown.map((label) => {
                const on = applied.has(label.id);
                return (
                  <button
                    key={label.id}
                    type="button"
                    onClick={() => onToggle(label, !on)}
                    className={cn("flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-hover", on && "text-fg")}
                  >
                    <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">{on && <Check size={13} className="text-accent" />}</span>
                    <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: `#${label.color}` }} />
                    <span className="min-w-0">
                      <span className="block truncate text-[12.5px] text-fg-muted">{label.name}</span>
                      {label.description && <span className="block truncate text-[11.5px] text-fg-faint">{label.description}</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
