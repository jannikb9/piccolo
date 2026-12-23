import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Copy, LoaderCircle, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCopyPrompt, useRequestReview, useSendComments, useSessionActivity, useSessions, useStopRequest } from "../lib/queries";
import { agentLabel, cn, modelLabel } from "../lib/utils";
import type { AgentSession, ReviewRequest, SessionActivity, Worktree } from "../types";
import { AgentIcon } from "./AgentIcon";
import { BuilderBot, ReviewerBot } from "./BotIcons";
import { IconButton, Tooltip, TooltipLine, useJustDone, useShortcut } from "./ui";

/** A session as the app names it: its title, else its agent. */
export const sessionName = (session: AgentSession) => session.title ?? `${agentLabel(session.agent)} session`;

/** A request still going: asked, or taken on but not finished. */
export const isUnderway = (request: ReviewRequest) => request.finishedAt === null;

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** Who started `threads`, e.g. "3 by you · 2 by Codex". */
function startedBy(threads: number[], activity: SessionActivity) {
  const counts = new Map<string | null, number>();
  for (const id of threads) {
    const by = activity.startedBy[id] ?? null;
    counts.set(by, (counts.get(by) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
    .map(([by, count]) => `${count} by ${by === null ? "you" : agentLabel(by)}`)
    .join(" · ");
}

/** A request that finished in the last hour stays in view, even when its session ended. */
const RECENT_MS = 60 * 60 * 1000;

/**
 * The agents on a worktree: sessions still around (running, at work or just done); those that
 * ended are left out. What each is doing comes from its latest request. The author is the session
 * building the branch, which comments go to. A copied prompt shows up as a session once an agent
 * takes it on.
 */
export function useAgents(worktree: Worktree) {
  const sessions = useSessions(worktree);
  const activity = useSessionActivity(worktree);
  // A session's latest request; requests come newest first.
  const requestOf = (session: AgentSession) => activity.requests.find((r) => r.sessionId === session.id);
  // What it is on the branch, reviewer or author: updating the description doesn't change that.
  const roleOf = (session: AgentSession) => activity.requests.find((r) => r.sessionId === session.id && r.kind !== "describe");
  const isCurrent = (session: AgentSession) => {
    const request = requestOf(session);
    return session.running !== false || (!!request && (isUnderway(request) || request.finishedAt! > Date.now() - RECENT_MS));
  };
  const current = sessions.filter(isCurrent);
  return { activity, requestOf, roleOf, current, author: authorOf(current, roleOf) };
}

/**
 * The session building the branch, as far as Piccolo can tell: the one last asked to address
 * comments, else one never asked to review, those in the worktree first, then the latest. Only
 * sessions Piccolo can send messages to count.
 */
function authorOf(sessions: AgentSession[], roleOf: (session: AgentSession) => ReviewRequest | undefined) {
  const rank = (session: AgentSession) => [
    roleOf(session)?.requestedAt ?? 0,
    session.inWorktree ? 1 : 0,
    session.lastSeen ?? session.startedAt ?? 0,
  ];
  const candidates = sessions.filter((s) => s.reachable && roleOf(s)?.kind !== "review");
  candidates.sort((a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    const i = ra.findIndex((v, i) => v !== rb[i]);
    return i === -1 ? 0 : rb[i] - ra[i];
  });
  return candidates[0] ?? null;
}

type AgentState = "running" | "busy" | "idle";

/**
 * A session's state: busy while it has a request from Piccolo, else running or not. What else it
 * does, such as a turn started in its own app, isn't Piccolo's business.
 */
function stateOf(session: AgentSession, request: ReviewRequest | undefined): AgentState {
  if (request && isUnderway(request)) return "busy";
  return session.running ? "running" : "idle";
}

/** An agent or session in the panel: its mark, name and what it's doing, then `action`. */
function Row({
  icon,
  state = "idle",
  title,
  detail,
  action,
}: {
  icon: string;
  state?: AgentState;
  title: string;
  detail: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex items-center gap-2 px-2 py-1.5">
      <StatusIcon agent={icon} state={state} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span title={title} className="truncate text-[12.5px] font-medium text-fg">
          {title}
        </span>
        <span className="tabular truncate text-[11.5px] text-fg-subtle">{detail}</span>
      </span>
      {action}
    </li>
  );
}

/** What a session does for a request, once asked and once it took it on, given the comments it's about. */
const DOING: Record<ReviewRequest["kind"], Record<"asked" | "started", (comments: string) => string>> = {
  review: { asked: () => "Asked to review", started: () => "Reviewing" },
  implement: { asked: (comments) => `Asked to address ${comments}`, started: (comments) => `Addressing ${comments}` },
  describe: { asked: () => "Asked to describe", started: () => "Describing" },
};

/** The agent button's word for a request under way, and what its session is doing. */
const STATUS: Record<ReviewRequest["kind"], { label: string; doing: string }> = {
  review: { label: "Reviewing", doing: "reviewing the branch" },
  implement: { label: "Addressing", doing: "addressing the comments" },
  describe: { label: "Describing", doing: "updating the description" },
};

/** A session on the branch: what it's doing, or what it wrote. */
function SessionRow({
  session,
  request,
  state,
  author,
  written,
}: {
  session: AgentSession;
  request: ReviewRequest | undefined;
  state: AgentState;
  author: boolean;
  written: number;
}) {
  const underway = !!request && isUnderway(request);
  const doing = underway
    ? DOING[request.kind][request.startedAt === null ? "asked" : "started"](plural(request.threads.length, "comment"))
    : author
      ? `Author · ${plural(written, "comment")}`
      : plural(written, "comment");
  const detail = session.model ? `${modelLabel(session.model)} · ${doing}` : doing;

  return (
    <Row
      icon={session.agent}
      state={state}
      title={sessionName(session)}
      detail={detail}
      action={underway && <StopButton request={request} />}
    />
  );
}

/**
 * Stops waiting for a request, for an agent that won't say it's done (it stopped, or forgot to run
 * `piccolo done`), which would otherwise spin forever.
 */
function StopButton({ request }: { request: ReviewRequest }) {
  const stop = useStopRequest();
  return (
    <IconButton
      label={
        request.kind === "implement"
          ? "Stop waiting: the comments can be sent again"
          : request.startedAt === null || request.kind === "describe"
            ? "Withdraw the request"
            : "Stop waiting, and count it as done"
      }
      disabled={stop.isPending}
      onClick={() => stop.mutate(request.id)}
      className="size-5 shrink-0"
    >
      <X className="size-3.5" />
    </IconButton>
  );
}

/** The agent's mark with a dot for its state: green running, a spinner while busy. */
function StatusIcon({ agent, state }: { agent: string; state: AgentState }) {
  return (
    <span className="relative grid size-6 shrink-0 place-items-center rounded-md border border-border-subtle bg-bg-raised">
      <AgentIcon name={agent} className="size-3.5" />
      {state === "busy" ? (
        <LoaderCircle className="absolute -right-1 -bottom-1 size-3 animate-spin rounded-full bg-bg text-mod" />
      ) : (
        state === "running" && <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-add ring-2 ring-bg" />
      )}
    </span>
  );
}

const menuItem =
  "flex h-8 cursor-default items-center gap-2 rounded px-2 outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-bg-hover data-[highlighted]:text-fg";
const menuLabel = "px-2 pt-1.5 pb-0.5 text-[11px] font-medium text-fg-faint";

const buttonShape = "h-7 shrink-0 rounded-lg text-[12px] font-medium text-fg";
const buttonFill = "bg-bg-active";
const buttonPart = "flex items-center gap-1.5 px-2 outline-none";
const ghostHover = "hover:bg-bg-hover data-[state=open]:bg-bg-hover";
const fillHover = "hover:bg-border data-[state=open]:bg-border";

/**
 * A toolbar button that does its likeliest thing on a click, with a chevron for the menu of the
 * others. It's only split while both halves do something different: without a likeliest thing
 * (`onClick` is `null`), the whole button opens the menu; disabled, or without a menu, it's one
 * button.
 */
export function SplitButton({
  tooltip,
  disabled,
  onClick,
  children,
  menuLabel: chevronLabel,
  menu,
  ghost = false,
}: {
  tooltip: ReactNode;
  disabled: boolean;
  onClick: (() => void) | null;
  children: ReactNode;
  /** The chevron's accessible name. */
  menuLabel: string;
  /** The menu's items; no chevron without them. */
  menu: ReactNode | null;
  /** Without its fill, for the quieter row of tabs. */
  ghost?: boolean;
}) {
  const buttonFrame = cn(buttonShape, !ghost && buttonFill);
  const hover = ghost ? ghostHover : fillHover;
  const chevron = <ChevronDown className="size-3 text-fg-subtle" />;
  const content = (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        align="end"
        sideOffset={4}
        className="z-50 w-64 rounded-md border border-border bg-bg-raised p-1 text-[12.5px] text-fg-muted shadow-lg shadow-black/20"
      >
        {menu}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );

  if (disabled || !menu) {
    return (
      <Tooltip label={tooltip}>
        {/* Not `disabled`, which would keep the tooltip saying why from showing. */}
        <button
          type="button"
          aria-disabled={disabled}
          onClick={disabled ? undefined : (onClick ?? undefined)}
          className={cn(buttonFrame, buttonPart, disabled ? "opacity-50" : hover)}
        >
          {children}
          {!onClick && menu && chevron}
        </button>
      </Tooltip>
    );
  }

  if (!onClick) {
    return (
      <DropdownMenuPrimitive.Root modal={false}>
        <Tooltip label={tooltip}>
          <DropdownMenuPrimitive.Trigger className={cn(buttonFrame, buttonPart, hover)}>
            {children}
            {chevron}
          </DropdownMenuPrimitive.Trigger>
        </Tooltip>
        {content}
      </DropdownMenuPrimitive.Root>
    );
  }

  return (
    <div className={cn(buttonFrame, "flex items-stretch")}>
      <Tooltip label={tooltip}>
        <button type="button" onClick={onClick} className={cn(buttonPart, hover, "rounded-l-lg", ghost && "pr-1")}>
          {children}
        </button>
      </Tooltip>
      <DropdownMenuPrimitive.Root modal={false}>
        <DropdownMenuPrimitive.Trigger
          aria-label={chevronLabel}
          className={cn(
            "grid place-items-center rounded-r-lg text-fg-subtle outline-none hover:text-fg",
            hover,
            ghost ? "w-5" : "w-6 border-l border-border",
          )}
        >
          <ChevronDown className="size-3" />
        </DropdownMenuPrimitive.Trigger>
        {content}
      </DropdownMenuPrimitive.Root>
    </div>
  );
}

/**
 * A button's mark: the agent a click sends to straight away, which splits the button from its menu;
 * otherwise its bot. A check once its prompt is copied.
 */
function ButtonIcon({ agent, bot: Bot, copied }: { agent: string | undefined; bot: typeof ReviewerBot; copied: boolean }) {
  if (copied) return <Check className="size-3.5" strokeWidth={2.5} />;
  if (agent) return <AgentIcon name={agent} className="size-3.5" />;
  return <Bot className="size-3.5 text-fg-muted" />;
}

/** A session's model in a menu, beside its name. */
function ModelName({ session }: { session: AgentSession }) {
  if (!session.model) return null;
  return <span className="shrink-0 text-[11px] text-fg-subtle">{modelLabel(session.model)}</span>;
}

/** A menu's item copying the prompt of the section it's in. */
function CopyItem({ onSelect }: { onSelect: () => void }) {
  return (
    <DropdownMenuPrimitive.Item onSelect={onSelect} className={menuItem}>
      <Copy className="size-3.5" />
      <span className="text-fg">Copy prompt</span>
      <span className="truncate text-[11px] text-fg-subtle">for any agent</span>
    </DropdownMenuPrimitive.Item>
  );
}

/**
 * The worktree's one button for its agents. With comments an agent hasn't been sent it reads
 * "Request changes N" and a click (or ⌘⇧↩) sends them to the author, the session building the
 * branch; otherwise it reads "Review" and a click (or ⌘⇧R) asks the session that reviewed last for
 * another round. Without a session to send to, the whole button opens its menu. The menu has both:
 * the other connected sessions to send the comments to or to ask for a review, a prompt to copy for
 * any agent (it shows up here once it starts), and the sessions on the branch with what each is
 * doing. An agent sent the comments becomes the author.
 */
export function AgentButton({ worktree }: { worktree: Worktree }) {
  const { activity, current, author, requestOf, roleOf } = useAgents(worktree);
  const review = useRequestReview(worktree);
  const send = useSendComments(worktree);
  const copy = useCopyPrompt(worktree);
  const [copied, markCopied] = useJustDone();
  const busy = review.isPending || send.isPending || copy.isPending;

  const connected = current.filter((s) => s.reachable);
  // Requests come newest first. The author reviewing its own work isn't worth a click.
  const lastReview = activity.requests.find(
    (r) => r.kind === "review" && r.sessionId !== author?.id && connected.some((s) => s.id === r.sessionId),
  );
  const again = connected.find((s) => s.id === lastReview?.sessionId) ?? null;
  const askAgain = again ? () => review.mutate(again.id) : null;
  const reviewShortcut = busy ? null : askAgain;
  useShortcut("r", reviewShortcut);

  const toSend = (session: AgentSession) => activity.toSend[session.id] ?? activity.open;
  const threads = author ? toSend(author) : activity.open;
  /** Comments wait to be sent: the button sends them. */
  const requesting = threads.length > 0;
  const sendToAuthor = author ? () => send.mutate(author.id) : null;
  const sendShortcut = busy || !requesting ? null : sendToAuthor;
  useShortcut("enter", sendShortcut);
  // A copied prompt becomes an agent's work once it takes it on, which can take a while, or never.
  const starting = activity.requests.some((r) => r.kind === "implement" && isUnderway(r) && !r.sessionId);
  const atWork = !!author && activity.requests.some((r) => r.kind === "implement" && isUnderway(r) && r.sessionId === author.id);
  const working = current.filter((s) => stateOf(s, requestOf(s)) === "busy");
  // With no comments to send, the button says which request is under way rather than offering a
  // review in the middle of it: a click then opens the menu.
  // From the click on, not once the session says it took it on: no flash of the button as it was.
  const pendingKind = send.isPending ? "implement" : review.isPending ? "review" : null;
  const pendingSession = current.find((s) => s.id === (send.isPending ? send.variables : review.isPending ? review.variables : null));
  const atWorkOn = pendingSession ?? working[0];
  const workKind = pendingSession ? pendingKind : atWorkOn && requestOf(atWorkOn)?.kind;
  const status = (requesting && !pendingSession) || !workKind ? null : STATUS[workKind].label;
  const statusLine = atWorkOn && workKind ? `${sessionName(atWorkOn)} is ${STATUS[workKind].doing}` : "";

  // A click's session isn't in its own list.
  const reviewers = requesting ? connected : connected.filter((s) => s.id !== again?.id);
  const builders = connected.filter((s) => s.id !== author?.id);

  const tooltip = status ? (
    <span className="flex flex-col gap-0.5">
      <span>{statusLine}</span>
      <span className="text-fg-subtle">Click for its session, or to ask for a review</span>
    </span>
  ) : requesting ? (
    <span className="flex flex-col gap-0.5">
      <TooltipLine shortcut={sendShortcut && "⌘⇧↩"}>
        {author ? `Send to ${sessionName(author)}: ${plural(threads.length, "comment")}` : `Ask an agent to address ${plural(threads.length, "comment")}`}
      </TooltipLine>
      <span className="text-fg-subtle">{startedBy(threads, activity)}</span>
      {!author && starting && <span className="text-fg-subtle">A copied prompt hasn't been taken on yet</span>}
    </span>
  ) : (
    <span className="flex flex-col gap-0.5">
      <TooltipLine shortcut={reviewShortcut && "⌘⇧R"}>
        {again ? `Ask ${sessionName(again)} to review the branch again` : "Ask for a review of the branch"}
      </TooltipLine>
      {author && activity.open.length > 0 && (
        <span className="text-fg-subtle">
          {atWork ? `${sessionName(author)} is addressing the comments` : `${sessionName(author)} has every comment`}
        </span>
      )}
    </span>
  );

  const reviewItems = (
    <>
      <DropdownMenuPrimitive.Label className={menuLabel}>Ask for a review</DropdownMenuPrimitive.Label>
      {reviewers.map((session) => (
        <DropdownMenuPrimitive.Item key={session.id} onSelect={() => review.mutate(session.id)} className={menuItem}>
          <AgentIcon name={session.agent} className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-fg">{sessionName(session)}</span>
          <ModelName session={session} />
          {session.id === author?.id && <span className="text-[11px] text-fg-subtle">Author</span>}
        </DropdownMenuPrimitive.Item>
      ))}
      <CopyItem onSelect={() => copy.mutate("review", { onSuccess: markCopied })} />
    </>
  );
  const sendItems = (
    <>
      <DropdownMenuPrimitive.Label className={menuLabel}>Send {plural(threads.length, "comment")}</DropdownMenuPrimitive.Label>
      {builders.map((session) => (
        <DropdownMenuPrimitive.Item key={session.id} disabled={toSend(session).length === 0} onSelect={() => send.mutate(session.id)} className={menuItem}>
          <AgentIcon name={session.agent} className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-fg">{sessionName(session)}</span>
          <ModelName session={session} />
          {roleOf(session)?.kind === "review" && <span className="text-[11px] text-fg-subtle">Reviewer</span>}
          <span className="tabular text-[11px] text-fg-subtle">{toSend(session).length === 0 ? "Has all" : toSend(session).length}</span>
        </DropdownMenuPrimitive.Item>
      ))}
      <CopyItem onSelect={() => copy.mutate("implement", { onSuccess: markCopied })} />
    </>
  );
  const separator = <DropdownMenuPrimitive.Separator className="-mx-1 my-1 h-px bg-border" />;

  return (
    <SplitButton
      ghost
      tooltip={tooltip}
      disabled={busy && !status}
      onClick={status ? null : requesting ? sendToAuthor : askAgain}
      menuLabel={requesting ? "Send the comments elsewhere, or ask for a review" : "Ask for a review elsewhere"}
      menu={
        <>
          {requesting && sendItems}
          {requesting && separator}
          {reviewItems}
          {current.length > 0 && (
            <>
              {separator}
              <DropdownMenuPrimitive.Label className={menuLabel}>On this branch</DropdownMenuPrimitive.Label>
              <ul className="flex flex-col">
                {current.map((session) => {
                  const request = requestOf(session);
                  return (
                    <SessionRow
                      key={session.id}
                      session={session}
                      request={request}
                      state={stateOf(session, request)}
                      author={session.id === author?.id}
                      written={activity.written[session.id] ?? 0}
                    />
                  );
                })}
              </ul>
            </>
          )}
        </>
      }
    >
      <ButtonIcon
        agent={status ? atWorkOn?.agent : busy ? undefined : requesting ? author?.agent : again?.agent}
        bot={requesting || (workKind && workKind !== "review") ? BuilderBot : ReviewerBot}
        copied={copied}
      />
      {/* A narrow row keeps the mark and the count. */}
      <span className="hidden @2xl:inline">{copied ? "Copied" : (status ?? (requesting ? "Request changes" : "Review"))}</span>
      {!copied && requesting && !status && (
        <span className="tabular grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10.5px] font-semibold text-accent-fg">{threads.length}</span>
      )}
      {/* A request is under way; the menu says whose. */}
      {(working.length > 0 || !!pendingSession) && <LoaderCircle className="size-3 animate-spin text-mod" />}
    </SplitButton>
  );
}
