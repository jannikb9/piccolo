import { hydratePartialDiff, type FileDiffLoadedFiles, type FileDiffMetadata, type FileDiffOptions } from "@pierre/diffs";
import { FileDiff as HighlightedDiff, useWorkerPool } from "@pierre/diffs/react";
import * as Popover from "@radix-ui/react-popover";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  FileCode,
  FileDiff as FileDiffIcon,
  FileMinus,
  FilePlus,
  FileSymlink,
  Folder,
  FolderOpen,
  GitCommitHorizontal,
  Rows2,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { openLink } from "../lib/api";
import { unsafeCSS, viewStyle } from "../lib/codeViewStyle";
import { deferReason, fileTree, previousVersion, toFileDiff, treeOrder, type TreeNode } from "../lib/diff";
import { fetchFileContents } from "../lib/github";
import { queryClient, usePullCommits, usePullFiles } from "../lib/queries";
import { useShortcut } from "../lib/shortcuts";
import { useStore, type DiffLayout } from "../store";
import { ago, cn, plural } from "../lib/utils";
import type { DiffFile, FileStatus, PullCommit, PullDetail } from "../types";
import { Avatar, CopyButton, IconButton, PathLabel, Skeleton, Tooltip } from "./ui";

/** The toolbar's height: file headers stick below it. */
const TOOLBAR = 48;

/**
 * What the pull request changes, as GitHub's "Files changed" shows it, all commits together or one
 * of them (`commit`). Only to read: no comments.
 */
