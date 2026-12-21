import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, CircleAlert, Ellipsis, GitMerge, GitPullRequestClosed, GitPullRequestDraft, Link, LoaderCircle, RefreshCcw, RotateCcw, Send, TriangleAlert, type LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { mergeMessage, type MergeMessage } from "../lib/mergeMessage";
import { useMerge, usePullAction, usePullCommits, type PullAction } from "../lib/queries";
import { mergeability } from "../lib/stacks";
import { blockedBy } from "../lib/status";
import { useShortcut } from "../lib/shortcuts";
import { cn, plural } from "../lib/utils";
import type { MergeMethod, PullDetail, StackLayer } from "../types";
import { Tooltip } from "./ui";

const MERGE: Record<MergeMethod, { label: string; bypass: string; detail: (pull: PullDetail) => string }> = {
  MERGE: {
    label: "Merge",
    bypass: "Bypass and merge",
    detail: (p) => `Merges its ${plural(p.commitCount, "commit")} into ${p.baseRef} with a merge commit.`,
  },
  SQUASH: {
    label: "Squash and merge",
    bypass: "Bypass and squash",
    detail: (p) => `Squashes its ${plural(p.commitCount, "commit")} into one on ${p.baseRef}.`,
  },
  REBASE: {
    label: "Rebase and merge",
    bypass: "Bypass and rebase",
    detail: (p) => `Adds its ${plural(p.commitCount, "commit")} onto ${p.baseRef}, one by one.`,
  },
};

/** "#1", "#1 and #2", "#1, #2 and #3". */
const numbers = (layers: StackLayer[]) => {
  const all = layers.map((l) => `#${l.number}`);
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0];
};

/**
 * What merging does. In a stack, the open layers below (`below`) merge with it, from the bottom up,
 * into the stack's base branch, each as GitHub would merge it alone.
 */
function mergeDetail(pull: PullDetail, method: MergeMethod, below: StackLayer[]): string {
  if (below.length === 0 || !pull.stack) return MERGE[method].detail(pull);
  const base = pull.stack.base;
  const each = { MERGE: `each with a merge commit into ${base}`, SQUASH: `each squashed into one commit on ${base}`, REBASE: `each one's commits added onto ${base}` }[method];
  return `Merges ${numbers(below)} below it too, from the bottom up: ${each}.`;
}

/** The branch a merge lands on: a stack's base when layers below merge with it. */
const mergeTarget = (pull: PullDetail, below: StackLayer[]) => (below.length > 0 && pull.stack ? pull.stack.base : pull.baseRef);

type PullActions = {
  run: (action: PullAction) => void;
  merge: ReturnType<typeof useMerge>;
  /** A change is being made: every button waits. */
  busy: boolean;
  /** The change being made, whose button spins. */
  running: PullAction | null;
  error: Error | null;
};

const PullActionsContext = createContext<PullActions | null>(null);

/**
 * What GitHub's pull request page offers, for the buttons across the pull request's view: mark it
 * ready for review (on its state, `ReadyButton`) or back to a draft, update its branch with the base
 * (on Overview's Merge tile, `UpdateBranch`), merge it, close or reopen it. One change at a time:
 * while one is made, they all wait.
 */
export function PullActionsProvider({ pull, children }: { pull: PullDetail; children: ReactNode }) {
  const action = usePullAction(pull);
  const merge = useMerge(pull);
  const busy = action.isPending || merge.isPending;
  const open = pull.state === "open";
  const run = (a: PullAction) => action.mutate(a);
  useShortcut("u", () => run("updateMerge"), open && pull.canUpdateBranch && !busy);
  return (
    <PullActionsContext.Provider value={{ run, merge, busy, running: action.isPending ? action.variables : null, error: action.error ?? merge.error }}>
      {children}
    </PullActionsContext.Provider>
  );
}

function usePullActions() {
  const actions = useContext(PullActionsContext);
  if (!actions) throw new Error("No PullActionsProvider above");
  return actions;
}

/** Whether the signed-in user may mark it ready for review. */
export const canMarkReady = (pull: PullDetail) => pull.state === "open" && pull.draft && pull.canEdit;

