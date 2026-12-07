import * as Popover from "@radix-ui/react-popover";
import { LoaderCircle, Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { addPull, useFindPulls, usePullLists } from "../lib/queries";
import { useShortcut } from "../lib/shortcuts";
import { cn, repoName, timeAgo } from "../lib/utils";
import { pullKey, useStore } from "../store";
import type { PullSummary } from "../types";
import { PullStateIcon } from "./Sidebar";
import { Avatar, Tooltip } from "./ui";

/** The "+" in the sidebar's header: finds a pull request by title, repository and number, or link, and lists it. */
export function AddPull() {
  const [open, setOpen] = useState(false);
  useShortcut("a", () => setOpen(true));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Add a pull request · A">
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="Add a pull request"
            className="inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg data-[state=open]:bg-bg-active"
          >
            <Plus size={15} />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="end"
          alignOffset={-8}
          sideOffset={6}
          // Focus going back to the + would bring up its tooltip.
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="z-50 w-[440px] overflow-hidden rounded-lg border border-border bg-bg-raised shadow-xl shadow-black/30"
        >
          <Finder onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

function Finder({ onDone }: { onDone: () => void }) {
  const [input, setInput] = useState("");
  const query = useDebounced(input.trim(), 300);
  const found = useFindPulls(query);
  const lists = usePullLists();
  const select = useStore((s) => s.select);
  const [active, setActive] = useState(0);
  const results = query ? (found.data ?? []) : [];
  useEffect(() => setActive(0), [found.data]);

  const listed = new Set(lists.data ? [...lists.data.mine, ...lists.data.reviewRequested, ...lists.data.involved, ...lists.data.added].map((p) => p.id) : []);
  const choose = (pull: PullSummary) => {
    if (!listed.has(pull.id)) addPull(pull);
    select(pullKey(pull));
    onDone();
  };
  const searching = !!input.trim() && (input.trim() !== query || found.isFetching);

  return (
    <div>
      <label className="flex h-10 items-center gap-2 border-b border-border-subtle px-3 text-fg-subtle">
        {searching ? <LoaderCircle size={14} className="animate-spin" /> : <Search size={14} />}
        <input
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((a) => Math.min(results.length - 1, Math.max(0, a + step)));
            } else if (e.key === "Enter" && results[active]) {
              e.preventDefault();
              choose(results[active]);
            }
          }}
          placeholder="Title, web-apps 4327, or a link"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-faint"
        />
      </label>
      <div className="max-h-[380px] overflow-y-auto p-1">
        {!query ? (
          <p className="px-2 py-2 text-[12px] leading-[18px] text-fg-faint">
            Search the titles of your and your organizations' pull requests, type a repository and a number (
            <span className="font-mono">web-apps 4327</span>, <span className="font-mono">#4327</span>), or paste a link to one.
          </p>
        ) : found.isError ? (
          <p className="selectable px-2 py-2 text-[12px] text-del">{String(found.error.message ?? found.error)}</p>
        ) : results.length === 0 ? (
          <p className="px-2 py-2 text-[12px] text-fg-faint">{found.isPending || searching ? "Searching…" : "No pull requests found"}</p>
        ) : (
          results.map((pull, i) => (
            <button
              key={pull.id}
              type="button"
              onClick={() => choose(pull)}
              onMouseMove={() => setActive(i)}
              className={cn("relative flex w-full flex-col gap-0.5 rounded-md py-1.5 pr-2 pl-7 text-left", i === active && "bg-bg-hover")}
            >
              <span className="absolute top-2 left-2">
                <PullStateIcon pull={pull} />
              </span>
              <span className="line-clamp-2 text-[12.5px] leading-[18px] text-fg">{pull.title}</span>
              <span className="flex items-center gap-1.5 text-[11.5px] text-fg-faint">
                {pull.author && <Avatar actor={pull.author} size={14} />}
                <span className="truncate">
                  {repoName(pull.repo)} #{pull.number}
                </span>
                <span>·</span>
                <span className="shrink-0">{timeAgo(pull.updatedAt)}</span>
                {listed.has(pull.id) && <span className="ml-auto shrink-0 rounded bg-bg-active px-1.5 text-[11px] text-fg-subtle">Listed</span>}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