export function Files({ pull, commit, onCommit }: { pull: PullDetail; commit: string | null; onCommit: (oid: string | null) => void }) {
  const commits = usePullCommits(pull);
  const files = usePullFiles(pull, commit);
  const selected = commit ? (commits.data?.find((c) => c.oid === commit) ?? null) : null;

  // A commit a force push took away: back to all of them.
  useEffect(() => {
    if (commit && commits.data && !commits.data.some((c) => c.oid === commit)) onCommit(null);
  }, [commit, commits.data, onCommit]);

  const tree = useMemo(() => fileTree(files.data ?? []), [files.data]);
  const ordered = useMemo(() => treeOrder(tree), [tree]);
  // What was opened or closed by hand, by path; the rest is shown unless it's held back.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  useEffect(() => setCollapsed({}), [commit]);
  const allCollapsed = ordered.length > 0 && ordered.every((f) => collapsed[f.path] === true);
  const collapse = useCallback((path: string, value: boolean) => setCollapsed((c) => ({ ...c, [path]: value })), []);
  const setAll = (value: boolean) => setCollapsed(Object.fromEntries(ordered.map((f) => [f.path, value])));

  const additions = ordered.reduce((n, f) => n + f.additions, 0);
  const deletions = ordered.reduce((n, f) => n + f.deletions, 0);
  const index = selected && commits.data ? commits.data.indexOf(selected) : -1;
  const sha = commit ?? pull.headCommit?.oid ?? pull.headRef;

  // Split needs room for two columns of code, as in the worktree review: narrower, it's unified.
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!column) return;
    const check = () => setNarrow(column.clientWidth < SPLIT_MIN_WIDTH);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(column);
    return () => observer.disconnect();
  }, [column]);
  const chosen = useStore((s) => s.layout);
  const setLayout = useStore((s) => s.setLayout);
  const layout: DiffLayout = narrow ? "unified" : chosen;
  useShortcut("s", () => setLayout(chosen === "split" ? "unified" : "split"), !narrow);

  const jump = (path: string) => {
    setCollapsed((c) => (c[path] ? { ...c, [path]: false } : c));
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`);
      const scroller = target?.closest<HTMLElement>("[data-scroller]");
      if (!target || !scroller) return;
      const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - TOOLBAR - 8;
      scroller.scrollTo({ top });
    });
  };

  return (
    <div>
      <div style={{ height: TOOLBAR }} className="sticky top-0 z-20 -mx-1 flex items-center gap-2 bg-bg px-1">
        <CommitPicker commits={commits.data ?? []} loading={commits.isPending} selected={selected} onSelect={onCommit} />
        {selected && commits.data && (
          <span className="flex items-center">
            <IconButton label="Previous commit" disabled={index <= 0} onClick={() => onCommit(commits.data[index - 1].oid)}>
              <ChevronLeft size={15} />
            </IconButton>
            <IconButton label="Next commit" disabled={index >= commits.data.length - 1} onClick={() => onCommit(commits.data[index + 1].oid)}>
              <ChevronRight size={15} />
            </IconButton>
          </span>
        )}
        {files.data && (
          <span className="tabular truncate text-[12.5px] text-fg-subtle">
            {plural(ordered.length, "file")} · <span className="text-add">+{additions.toLocaleString()}</span>{" "}
            <span className="text-del">−{deletions.toLocaleString()}</span>
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          <LayoutSwitch layout={layout} narrow={narrow} onLayout={setLayout} />
          {ordered.length > 0 && (
            <IconButton label={allCollapsed ? "Expand all" : "Collapse all"} onClick={() => setAll(!allCollapsed)}>
              {allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
            </IconButton>
          )}
        </span>
      </div>
      {selected && <CommitHeader commit={selected} />}
      {files.isPending ? (
        <div className="space-y-3 pt-1">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      ) : files.isError ? (
        <p className="selectable pt-2 text-del">{String(files.error.message ?? files.error)}</p>
      ) : ordered.length === 0 ? (
        <p className="pt-2 text-[12.5px] text-fg-faint">No files changed.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[232px_minmax(0,1fr)]">
          <nav
            style={{ top: TOOLBAR, maxHeight: `calc(100vh - 52px - ${TOOLBAR}px - 16px)` }}
            className="sticky hidden self-start overflow-y-auto pb-2 xl:block"
          >
            <FileTreeNodes nodes={tree} depth={0} onJump={jump} />
          </nav>
          <div ref={setColumn} className="min-w-0 space-y-3">
            {!commit && pull.changedFiles > ordered.length && (
              <p className="text-[12px] text-fg-faint">GitHub shows the first {plural(ordered.length, "file")} of {pull.changedFiles.toLocaleString()}.</p>
            )}
            {ordered.map((file) => (
              <FileDiff
                key={file.path}
                file={file}
                repo={pull.repo}
                sha={sha}
                collapsed={collapsed[file.path]}
                onCollapse={collapse}
                layout={layout}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Narrower than this, a diff has no room for two columns of code: the worktree review's limit. */
const SPLIT_MIN_WIDTH = 768;

const LAYOUTS = [
  { value: "unified", label: "Unified", icon: Rows2 },
  { value: "split", label: "Split", icon: Columns2 },
] as const;

/**
 * Unified or split, as in the worktree review. Too narrow for split, it shows unified, disabled, and its
 * tooltip says why.
 */
function LayoutSwitch({ layout, narrow, onLayout }: { layout: DiffLayout; narrow: boolean; onLayout: (layout: DiffLayout) => void }) {
  return (
    <Tooltip label={narrow ? "Split diffs need a wider window" : `${layout === "split" ? "Unified" : "Split"} diff · S`}>
      <div
        role="radiogroup"
        aria-label="Layout"
        aria-disabled={narrow || undefined}
        className="grid grid-cols-2 gap-0.5 rounded-md bg-bg p-0.5 ring-1 ring-border aria-disabled:opacity-50"
      >
        {LAYOUTS.map(({ value, label, icon: Icon }) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={layout === value}
            aria-disabled={narrow || undefined}
            onClick={() => !narrow && onLayout(value)}
            className="flex h-6 items-center justify-center gap-1.5 rounded px-2 text-[12px] font-medium text-fg-subtle not-aria-disabled:hover:text-fg aria-checked:bg-bg-active aria-checked:text-fg aria-checked:shadow-sm aria-checked:shadow-black/20"
          >
            <Icon size={13} />
            {label}
          </button>
        ))}
      </div>
    </Tooltip>
  );
}

const shortSha = (oid: string) => oid.slice(0, 7);

function CommitPicker({
  commits,
  loading,
  selected,
  onSelect,
}: {
  commits: PullCommit[];
  loading: boolean;
  selected: PullCommit | null;
  onSelect: (oid: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const pick = (oid: string | null) => {
    setOpen(false);
    onSelect(oid);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-7 max-w-[360px] min-w-0 shrink-0 items-center gap-1.5 rounded-md border border-border bg-bg-raised px-2.5 text-[12.5px] font-medium text-fg-muted hover:border-border-strong hover:text-fg data-[state=open]:border-border-strong"
        >
          <GitCommitHorizontal size={14} className="shrink-0 text-fg-subtle" />
          {selected ? (
            <>
              <span className="shrink-0 font-mono text-[11.5px] text-fg-subtle">{shortSha(selected.oid)}</span>
              <span className="truncate">{selected.headline}</span>
            </>
          ) : (
            <span>All commits</span>
          )}
          <ChevronDown size={13} className="shrink-0 text-fg-subtle" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          className="z-50 max-h-[min(460px,var(--radix-popover-content-available-height))] w-[460px] overflow-y-auto rounded-lg border border-border bg-bg-raised p-1 shadow-xl shadow-black/30"
        >
          <PickerItem selected={!selected} onClick={() => pick(null)}>
            <span className="block text-[12.5px] font-medium text-fg-muted">All commits</span>
            <span className="block text-[11.5px] text-fg-faint">{loading ? "Show all changes" : `Show all changes · ${plural(commits.length, "commit")}`}</span>
          </PickerItem>
          <div className="my-1 h-px bg-border-subtle" />
          {loading ? (
            <p className="px-2 py-1.5 text-[12px] text-fg-faint">Loading commits…</p>
          ) : (
            commits.map((c) => (
              <PickerItem key={c.oid} selected={selected?.oid === c.oid} onClick={() => pick(c.oid)}>
                <span className="block truncate text-[12.5px] text-fg-muted">{c.headline}</span>
                <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
                  <Avatar actor={c.author} size={14} />
                  <span className="truncate">{c.author?.login ?? "Unknown"}</span>
                  <span>·</span>
                  <span className="shrink-0">{ago(c.date)}</span>
                  <span className="ml-auto shrink-0 font-mono">{shortSha(c.oid)}</span>
                </span>
              </PickerItem>
            ))
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function PickerItem({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-hover">
      <Check size={14} className={cn("mt-0.5 shrink-0 text-accent", !selected && "invisible")} />
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

function CommitHeader({ commit }: { commit: PullCommit }) {
  return (
    <div className="mb-3 rounded-md border border-border-subtle bg-bg-raised px-4 py-3">
      <p className="selectable text-[14px] font-semibold text-fg">{commit.headline}</p>
      {commit.body && <p className="selectable mt-1.5 font-mono text-[12px] leading-[18px] whitespace-pre-wrap text-fg-subtle">{commit.body}</p>}
      <div className="mt-2 flex items-center gap-1.5 text-[12px] text-fg-subtle">
        <Avatar actor={commit.author} size={16} />
        <span className="font-medium text-fg-muted">{commit.author?.login ?? "Unknown"}</span>
        <span>committed {ago(commit.date)}</span>
        <span className="tabular ml-2">
          <span className="text-add">+{commit.additions.toLocaleString()}</span> <span className="text-del">−{commit.deletions.toLocaleString()}</span>
        </span>
        <span className="ml-auto flex items-center gap-0.5 font-mono text-[11.5px]">
          {shortSha(commit.oid)}
          <CopyButton text={commit.oid} label="Copy the full SHA" size={12} className="size-6" />
        </span>
      </div>
    </div>
  );
}

const STATUS: Partial<Record<FileStatus, { label: string; icon: typeof FileDiffIcon; className: string }>> = {
  added: { label: "Added", icon: FilePlus, className: "text-add" },
  removed: { label: "Deleted", icon: FileMinus, className: "text-del" },
  renamed: { label: "Renamed", icon: FileSymlink, className: "text-ren" },
  copied: { label: "Copied", icon: FileSymlink, className: "text-ren" },
};

function StatusIcon({ status, size = 14 }: { status: FileStatus; size?: number }) {
  const s = STATUS[status] ?? { label: "Changed", icon: FileDiffIcon, className: "text-mod" };
  return (
    <Tooltip label={s.label}>
      <s.icon size={size} className={cn("shrink-0", s.className)} />
    </Tooltip>
  );
}

function FileTreeNodes({ nodes, depth, onJump }: { nodes: TreeNode[]; depth: number; onJump: (path: string) => void }) {
  return nodes.map((node) => (node.file ? <TreeFile key={node.path} node={node} depth={depth} onJump={onJump} /> : <TreeFolder key={node.path} node={node} depth={depth} onJump={onJump} />));
}

function TreeFolder({ node, depth, onJump }: { node: TreeNode; depth: number; onJump: (path: string) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={{ paddingLeft: 6 + depth * 12 }}
        className="flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-fg-subtle hover:bg-bg-hover hover:text-fg"
      >
        {open ? <FolderOpen size={14} className="shrink-0 text-fg-faint" /> : <Folder size={14} className="shrink-0 text-fg-faint" />}
        <span className="truncate">{node.name}</span>
      </button>
      {open && <FileTreeNodes nodes={node.children} depth={depth + 1} onJump={onJump} />}
    </div>
  );
}

function TreeFile({ node, depth, onJump }: { node: TreeNode; depth: number; onJump: (path: string) => void }) {
  const file = node.file!;
  return (
    <Tooltip label={<PathLabel path={file.path} />} side="right">
      <button
        type="button"
        onClick={() => onJump(file.path)}
        style={{ paddingLeft: 6 + depth * 12 }}
        className="flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-fg-muted hover:bg-bg-hover hover:text-fg"
      >
        <StatusIcon status={file.status} />
        <span className="truncate">{node.name}</span>
      </button>
    </Tooltip>
  );
}

/** GitHub's five squares: how much of the change adds and how much deletes. */
function DiffBar({ additions, deletions }: { additions: number; deletions: number }) {
  const total = additions + deletions;
  const green = total ? Math.round((additions / total) * 5) : 0;
  const red = total ? Math.min(5 - green, Math.round((deletions / total) * 5)) : 0;
  return (
    <span className="flex gap-px">
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className={cn("size-2 rounded-[2px]", i < green ? "bg-add" : i < green + red ? "bg-del" : "bg-bg-active")} />
      ))}
    </span>
  );
}

/**
 * A file's diff. `collapsed` is what the viewer chose: closed, open, or neither yet, which shows it
 * unless it's held back (deleted, a lock file, large).
 */
const FileDiff = memo(function FileDiff({
  file,
  repo,
  sha,
  collapsed,
  onCollapse,
  layout,
}: {
  file: DiffFile;
  repo: string;
  sha: string;
  collapsed: boolean | undefined;
  onCollapse: (path: string, collapsed: boolean) => void;
  layout: DiffLayout;
}) {
  const deferred = collapsed === undefined ? deferReason(file) : null;
  const closed = collapsed === true;
  const renamed = !!file.previousPath && file.previousPath !== file.path;
  const viewUrl = `https://github.com/${repo}/blob/${sha}/${file.path.split("/").map(encodeURIComponent).join("/")}`;
  return (
    <section data-file={file.path} className="rounded-md border border-border">
      <header
        style={{ top: TOOLBAR }}
        className={cn("sticky z-10 flex h-10 items-center gap-2 rounded-t-md bg-bg-raised pr-2 pl-1.5", closed ? "rounded-b-md" : "border-b border-border")}
      >
        <IconButton label={closed ? "Show the diff" : "Hide the diff"} onClick={() => onCollapse(file.path, !closed)} className="size-6">
          <ChevronDown size={14} className={cn("transition-transform", closed && "-rotate-90")} />
        </IconButton>
        <StatusIcon status={file.status} />
        <Tooltip
          label={
            renamed ? (
              <>
                <PathLabel path={file.previousPath!} /> → <PathLabel path={file.path} />
              </>
            ) : (
              <PathLabel path={file.path} />
            )
          }
        >
          <span className="selectable min-w-0 truncate font-mono text-[12px] text-fg-muted">
            {renamed && (
              <>
                <span className="text-fg-faint">{file.previousPath}</span> <span className="text-fg-faint">→</span>{" "}
              </>
            )}
            {file.path}
          </span>
        </Tooltip>
        <CopyButton text={file.path} label="Copy the path" size={12} className="size-6 shrink-0" />
        <span className="tabular ml-auto flex shrink-0 items-center gap-2 text-[12px]">
          <span>
            <span className="text-add">+{file.additions.toLocaleString()}</span> <span className="text-del">−{file.deletions.toLocaleString()}</span>
          </span>
          <DiffBar additions={file.additions} deletions={file.deletions} />
        </span>
        {file.status !== "removed" && (
          <IconButton label="View the file on GitHub" onClick={() => openLink(viewUrl)} className="size-6 shrink-0">
            <FileCode size={13} />
          </IconButton>
        )}
      </header>
      {!closed &&
        (deferred ? (
          <Notice>
            {deferred}{" "}
            <button type="button" onClick={() => onCollapse(file.path, false)} className="text-accent hover:underline">
              Load diff
            </button>
          </Notice>
        ) : file.patch ? (
          <Patch file={file} layout={layout} repo={repo} sha={sha} />
        ) : (
          <Notice>
            {file.status === "renamed" || file.status === "copied"
              ? `File ${file.status} without changes.`
              : "Binary file, or a diff too large for GitHub to send."}
          </Notice>
        ))}
    </section>
  );
});

