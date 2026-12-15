import * as Dialog from "@radix-ui/react-dialog";
import * as RadioGroup from "@radix-ui/react-radio-group";
import { AlertTriangle, Check, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isTauri, onOpenSettings } from "../lib/api";
import { codeThemes, type CodeThemeId } from "../lib/codeThemes";
import { useWorktrunk } from "../lib/queries";
import { parseLogins } from "../pulls/lib/bots";
import { queryClient as pullsClient } from "../pulls/lib/queries";
import { useStore } from "../store";
import { Button, Tooltip } from "./ui";

/** App settings, opened from the app menu or with ⌘,. */
export function SettingsDialog() {
  const [open, setOpen] = useState(false);
  const codeTheme = useStore((s) => s.codeTheme);
  const setCodeTheme = useStore((s) => s.setCodeTheme);

  useEffect(() => onOpenSettings(() => setOpen(true)), []);

  // In the desktop app the menu's ⌘, accelerator handles this; the browser build needs a key handler.
  useEffect(() => {
    if (isTauri) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === ",") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          // Start on the selected theme so arrow keys change it right away.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=radio][data-state=checked]")?.focus();
          }}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-64px)] w-[440px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-raised shadow-2xl shadow-black/40 outline-none"
        >
          <header className="flex h-12 shrink-0 items-center border-b border-border-subtle pr-2 pl-4">
            <Dialog.Title className="text-[13px] font-medium">Settings</Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="ml-auto grid size-7 place-items-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg"
            >
              <X className="size-4" />
            </Dialog.Close>
          </header>

          <div className="overflow-y-auto">
            <section className="p-4">
              <h3 className="mb-2 text-[12px] font-medium text-fg-subtle">Syntax theme</h3>
              <RadioGroup.Root
                value={codeTheme}
                onValueChange={(v) => setCodeTheme(v as CodeThemeId)}
                aria-label="Syntax theme"
                className="overflow-hidden rounded-lg border border-border"
              >
                {codeThemes.map((theme) => (
                  <Choice key={theme.id} value={theme.id} label={theme.label} description={theme.description} />
                ))}
              </RadioGroup.Root>
              <p className="mt-2 text-[12px] text-fg-faint">Light and dark variants follow your system appearance.</p>
            </section>
            <ReviewBotsSetting />
            <WorktrunkSetting />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The accounts to treat as review bots. Whether an author is a bot is decided as pull requests are
 * read, so they're read again once the dialog closes with a changed list.
 */
function ReviewBotsSetting() {
  const reviewBots = useStore((s) => s.reviewBots);
  const setReviewBots = useStore((s) => s.setReviewBots);
  const [text, setText] = useState(() => reviewBots.join(", "));
  const before = useRef(reviewBots.join());

  useEffect(
    () => () => {
      if (useStore.getState().reviewBots.join() === before.current) return;
      for (const queryKey of [["lists"], ["detail"]]) void pullsClient.invalidateQueries({ queryKey });
    },
    [],
  );

  return (
    <section className="border-t border-border-subtle p-4">
      <h3 className="mb-2 text-[12px] font-medium text-fg-subtle">Review bots</h3>
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setReviewBots(parseLogins(e.target.value));
        }}
        placeholder="GitHub usernames, separated by commas"
        aria-label="Review bots"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className="h-8 w-full rounded-md border border-border bg-bg px-3 text-[13px] text-fg outline-none placeholder:text-fg-faint focus:border-accent"
      />
      <p className="mt-2 text-[12px] text-fg-faint">
        For bots that review code from a person’s GitHub account. Piccolo shows them as bots and counts them as reviewers. Apps and
        accounts named like a bot, such as my-review-bot, are recognized already.
      </p>
    </section>
  );
}

function WorktrunkSetting() {
  const { installed, homebrew, install } = useWorktrunk();
  return (
    <section className="border-t border-border-subtle p-4">
      <h3 className="mb-2 text-[12px] font-medium text-fg-subtle">Worktrunk</h3>
      <p className="text-[12px] text-fg-subtle">{WORKTRUNK_BLURB}</p>
      <div className="mt-3 flex min-h-7 items-center gap-3">
        {installed === true ? (
          <p className="flex items-center gap-1.5 text-[13px] text-fg-muted">
            <Check className="size-3.5 text-add" strokeWidth={2.5} /> Installed
          </p>
        ) : (
          <>
            <InstallButton homebrew={homebrew} busy={install.isPending} onClick={() => install.mutate()}>
              Install worktrunk
            </InstallButton>
            <InstallStatus busy={install.isPending} error={install.error} />
          </>
        )}
      </div>
    </section>
  );
}

function Choice({ value, label, description }: { value: string; label: string; description: ReactNode }) {
  return (
    <RadioGroup.Item
      value={value}
      className="group flex w-full items-center gap-3 border-b border-border-subtle px-3 py-2.5 text-left outline-none last:border-b-0 hover:bg-bg-hover focus-visible:bg-bg-hover data-[state=checked]:bg-accent-soft"
    >
      <span className="grid size-4 shrink-0 place-items-center rounded-full border border-border-strong group-data-[state=checked]:border-accent">
        <RadioGroup.Indicator className="size-2 rounded-full bg-accent" />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-fg">{label}</span>
        <span className="block text-[12px] text-fg-subtle">{description}</span>
      </span>
    </RadioGroup.Item>
  );
}

/** What worktrunk does for Piccolo. */
const WORKTRUNK_BLURB =
  "We recommend worktrunk for worktrees: Piccolo then creates a pull request's worktree where your others live and runs your project's hooks (like installing dependencies), and removes worktrees in the background. It's optional: without it, Piccolo uses plain git.";

/**
 * Installs worktrunk, which needs Homebrew: without it the button is disabled and its tooltip says
 * why. A disabled button gets no pointer events, so the tooltip hangs on a wrapper.
 */
function InstallButton({
  homebrew,
  busy,
  onClick,
  children,
}: {
  homebrew: boolean | null;
  busy: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const button = (
    <Button variant="primary" data-primary disabled={homebrew !== true || busy} onClick={onClick}>
      {children}
    </Button>
  );
  if (homebrew !== false) return button;
  return (
    <Tooltip label="Installing worktrunk needs Homebrew (brew.sh)">
      <span tabIndex={0} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {button}
      </span>
    </Tooltip>
  );
}

/** Progress while installing, or why it failed. */
function InstallStatus({ busy, error }: { busy: boolean; error: unknown }) {
  if (busy) {
    return (
      <p className="flex items-center gap-1.5 text-[12px] text-fg-subtle">
        <LoaderCircle className="size-3.5 animate-spin" /> Installing…
      </p>
    );
  }
  if (!error) return null;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-muted" title={String(error)}>
      <AlertTriangle className="size-3.5 shrink-0 text-del" />
      <span className="truncate">Couldn't install: {String(error)}</span>
    </p>
  );
}