/** "Ready for review", the half of a draft's state that ends it. */
export function ReadyButton({ pull }: { pull: PullDetail }) {
  const { run, busy, running } = usePullActions();
  useShortcut("r", () => run("markReady"), canMarkReady(pull) && !busy);
  return (
    <Tooltip label="Mark it ready for review · R">
      <button
        type="button"
        disabled={busy}
        aria-busy={running === "markReady"}
        onClick={() => run("markReady")}
        className="flex items-center gap-1.5 border-l border-primary/60 pr-2.5 pl-2 text-add hover:bg-add-bg disabled:opacity-50 aria-busy:opacity-100"
      >
        <ActionIcon icon={Send} loading={running === "markReady"} />
        Ready for review
      </button>
    </Tooltip>
  );
}

/**
 * The title row's actions: merge it or reopen it, and the less frequent ones in a menu. Shown only
 * where GitHub lets the signed-in user do it. `unmerged` is what its worktree has that GitHub
 * doesn't (see `localChanges`): merging then takes another step.
 */
export function Actions({ pull, unmerged }: { pull: PullDetail; unmerged: string | null }) {
  const { run, merge, busy, running, error } = usePullActions();
  const open = pull.state === "open";
  const canReopen = pull.state === "closed" && pull.canEdit;
  const { canMerge, canBypass, below } = mergeability(pull);
  // GitHub can't tell whether it can be merged while it merges it: read then, the button stays as it was clicked.
  const merging = open && merge.isPending;
  const bypass = merging ? merge.variables.bypass : canBypass;
  useShortcut("r", () => run("reopen"), canReopen && !busy);
  return (
    <span className="flex items-center gap-1.5">
      {error && (
        <Tooltip label={error.message ?? String(error)}>
          <span className="flex max-w-60 items-center gap-1 truncate text-[12px] text-del">
            <CircleAlert size={13} className="shrink-0" />
            <span className="truncate">{error.message ?? String(error)}</span>
          </span>
        </Tooltip>
      )}
      {(canMerge || canBypass || merging) && (
        <MergeButton
          key={pull.id}
          pull={pull}
          below={below}
          bypass={bypass}
          unmerged={unmerged}
          disabled={busy}
          loading={merge.isPending}
          onMerge={(method, message) => merge.mutate({ method, message, bypass })}
        />
      )}
      {canReopen && (
        <Tooltip label="Reopen it · R">
          <HeaderButton disabled={busy} aria-busy={running === "reopen"} onClick={() => run("reopen")}>
            <ActionIcon icon={RotateCcw} loading={running === "reopen"} />
            Reopen
          </HeaderButton>
        </Tooltip>
      )}
    </span>
  );
}

/** A button's icon, or a spinner in its place while what it does is under way, so the button keeps its size. */
function ActionIcon({ icon: Icon, loading, size = 13 }: { icon: LucideIcon; loading: boolean; size?: number }) {
  return loading ? <LoaderCircle size={size} className="animate-spin" /> : <Icon size={size} />;
}

