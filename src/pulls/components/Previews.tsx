import { ChevronRight, ExternalLink, Hammer, Rocket } from "lucide-react";
import { useState } from "react";
import { openLink } from "../lib/api";
import { cn } from "../lib/utils";
import type { Preview, PreviewState } from "../types";
import { CopyButton, SectionTitle, Tooltip } from "./ui";

const STATE: Record<PreviewState, { dot: string; label: string }> = {
  ready: { dot: "bg-add", label: "Ready" },
  building: { dot: "bg-warn animate-pulse", label: "Building" },
  failed: { dot: "bg-del", label: "Failed" },
  skipped: { dot: "bg-fg-faint", label: "Skipped" },
  unknown: { dot: "bg-fg-faint", label: "" },
};

/** Previews of one app: its variants ("Dev", "Prod"), each a button. */
type AppPreviews = { app: string; previews: Preview[] };

function byApp(previews: Preview[]): AppPreviews[] {
  const apps = new Map<string, Preview[]>();
  for (const p of previews) apps.set(p.app, [...(apps.get(p.app) ?? []), p]);
  return [...apps.entries()].map(([app, previews]) => ({ app, previews }));
}

/**
 * The pull request's deployments, to open in a click: the apps a bot listed, or else GitHub's
 * deployments, or else Vercel's projects. The rest are mostly the same deployments under raw URLs,
 * so they fold away.
 */
export function Previews({ previews }: { previews: Preview[] }) {
  // The best source there is leads; the others mostly list the same deployments again.
  const comment = previews.filter((p) => p.source === "comment");
  const deployed = previews.filter((p) => p.source === "deployment");
  const vercel = previews.filter((p) => p.source === "vercel");
  const lead = comment.length ? comment : deployed.length ? deployed : vercel.filter((p) => p.state !== "skipped");
  const primary = lead;
  const secondary = previews.filter((p) => !lead.includes(p));
  const listed = comment.length ? comment : deployed;
  const [showSecondary, setShowSecondary] = useState(false);
  if (previews.length === 0) return null;
  return (
    <section id="previews">
      <SectionTitle count={byApp(primary).length}>Previews</SectionTitle>
      {primary.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-2">
          {byApp(primary).map((a) => (
            <AppCard key={a.app} app={a} />
          ))}
        </div>
      )}
      {secondary.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowSecondary((s) => !s)}
            className="flex items-center gap-1 text-[12px] text-fg-subtle hover:text-fg"
          >
            <ChevronRight size={13} className={cn("transition-transform", showSecondary && "rotate-90")} />
            {listed.length > 0 ? "Other deployments" : "Skipped builds"} ({secondary.length})
            {secondary.some((p) => p.state === "failed") && <span className="ml-1 text-del">· some failed</span>}
            {secondary.some((p) => p.state === "building") && <span className="ml-1 text-warn">· building</span>}
          </button>
          {showSecondary && (
            <div className="mt-1.5 overflow-hidden rounded-lg border border-border-subtle">
              {secondary.map((p) => (
                <BuildRow key={`${p.app}:${p.url}`} preview={p} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function AppCard({ app }: { app: AppPreviews }) {
  const states = app.previews.map((p) => p.state);
  const state: PreviewState = states.includes("failed")
    ? "failed"
    : states.includes("building")
      ? "building"
      : states.every((s) => s === "skipped")
        ? "skipped"
        : states.includes("ready")
          ? "ready"
          : "unknown";
  const inspect = app.previews.find((p) => p.inspectUrl)?.inspectUrl;
  return (
    <div className="group flex flex-col gap-2 rounded-lg border border-border-subtle bg-bg-raised p-3">
      <div className="flex items-center gap-2">
        <Rocket size={14} className="shrink-0 text-news" />
        <span className="truncate font-medium text-fg">{app.app}</span>
        {STATE[state].label && (
          <Tooltip label={STATE[state].label}>
            <span className={cn("size-2 shrink-0 rounded-full", STATE[state].dot)} />
          </Tooltip>
        )}
        {inspect && (
          <Tooltip label="See the build">
            <button
              type="button"
              aria-label="See the build"
              onClick={() => openLink(inspect)}
              className="ml-auto inline-flex size-6 items-center justify-center rounded text-fg-faint opacity-0 group-hover:opacity-100 hover:bg-bg-hover hover:text-fg"
            >
              <Hammer size={12} />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {app.previews.map((p) => (
          <VariantButton key={p.url ?? p.variant ?? p.app} preview={p} />
        ))}
      </div>
    </div>
  );
}

function VariantButton({ preview }: { preview: Preview }) {
  const url = preview.url;
  if (!url) return null;
  return (
    <span className="inline-flex h-7 items-stretch overflow-hidden rounded-md border border-border bg-bg">
      <Tooltip label={url}>
        <button
          type="button"
          onClick={() => openLink(url)}
          className="flex items-center gap-1.5 px-2.5 text-[12.5px] font-medium text-fg-muted hover:bg-bg-hover hover:text-fg"
        >
          {preview.variant ?? "Open"}
          <ExternalLink size={11} className="text-fg-faint" />
        </button>
      </Tooltip>
      <span className="border-l border-border">
        <CopyButton text={url} label="Copy link" size={11} className="h-full w-6 rounded-none" />
      </span>
    </span>
  );
}

function BuildRow({ preview }: { preview: Preview }) {
  return (
    <div className="flex h-8 items-center gap-2 border-b border-border-subtle px-3 text-[12.5px] last:border-b-0">
      <span className={cn("size-2 shrink-0 rounded-full", STATE[preview.state].dot)} />
      <span className="truncate text-fg-muted">{preview.app}</span>
      <span className="text-fg-faint">{STATE[preview.state].label}</span>
      <span className="ml-auto flex items-center gap-1">
        {preview.url && preview.state !== "skipped" && (
          <button type="button" onClick={() => openLink(preview.url!)} className="rounded px-1.5 py-0.5 text-accent hover:bg-bg-hover">
            Visit
          </button>
        )}
        {preview.inspectUrl && (
          <button type="button" onClick={() => openLink(preview.inspectUrl!)} className="rounded px-1.5 py-0.5 text-fg-subtle hover:bg-bg-hover hover:text-fg">
            Inspect
          </button>
        )}
      </span>
    </div>
  );
}
