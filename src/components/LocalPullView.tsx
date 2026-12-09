import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { QueryClientProvider } from "@tanstack/react-query";
import { ArrowLeft, FileDiff, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, LoaderCircle, Pencil, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { queryClient, useChangedFiles, useCommits, useCreateGithubPull, useEditLocalPull, useLocalPulls, useSetLocalPullClosed, useWorktreeOverview, type WorktreeEntry } from "../lib/queries";
import { agentLabel, ago, cn } from "../lib/utils";
import { DiscussionIcon, GitHubMark, TabButton, type Tab } from "../pulls/components/PullView";
import { CopyButton, IconButton, Skeleton, Tooltip } from "../pulls/components/ui";
import { useShortcut } from "../pulls/lib/shortcuts";
import { plural } from "../pulls/lib/utils";
import type { DiffOptions, LocalPull } from "../types";
import { AgentIcon } from "./AgentIcon";
import { Markdown } from "./Markdown";
import { PullAgentActions, PullDiffControls, PullReview } from "./PullReview";
import { menuItem, SplitButton } from "./SessionList";
import { useStore as usePullsStore } from "../pulls/store";

/**
 * A local pull request, laid out as a GitHub one: its title and actions, its branch with the
 * agents, and Overview (its description), which it opens on as a GitHub one does, and Files
 * changed (the worktree's review). `leading` goes first in the header: with the sidebar hidden, the button to show it.
 */
export function LocalPullView({ id, leading }: { id: number; leading?: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <View id={id} leading={leading} />
    </QueryClientProvider>
  );
}

function View({ id, leading }: { id: number; leading?: ReactNode }) {
  const overview = useWorktreeOverview();
  const locals = useLocalPulls();
  const entry = overview.entries.find((e) => e.local?.id === id);
  const pull = entry?.local ?? locals.data?.find((l) => l.id === id);
  const [tab, setTab] = useState<Tab>("conversation");
  const [editing, setEditing] = useState(false);
  useShortcut("f", () => setTab((t) => (t === "files" ? "conversation" : "files")), !!pull);
  const setClosed = useSetLocalPullClosed();

  const edit = () => {
    setTab("conversation");
    setEditing(true);
  };

  return (
    <main className="flex h-full min-w-0 flex-col bg-bg">
      <header data-tauri-drag-region className={cn("flex h-13 shrink-0 items-center gap-2 border-b border-border-subtle px-5", leading && "pl-[86px]")}>
        {leading}
        {pull ? (
          <Tooltip label={pull.title}>
            <h1 className="selectable min-w-0 truncate text-[20px] font-semibold tracking-[-0.01em] text-fg">{pull.title}</h1>
          </Tooltip>
        ) : (
          <Skeleton className="h-4 w-72" />
        )}
        {pull && (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <IconButton label="Edit the title and description" onClick={edit}>
              <Pencil size={14} />
            </IconButton>
            <IconButton
              label={pull.closed ? "Reopen the pull request" : "Close the pull request"}
              onClick={() => setClosed.mutate({ id: pull.id, closed: !pull.closed })}
            >
              {pull.closed ? <Undo2 size={14} /> : <X size={14} />}
            </IconButton>
            <CopyButton text={pull.branch} label={`Copy branch ${pull.branch}`} icon={GitBranch} shortcut="b" />
          </span>
        )}
      </header>
      {pull && (
        <div className="@container flex h-11 shrink-0 items-center gap-2.5 border-b border-border-subtle px-5">
          <LocalBadge state={entry?.state ?? (pull.closed ? "closed" : "open")} />
          <span className="truncate text-[12.5px] text-fg-subtle">{entry?.repo.name}</span>
          <BranchRef branch={pull.branch} base={entry?.base?.replace(/^origin\//, "") ?? null} />
          {entry && (
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {!pull.closed && !entry.github && <CreateOnGitHub pull={pull} entry={entry} />}
              <PullAgentActions worktree={entry.worktree} />
            </span>
          )}
        </div>
      )}
      {pull && (
        <nav className="@container flex shrink-0 items-center gap-1 border-b border-border-subtle px-5">
          <TabButton active={tab === "conversation"} onClick={() => setTab("conversation")} icon={<DiscussionIcon />} label="Overview" />
          <TabButton active={tab === "files"} onClick={() => setTab("files")} icon={<FileDiff size={14} />} label="Files changed" />
          {tab === "files" && entry && (
            <span className="ml-auto flex shrink-0 items-center gap-2">
              <PullDiffControls repo={entry.repo} worktree={entry.worktree} />
            </span>
          )}
        </nav>
      )}
      <div className={cn("min-h-0 flex-1", tab === "files" && entry ? "flex flex-col" : "overflow-y-auto")}>
        {!pull ? (
          overview.loading || locals.isPending ? null : <Gone />
        ) : tab === "files" && entry ? (
          <div className="min-h-0 flex-1">
            <PullReview repo={entry.repo} worktree={entry.worktree} />
          </div>
        ) : tab === "files" ? (
          <NoWorktree pull={pull} />
        ) : (
          <Conversation pull={pull} entry={entry} editing={editing} onEditing={setEditing} />
        )}
      </div>
    </main>
  );
}

/**
 * Pushes the branch and opens the pull request on GitHub, with its title and description; the
 * menu opens it as a draft. GitHub's is shown from then on, as it's listed with the GitHub ones.
 */
function CreateOnGitHub({ pull, entry }: { pull: LocalPull; entry: WorktreeEntry }) {
  const create = useCreateGithubPull();
  const add = usePullsStore((s) => s.add);
  const select = usePullsStore((s) => s.select);
  const run = (draft: boolean) =>
    create.mutate(
      { id: pull.id, worktree: entry.worktree, base: entry.base?.replace(/^origin\//, "") ?? null, draft },
      {
        onSuccess: (url) => {
          const [, slug, number] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url) ?? [];
          if (!slug) return;
          add(`${slug}#${number}`);
          select(`${slug}#${number}`);
        },
      },
    );
  const tooltip = (
    <>
      Push {pull.branch} and open this pull request on GitHub
      {entry.worktree.dirty && <span className="block text-fg-faint">Uncommitted changes aren't included</span>}
    </>
  );
  return (
    <SplitButton
      tooltip={create.isPending ? "Pushing and creating the pull request…" : tooltip}
      disabled={create.isPending}
      onClick={() => run(false)}
      menuLabel="More ways to create it"
      menu={
        <DropdownMenuPrimitive.Item onSelect={() => run(true)} className={menuItem}>
          <GitPullRequestDraft className="size-3.5" />
          <span className="text-fg">Create as draft</span>
        </DropdownMenuPrimitive.Item>
      }
    >
      {create.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <GitHubMark size={13} />}
      {create.isPending ? "Creating…" : "Create on GitHub"}
    </SplitButton>
  );
}

function LocalBadge({ state }: { state: WorktreeEntry["state"] }) {
  const [icon, label, className] =
    state === "merged"
      ? [<GitMerge size={14} />, "Merged", "bg-merged text-white"]
      : state === "closed"
        ? [<GitPullRequestClosed size={14} />, "Closed", "bg-del text-white"]
        : [<GitPullRequest size={14} />, "Local", "bg-accent text-white"];
  return (
    <Tooltip label="On this computer only: it isn't on GitHub">
      <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium", className)}>
        {icon}
        {label}
      </span>
    </Tooltip>
  );
}

/** The branch and the one it goes into, as a GitHub pull request shows them. */
function BranchRef({ branch, base }: { branch: string; base: string | null }) {
  return (
    <span className="flex min-w-0 items-center gap-1 font-mono text-[11.5px] text-fg-subtle">
      <GitBranch size={12} className="shrink-0" />
      <span className="min-w-0 max-w-72 truncate rounded bg-accent-soft px-1.5 py-0.5 text-accent">{branch}</span>
      {base && (
        <>
          <ArrowLeft size={11} className="shrink-0 rotate-180 text-fg-faint" />
          <span className="shrink-0 rounded bg-bg-active px-1.5 py-0.5">{base}</span>
        </>
      )}
    </span>
  );
}

/**
 * Laid out as a GitHub pull request's Overview: who opened it on a line, then its description in
 * the left column, which can be edited here as well as with `piccolo pr edit`.
 */
function Conversation({
  pull,
  entry,
  editing,
  onEditing,
}: {
  pull: LocalPull;
  entry: WorktreeEntry | undefined;
  editing: boolean;
  onEditing: (editing: boolean) => void;
}) {
  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-6 pt-5 pb-16">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-fg-subtle">
        <span className="flex items-center gap-1.5">
          {pull.authorName && <AgentIcon name={pull.authorName} className="size-[18px]" />}
          <span className="font-medium text-fg-muted">{pull.authorName ? agentLabel(pull.authorName) : "You"}</span>
          <span>opened {ago(pull.createdAt)}</span>
        </span>
        {entry && <Size entry={entry} />}
        {pull.updatedAt > pull.createdAt + 60_000 && <span className="text-fg-faint">edited {ago(pull.updatedAt)}</span>}
        {entry?.github && (
          <span className="flex items-center gap-1.5 text-fg-faint">
            <GitHubMark size={13} />#{entry.github.number} on GitHub
          </span>
        )}
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          {editing ? <EditForm pull={pull} onDone={() => onEditing(false)} /> : <Description pull={pull} onEdit={() => onEditing(true)} />}
        </div>
      </div>
    </div>
  );
}

const ALL_CHANGES: DiffOptions = { ignoreWhitespace: false, hideImports: false };

/**
 * How big it is, as GitHub's line says: the branch's commits, and the files and lines its review
 * shows (uncommitted changes included), then when it was last committed to.
 */
function Size({ entry }: { entry: WorktreeEntry }) {
  const commits = useCommits(entry.worktree, entry.base).data;
  const files = useChangedFiles(entry.worktree, entry.base, "all", ALL_CHANGES).data;
  if (!commits || !files) return null;
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <>
      <span className="tabular">
        {plural(commits.length, "commit")} · {plural(files.length, "file")} · <span className="text-add">+{additions}</span>{" "}
        <span className="text-del">−{deletions}</span>
      </span>
      {commits[0] && <span className="text-fg-faint">last commit {ago(commits[0].time)}</span>}
    </>
  );
}

/** As GitHub's: a long one is cut short until asked for. */
function Description({ pull, onEdit }: { pull: LocalPull; onEdit: () => void }) {
  const long = pull.body.length > 900 || pull.body.split("\n").length > 18;
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="group relative rounded-lg border border-border-subtle bg-bg-raised p-4">
      <span className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
        <IconButton label="Edit the description" onClick={onEdit}>
          <Pencil size={14} />
        </IconButton>
      </span>
      {pull.body ? (
        <>
          <div className={cn(long && !expanded && "max-h-72 overflow-hidden")}>
            <Markdown text={pull.body} className="text-fg-muted" />
          </div>
          {long && (
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              className={cn(
                "text-[12px] text-accent hover:underline",
                !expanded && "absolute inset-x-4 bottom-3 bg-gradient-to-t from-bg-raised from-40% to-transparent pt-10 text-left",
              )}
            >
              {expanded ? "Show less" : "Show the whole description"}
            </button>
          )}
        </>
      ) : (
        <p className="text-[12.5px] text-fg-faint italic">No description.</p>
      )}
    </section>
  );
}

/** The title and description in fields; ⌘↩ saves, Escape cancels. */
function EditForm({ pull, onDone }: { pull: LocalPull; onDone: () => void }) {
  const [title, setTitle] = useState(pull.title);
  const [body, setBody] = useState(pull.body);
  const edit = useEditLocalPull();
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => titleRef.current?.select(), []);
  const save = () => {
    if (!title.trim()) return;
    edit.mutate({ id: pull.id, title: title === pull.title ? null : title, body: body === pull.body ? null : body }, { onSuccess: onDone });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && e.metaKey) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onDone();
    }
  };
  const field = "w-full rounded-md border border-border bg-bg px-3 text-fg outline-none placeholder:text-fg-faint focus:border-accent";
  return (
    <section className="space-y-2.5 rounded-lg border border-border-subtle bg-bg-raised p-4" onKeyDown={onKeyDown}>
      <input
        ref={titleRef}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && !e.metaKey && (e.preventDefault(), save())}
        placeholder="Title"
        aria-label="Title"
        className={cn(field, "h-8 text-[13.5px] font-semibold")}
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="What changed and why, in Markdown"
        aria-label="Description"
        rows={Math.min(24, Math.max(6, body.split("\n").length + 1))}
        className={cn(field, "resize-y py-2 font-mono text-[12.5px] leading-5")}
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-[11.5px] text-fg-faint">⌘↩ saves · Esc cancels</span>
        <button type="button" onClick={onDone} className="h-7 rounded-md px-3 text-[12px] font-medium text-fg-muted hover:bg-bg-hover hover:text-fg">
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!title.trim() || edit.isPending}
          className="h-7 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-50"
        >
          Save
        </button>
      </div>
    </section>
  );
}

function NoWorktree({ pull }: { pull: LocalPull }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-[13px] text-fg-subtle">
      <p className="font-medium text-fg-muted">No worktree has {pull.branch} checked out</p>
      <p>Its changes show here once one has it again.</p>
    </div>
  );
}

function Gone() {
  return <div className="flex h-full items-center justify-center text-[13px] text-fg-faint">This pull request isn't there any more.</div>;
}
