import type { ComponentProps, ReactNode, SVGProps } from "react";
import { cn } from "../lib/utils";

// Piccolo's own icons for pull requests, after its logo: stems that end in a solid dot. Drawn on
// Lucide's grid (24 units, 2-unit round strokes) so they sit beside its icons, and sized like them.

export type PullIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number };

function PullIcon({ size = 24, children, ...props }: PullIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={props["aria-label"] ? undefined : true}
      role={props["aria-label"] ? "img" : undefined}
      {...props}
    >
      {children}
    </svg>
  );
}

function Dot({ cx, cy, r = 3, className }: { cx: number; cy: number; r?: number; className?: string }) {
  return <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" className={className} />;
}

/** Two stems growing from one root. */
export function PullOpen(props: PullIconProps) {
  return (
    <PullIcon {...props}>
      <path d="M6 21V7M6 17c0-6 12-3 12-10" />
      <Dot cx={6} cy={5} />
      <Dot cx={18} cy={5} />
    </PullIcon>
  );
}

/** The second stem is only sketched. */
export function PullDraft(props: PullIconProps) {
  return (
    <PullIcon {...props}>
      <path d="M6 21V7" />
      <path d="M6 17c0-6 12-3 12-8" strokeDasharray="2.5 4" />
      <Dot cx={6} cy={5} />
      <circle cx={18} cy={5} r={2.2} />
    </PullIcon>
  );
}

/** The stems join. */
export function PullMerged(props: PullIconProps) {
  return (
    <PullIcon {...props}>
      <path d="M6 3v14M18 3c0 8-12 5-12 13" />
      <Dot cx={6} cy={19} />
    </PullIcon>
  );
}

/** The second stem ends in a cross. */
export function PullClosed(props: PullIconProps) {
  return (
    <PullIcon {...props}>
      <path d="M6 21V7M6 17c0-5 12-3 12-7M15.5 2.5l5 5M20.5 2.5l-5 5" />
      <Dot cx={6} cy={5} />
    </PullIcon>
  );
}

/** The logo's head, an eye with its antennae up and lit: ready to be looked at. */
export function ReadyForReview(props: PullIconProps) {
  return (
    <PullIcon {...props}>
      <circle cx={12} cy={15.5} r={6.5} />
      <path d="M9.5 9.5C9 7.5 8 6 6.5 4.5M14.5 9.5c.5-2 1.5-3.5 3-5" />
      <Dot cx={12} cy={15.5} r={2.3} />
      <Dot cx={6} cy={4} r={2.3} className="text-add" />
      <Dot cx={18} cy={4} r={2.3} className="text-add" />
    </PullIcon>
  );
}

/** A pull request's state in its title row: only the icon has the state's color. */
export function StatePill({ icon, color, children, ...props }: { icon: ReactNode; color: string; children: ReactNode } & Omit<ComponentProps<"span">, "color">) {
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[7px] bg-bg-hover px-2.5 text-[12px] font-medium text-fg-muted" {...props}>
      <span className={cn("flex", color)}>{icon}</span>
      {children}
    </span>
  );
}
