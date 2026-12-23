import { QueryClientProvider } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { queryClient, useAddGithubComment, useBranchState, useThreads } from "../lib/queries";
import { cn } from "../lib/utils";
import { Tooltip } from "../pulls/components/ui";
import { botName, cleanBody } from "../pulls/lib/bots";
import type { Comment as GithubComment, Thread as GithubThread } from "../pulls/types";
import type { Repo, Worktree } from "../types";
import { BuilderBot } from "./BotIcons";

/** The worktree that has the pull request's branch, where its review is (none, no button), and the pull request's id on GitHub. */
const Checkout = createContext<{ repo: Repo; worktree: Worktree; pull: string } | null>(null);

export function RequestChangesProvider({ repo, worktree, pull, children }: { repo?: Repo; worktree?: Worktree; pull: string; children: ReactNode }) {
  return <Checkout.Provider value={repo && worktree ? { repo, worktree, pull } : null}>{children}</Checkout.Provider>;
}

/** The worktree with the pull request's branch, if there's one. */
export const useCheckedOut = () => useContext(Checkout)?.worktree;

/**
 * Adds what a bot said on GitHub to the branch's review, so Request changes sends it to an agent
 * with the rest: a code thread on its lines (with any replies), or a comment or review on the
 * branch as a whole. It says where it came from, with the link, so it's added once,
 * and the agent answers it on GitHub, too.
 */
export function RequestChangesButton({ comment, thread, compact }: { comment?: GithubComment; thread?: GithubThread; compact?: boolean }) {
  const checkout = useContext(Checkout);
  const comments = thread ? thread.comments : comment ? [comment] : [];
  if (!checkout || comments.length === 0) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <Button {...checkout} comments={comments} thread={thread} compact={compact} />
    </QueryClientProvider>
  );
}

function Button({
  repo,
  worktree,
  pull,
  comments,
  thread,
  compact,
}: {
  repo: Repo;
  worktree: Worktree;
  pull: string;
  comments: GithubComment[];
  thread?: GithubThread;
  compact?: boolean;
}) {
  const { base } = useBranchState(repo, worktree);
  const add = useAddGithubComment(worktree, base);
  const url = comments[0].url;
  const added = !!useThreads(worktree, base, "all", 0).data?.some((t) => t.messages[0]?.body.includes(url));
  const run = () => {
    const at =
      thread?.line && !thread.outdated
        ? {
            file: thread.path,
            range: {
              startSide: side(thread.side),
              startLine: thread.startLine ?? thread.line,
              endSide: side(thread.side),
              endLine: thread.line,
            },
          }
        : null;
    add.mutate({ body: describe(comments, thread), at, github: { pull, thread: thread?.id ?? null, url } });
  };
  const label = added ? "In your review: Request changes sends it" : "Add it to your review, for Request changes to send to an agent, which replies on GitHub, too";
  const icon = add.isPending ? <LoaderCircle size={13} className="animate-spin" /> : added ? <Check size={13} /> : <BuilderBot width={13} height={13} />;
  return (
    <Tooltip label={add.error ? `Couldn't add it: ${add.error instanceof Error ? add.error.message : String(add.error)}` : label}>
      <button
        type="button"
        aria-label={compact ? "Request changes" : undefined}
        disabled={add.isPending || added}
        onClick={run}
        className={cn(
          "flex shrink-0 items-center gap-1.5 whitespace-nowrap text-fg-subtle hover:text-fg disabled:hover:text-fg-subtle",
          compact
            ? "size-6 justify-center rounded hover:bg-bg-hover"
            : "rounded-md border border-border-subtle bg-bg px-3 py-1.5 text-[12.5px] hover:border-border",
          added && "text-add disabled:hover:text-add",
        )}
      >
        {icon}
        {!compact && (added ? "Requested" : "Request changes")}
      </button>
    </Tooltip>
  );
}

const side = (s: GithubThread["side"]) => (s === "LEFT" ? ("deletions" as const) : ("additions" as const));

/** Who said it: a bot by its name, a person by their login. */
const who = (c: GithubComment) => (c.author ? (c.author.isBot ? botName(c.author.login) : `@${c.author.login}`) : "Someone");

/** The comment as the agent reads it: who said it where, with the link, and the text (a thread's replies after it). */
function describe(comments: GithubComment[], thread?: GithubThread) {
  const [first, ...replies] = comments;
  const where = thread ? ` on \`${thread.path}${thread.line ? `:${thread.line}` : ""}\`` : "";
  const lines = [`${who(first)} commented on GitHub${where}: ${first.url}`, "", cleanBody(first.body).trim()];
  for (const reply of replies) lines.push("", `${who(reply)} replied: ${cleanBody(reply.body).trim()}`);
  return lines.join("\n");
}