function Notice({ children }: { children: ReactNode }) {
  return <p className="rounded-b-md px-4 py-5 text-center text-[12.5px] text-fg-subtle">{children}</p>;
}

/**
 * The worktree review's diff, read-only: unified, with the changed words marked and the code highlighted in
 * the app's workers. This draws the file's header itself.
 */
const DIFF_OPTIONS: Record<DiffLayout, FileDiffOptions<undefined, undefined>> = {
  unified: diffOptions("unified"),
  split: diffOptions("split"),
};

function diffOptions(diffStyle: DiffLayout): FileDiffOptions<undefined, undefined> {
  return {
    themeType: "system",
    diffStyle,
    diffIndicators: "classic",
    // "N unmodified lines", with arrows that show 20 more at a time (see `Patch`).
    hunkSeparators: "line-info",
    expansionLineCount: 20,
    lineDiffType: "word-alt",
    // Side by side, a column is too narrow to scroll through long lines: they wrap, as in the worktree review.
    overflow: diffStyle === "split" ? "wrap" : "scroll",
    disableFileHeader: true,
    unsafeCSS,
  };
}

/**
 * Expanding hands the library whole files, which it highlights in a worker. It waits 300 ms for
 * that, then draws the diff as plain text until the worker is done. Highlighting first, as the worktree review
 * does, keeps the diff as it is until the expanded lines can be drawn highlighted.
 */
