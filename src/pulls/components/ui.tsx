import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Bot, Check, Copy, type LucideIcon } from "lucide-react";
import { Fragment, useState, type ComponentProps, type ReactNode } from "react";
import { useShortcut } from "../lib/shortcuts";
import { cn } from "../lib/utils";
import type { Actor } from "../types";

export function Tooltip({ label, children, side = "bottom" }: { label: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className="z-50 max-w-80 rounded-md border wrap-break-word border-border bg-bg-raised px-2 py-1 text-[12px] text-fg-muted shadow-lg shadow-black/20"
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/** A file's path that wraps after its slashes, not wherever the line runs out. */
export function PathLabel({ path }: { path: string }) {
  const parts = path.split("/");
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </Fragment>
  ));
}

export function Avatar({ actor, size = 20, className }: { actor: Pick<Actor, "login" | "avatarUrl" | "isBot"> | null; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size };
  if (!actor?.avatarUrl || failed) {
    return (
      <span style={style} className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-bg-active text-fg-subtle", className)}>
        {actor?.isBot ? <Bot size={size * 0.6} /> : <span style={{ fontSize: size * 0.45 }}>{actor?.login.charAt(0).toUpperCase() ?? "?"}</span>}
      </span>
    );
  }
  return (
    <img
      src={actor.avatarUrl}
      alt=""
      style={style}
      onError={() => setFailed(true)}
      className={cn("shrink-0 bg-bg-active", actor.isBot ? "rounded-md" : "rounded-full", className)}
    />
  );
}

export function IconButton({ label, className, children, ...props }: { label: ReactNode } & ComponentProps<"button">) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={typeof label === "string" ? label : undefined}
        className={cn(
          "inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-bg-hover hover:text-fg disabled:opacity-40",
          className,
        )}
        {...props}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** A button that copies `text`, and says so for a moment. */
export function CopyButton({
  text,
  label = "Copy",
  size = 13,
  className,
  icon: Icon = Copy,
  shortcut,
}: {
  text: string;
  label?: string;
  size?: number;
  className?: string;
  /** What it copies, at a glance; a copy icon by default. */
  icon?: LucideIcon;
  /** A key that copies it too, shown in the tooltip. */
  shortcut?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  useShortcut(shortcut ?? "", copy, !!shortcut);
  return (
    <IconButton
      label={copied ? "Copied" : shortcut ? `${label} · ${shortcut.toUpperCase()}` : label}
      className={className}
      onClick={(e) => {
        e.stopPropagation();
        copy();
      }}
    >
      {copied ? <Check size={size} className="text-add" /> : <Icon size={size} />}
    </IconButton>
  );
}

/** A GitHub label in its color. */
export function LabelChip({ name, color }: { name: string; color: string }) {
  return (
    <span
      className="inline-flex h-5 items-center rounded-full border px-2 text-[11.5px] font-medium"
      style={{ borderColor: `#${color}66`, background: `#${color}26`, color: `color-mix(in srgb, #${color} 60%, var(--fg))` }}
    >
      {name}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded bg-bg-active", className)} />;
}

/** A section's title, with what it counts. */
export function SectionTitle({ children, count, right }: { children: ReactNode; count?: number; right?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <h2 className="text-[12px] font-semibold tracking-wide text-fg-subtle uppercase">{children}</h2>
      {count !== undefined && <span className="tabular text-[12px] text-fg-faint">{count}</span>}
      <div className="ml-auto flex items-center gap-1">{right}</div>
    </div>
  );
}

/** Scrolls the pull request to section `id`. Only the content scrolls: scrollIntoView would also shift the window's own layout. */
export function scrollToSection(id: string) {
  const target = document.getElementById(id);
  const scroller = target?.closest<HTMLElement>("[data-scroller]");
  if (!target || !scroller) return;
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16;
  scroller.scrollTo({ top, behavior: "smooth" });
}