function HeaderButton({ children, className, ...props }: { children: ReactNode; className?: string } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-[12.5px] font-medium text-fg-muted hover:bg-bg-hover hover:text-fg disabled:opacity-50 aria-busy:opacity-100",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/** Green for a merge GitHub allows; a red outline for one that bypasses its rules. */
const mergeColors = (bypass: boolean) => (bypass ? "border border-del text-del hover:bg-bad-soft" : "bg-primary text-primary-fg hover:bg-primary-hover");

/**
 * GitHub's merge button: the way the signed-in user last merged, or another from its menu. It
 * opens a dialog to confirm, with the commit message it will write. Where GitHub's rules block it
 * but the signed-in user may bypass them (`bypass`), it's outlined in red and says what it skips;
 * GitHub merges without them for those allowed. With changes only on this computer (`unmerged`)
 * the button is off, and its menu offers to merge anyway.
 */
function MergeButton({
  pull,
  below,
  bypass,
  unmerged,
  disabled,
  loading,
  onMerge,
}: {
  pull: PullDetail;
  /** The open layers of its stack below it, which merge with it. */
  below: StackLayer[];
  bypass: boolean;
  unmerged: string | null;
  disabled: boolean;
  loading: boolean;
  onMerge: (method: MergeMethod, message: MergeMessage | null) => void;
}) {
  const [method, setMethod] = useState(pull.mergeMethods[0]);
  const [menu, setMenu] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // While it merges, the button shows that instead.
  const blocked = !!unmerged && !loading;
  const verb = bypass ? MERGE[method].bypass : MERGE[method].label;
  const colors = blocked ? "border border-border text-fg-muted" : bypass ? "border border-del text-del" : "bg-primary text-primary-fg";
  const hover = blocked ? "hover:bg-bg-hover" : bypass ? "hover:bg-bad-soft" : "hover:bg-primary-hover";
  const detail = mergeDetail(pull, method, below);
  return (
    <span className={cn("inline-flex h-7 shrink-0 items-stretch overflow-hidden rounded-md", colors)}>
      <Tooltip
        label={
          blocked
            ? `Its worktree has ${unmerged}, which merging would leave out. Push first, or merge anyway from the menu.`
            : bypass
              ? `Skips what GitHub requires (${blockedBy(pull).toLowerCase()}). ${detail}`
              : detail
        }
      >
        <button
          type="button"
          disabled={disabled}
          // Not `disabled`, which would keep the tooltip that says why from showing.
          aria-disabled={blocked}
          aria-busy={loading}
          onClick={() => !blocked && setConfirming(true)}
          className={cn(
            "flex items-center gap-1.5 px-2.5 text-[12.5px] font-medium whitespace-nowrap disabled:opacity-50 aria-busy:opacity-100",
            blocked ? "cursor-default opacity-50" : hover,
          )}
        >
          <ActionIcon icon={GitMerge} loading={loading} />
          {verb}
        </button>
      </Tooltip>
      {(pull.mergeMethods.length > 1 || blocked) && (
        <Popover.Root open={menu} onOpenChange={setMenu}>
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label="Ways to merge"
              disabled={disabled}
              className={cn("flex w-6 items-center justify-center border-l disabled:opacity-50", blocked ? "border-border" : bypass ? "border-del/50" : "border-black/20", hover)}
            >
              <ChevronDown size={13} />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-lg border border-border bg-bg-raised p-1 shadow-xl shadow-black/30">
              {pull.mergeMethods.map((m) => (
                <MenuItem
                  key={m}
                  title={MERGE[m].label}
                  detail={mergeDetail(pull, m, below)}
                  icon={m === method ? <Check size={14} /> : <span className="block size-3.5" />}
                  onClick={() => {
                    setMenu(false);
                    setMethod(m);
                  }}
                />
              ))}
              {blocked && (
                <div className="mt-1 border-t border-border-subtle pt-1">
                  <MenuItem
                    title={`${verb} anyway`}
                    detail={`Leaves out the ${unmerged} in its worktree.`}
                    icon={<TriangleAlert size={14} />}
                    danger
                    onClick={() => {
                      setMenu(false);
                      setConfirming(true);
                    }}
                  />
                </div>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
      {confirming && (
        <MergeDialog
          pull={pull}
          below={below}
          method={method}
          bypass={bypass}
          unmerged={unmerged}
          onClose={() => setConfirming(false)}
          onConfirm={(message) => onMerge(method, message)}
        />
      )}
    </span>
  );
}

/**
 * Asks before merging, as GitHub does, showing the commit message it will write: the one GitHub
 * would suggest, not to be edited. A rebase writes none, so its commits are listed instead. With
 * layers of its stack below it, the pull requests that merge are listed: each gets the message
 * GitHub suggests for it.
 */
function MergeDialog({
  pull,
  below,
  method,
  bypass,
  unmerged,
  onClose,
  onConfirm,
}: {
  pull: PullDetail;
  below: StackLayer[];
  method: MergeMethod;
  bypass: boolean;
  unmerged: string | null;
  onClose: () => void;
  onConfirm: (message: MergeMessage | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const stacked = below.length > 0;
  // With layers below, GitHub writes each one's message: there's none to show.
  const commits = usePullCommits(pull, !stacked);
  const message = commits.data && !stacked ? mergeMessage(pull, commits.data, method) : null;
  const close = () => dialog.current?.close();
  const verb = bypass ? MERGE[method].bypass : MERGE[method].label;
  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      // A click on the backdrop lands on the dialog itself.
      onClick={(e) => e.target === dialog.current && close()}
      className="m-auto w-[min(600px,calc(100vw-32px))] overflow-hidden rounded-xl border border-border bg-bg-raised p-0 text-fg shadow-2xl shadow-black/40 backdrop:bg-black/50"
    >
      <div className="space-y-3 p-4">
        <div className="space-y-1">
          <h2 className="text-[15px] font-semibold">
            {verb} #{pull.number} into {mergeTarget(pull, below)}?
          </h2>
          <p className="text-[12.5px] text-fg-subtle">{mergeDetail(pull, method, below)} It can't be undone.</p>
        </div>
        {unmerged && (
          <p className="flex items-start gap-2 rounded-md bg-warn-soft px-3 py-2 text-[12.5px] text-fg">
            <TriangleAlert size={14} className="mt-0.5 shrink-0 text-warn" />
            Merging leaves out the {unmerged} in its worktree.
          </p>
        )}
        {stacked ? (
          <div>
            <p className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-fg-subtle uppercase">Pull requests, in the order they merge</p>
            <ol className="max-h-72 overflow-auto rounded-md border border-border-subtle bg-bg-inset px-3 py-2 text-[12.5px] leading-[20px] text-fg-muted">
              {[...below, { number: pull.number, title: pull.title }].map((l) => (
                <li key={l.number} className="truncate">
                  <span className="text-fg-faint">#{l.number}</span> {l.title}
                </li>
              ))}
            </ol>
            <p className="mt-1.5 text-[12px] text-fg-faint">Each with the commit message GitHub suggests for it.</p>
          </div>
        ) : (
          <div>
            <p className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-fg-subtle uppercase">{method === "REBASE" ? "Commits" : "Commit message"}</p>
            <div className="overflow-hidden rounded-md border border-border-subtle bg-bg-inset">
              {commits.isPending ? (
                <p className="flex items-center gap-2 px-3 py-2.5 text-[12px] text-fg-faint">
                  <LoaderCircle size={12} className="animate-spin" /> Reading its commits…
                </p>
              ) : commits.isError ? (
                <p className="px-3 py-2.5 text-[12px] text-del">Couldn't read its commits: {commits.error.message}</p>
              ) : message ? (
                <>
                  <p className="selectable border-b border-border-subtle px-3 py-2 font-mono text-[12.5px] font-semibold text-fg">{message.title}</p>
                  <pre className="selectable max-h-72 overflow-auto px-3 py-2 font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap text-fg-muted">
                    {message.body || <span className="font-sans text-fg-faint italic">No description</span>}
                  </pre>
                </>
              ) : (
                <ul className="max-h-72 overflow-auto px-3 py-2 font-mono text-[12px] leading-[18px] text-fg-muted">
                  {commits.data.map((c) => (
                    <li key={c.oid} className="truncate">
                      {c.headline}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
      <footer className="flex justify-end gap-2 border-t border-border-subtle px-4 py-3">
        <HeaderButton onClick={close}>Cancel</HeaderButton>
        <button
          type="button"
          disabled={!stacked && !commits.data}
          onClick={() => {
            onConfirm(message);
            close();
          }}
          className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium disabled:opacity-50", mergeColors(bypass))}
        >
          <GitMerge size={13} />
          {unmerged ? `${verb} anyway` : verb}
        </button>
      </footer>
    </dialog>
  );
}

/**
 * GitHub's "Update branch", on Overview's Merge tile: a merge commit by default (also with U, from
 * either tab), or a rebase from its menu. Nothing where the branch can't be updated.
 */
export function UpdateBranch({ pull }: { pull: PullDetail }) {
  const { run, busy, running } = usePullActions();
  const [open, setOpen] = useState(false);
  const shown = pull.state === "open" && pull.canUpdateBranch;
  const loading = running === "updateMerge" || running === "updateRebase";
  useShortcut("U", () => setOpen((o) => !o), shown && !busy);
  if (!shown && !loading) return null;
  return (
    <span className="ml-auto inline-flex h-6 shrink-0 items-stretch overflow-hidden rounded-md border border-border">
      <Tooltip label="Merge the base branch into this one · U">
        <button
          type="button"
          disabled={busy}
          aria-busy={loading}
          onClick={() => run("updateMerge")}
          className="flex items-center gap-1.5 px-2 text-[12px] font-medium whitespace-nowrap text-fg-muted hover:bg-bg-hover hover:text-fg disabled:opacity-50 aria-busy:opacity-100"
        >
          <ActionIcon icon={RefreshCcw} loading={loading} size={12} />
          Update branch
        </button>
      </Tooltip>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="Ways to update (⇧U)"
            disabled={busy}
            className="flex w-5 items-center justify-center border-l border-border text-fg-subtle hover:bg-bg-hover hover:text-fg disabled:opacity-50"
          >
            <ChevronDown size={12} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-lg border border-border bg-bg-raised p-1 shadow-xl shadow-black/30">
            <MenuItem
              title="Update with merge commit"
              detail="Merges the base branch into this one."
              onClick={() => {
                setOpen(false);
                run("updateMerge");
              }}
            />
            <MenuItem
              title="Update with rebase"
              detail="Replays this branch's commits on the base. Rewrites history: anyone with the branch checked out must reset it."
              onClick={() => {
                setOpen(false);
                run("updateRebase");
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </span>
  );
}

function MenuItem({ title, detail, icon, danger, disabled, onClick }: { title: string; detail?: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-hover disabled:opacity-50">
      {icon && <span className={cn("mt-0.5 shrink-0", danger ? "text-del" : "text-fg-subtle")}>{icon}</span>}
      <span>
        <span className={cn("block text-[12.5px] font-medium", danger ? "text-del" : "text-fg-muted")}>{title}</span>
        {detail && <span className="block text-[11.5px] text-fg-faint">{detail}</span>}
      </span>
    </button>
  );
}

/**
 * What's needed less often: copying its link (also with L), and, where the signed-in user may,
 * putting it back to a draft and closing it, which asks to be clicked twice.
 */
export function MoreMenu({ pull }: { pull: PullDetail }) {
  const { run: onRun, busy, running } = usePullActions();
  const [open, setOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!open) setConfirmClose(false);
  }, [open]);
  const run = (a: PullAction) => {
    setOpen(false);
    onRun(a);
  };
  const copyLink = () => {
    setOpen(false);
    void navigator.clipboard.writeText(pull.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  const editable = pull.state === "open" && pull.canEdit;
  const loading = running === "convertToDraft" || running === "close";
  useShortcut("m", () => setOpen((o) => !o));
  useShortcut("l", copyLink);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label={copied ? "Link copied" : "More · M"}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="More"
            aria-busy={loading}
            className="inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg aria-busy:opacity-100 data-[state=open]:bg-bg-active"
          >
            {copied ? <Check size={15} /> : <ActionIcon icon={Ellipsis} loading={loading} size={15} />}
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-lg border border-border bg-bg-raised p-1 shadow-xl shadow-black/30">
          <MenuItem title="Copy link" detail="To the pull request on GitHub · L" icon={<Link size={14} />} onClick={copyLink} />
          {editable && !pull.draft && (
            <MenuItem title="Convert to draft" detail="Not ready for review yet." icon={<GitPullRequestDraft size={14} />} disabled={busy} onClick={() => run("convertToDraft")} />
          )}
          {editable && (
            <MenuItem
              title={confirmClose ? "Click again to close it" : "Close pull request"}
              detail={confirmClose ? `Closes #${pull.number} without merging. It can be reopened.` : "Without merging."}
              icon={<GitPullRequestClosed size={14} />}
              danger
              disabled={busy}
              onClick={() => (confirmClose ? run("close") : setConfirmClose(true))}
            />
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