async function highlightBeforeExpanding(pool: ReturnType<typeof useWorkerPool>, fileDiff: FileDiffMetadata, files: FileDiffLoadedFiles) {
  if (!pool?.isWorkingPool()) return;
  try {
    await pool.primeDiffHighlightCache(hydratePartialDiff("clone", fileDiff, files));
  } catch {
    // Only a head start: the library highlights by itself when this fails.
  }
}

/**
 * A file's highlighted diff. The unchanged lines between its hunks expand from the file at `sha`
 * (the head, or the commit shown), fetched on the first click; the old version is that file with
 * the patch run backwards.
 */
function Patch({ file, layout, repo, sha }: { file: DiffFile; layout: DiffLayout; repo: string; sha: string }) {
  const diff = useMemo(() => toFileDiff(file), [file]);
  const pool = useWorkerPool();
  const options = useMemo(
    (): FileDiffOptions<undefined, undefined> => ({
      ...DIFF_OPTIONS[layout],
      loadDiffFiles: async (fileDiff) => {
        const contents = await queryClient.fetchQuery({
          queryKey: ["contents", repo, sha, file.path],
          queryFn: () => fetchFileContents(repo, file.path, sha),
          staleTime: Infinity,
        });
        const key = `${repo}@${sha}`;
        const oldPath = file.previousPath ?? file.path;
        const files = {
          oldFile: { name: oldPath, contents: previousVersion(contents, file.patch ?? ""), cacheKey: `${key}:old:${oldPath}` },
          newFile: { name: file.path, contents, cacheKey: `${key}:new:${file.path}` },
        };
        await highlightBeforeExpanding(pool, fileDiff, files);
        return files;
      },
    }),
    [layout, repo, sha, file, pool],
  );
  if (!diff) return null;
  return <HighlightedDiff fileDiff={diff} options={options} style={viewStyle} />;
}
