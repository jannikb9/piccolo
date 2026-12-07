import type { Check, Comment, Preview, PreviewState } from "../types";

/**
 * Where a pull request's preview deployments come from, best first:
 *
 * 1. Tables of links that bots post (a GitHub Action listing each app's preview, say): one
 *    preview per linked cell, named by its row and column ("Spoke Dispatch", "Dev").
 * 2. Vercel's comment, which carries every project's preview URL and build status as data.
 *    Without it, Vercel's commit statuses still say how each project's build went.
 * 3. GitHub deployments with an environment URL.
 *
 * A preview found twice keeps the first; a table's link takes its status from the Vercel project
 * whose name its address contains.
 */
export function findPreviews(comments: Comment[], checks: Check[], deployments: RawDeployment[]): Preview[] {
  const bots = comments.filter((c) => c.author?.isBot);
  const vercel =
    bots.map((c) => vercelProjects(c.body).map((p) => ({ ...p, commentId: c.id }))).find((p) => p.length > 0) ?? vercelStatuses(checks);
  const fromTables = bots
    .filter((c) => !isVercelComment(c.body))
    .flatMap((c) => tablePreviews(c.body).map((p) => ({ ...p, commentId: c.id })));
  for (const preview of fromTables) {
    const host = preview.url ? hostOf(preview.url) : "";
    const project = vercel.filter((v) => host.includes(v.app)).sort((a, b) => b.app.length - a.app.length)[0];
    if (project) {
      preview.state = project.state;
      preview.inspectUrl = project.inspectUrl;
    }
  }
  const seen = new Set<string>();
  return [...fromTables, ...vercel, ...deploymentPreviews(deployments)].filter((p) => {
    const key = p.url ? hostOf(p.url) + new URL(p.url).pathname : `${p.source}:${p.app}:${p.variant}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** Hosts whose links are about the code or the build, not a deployment of it. */
const NOT_PREVIEWS = /(^|\.)(github\.com|githubusercontent\.com|vercel\.com|vercel\.live|shields\.io|codecov\.io|npmjs\.com|linear\.app|notion\.so)$/i;

const isVercelComment = (body: string) => /^\[vc\]: #/m.test(body);

/** Cells of a Markdown table row: `| a | b |` is `["a", "b"]`. */
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

const LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)|<a [^>]*href="(https?:\/\/[^"]+)"/i;

/** Text without Markdown, HTML and emoji, for app names and column headers. */
function plain(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\p{Extended_Pictographic}|️/gu, "")
    .trim();
}

/** Headers that only say "the link is here". */
const GENERIC_HEADER = /^(preview|previews|url|link|deployment|deploy preview|visit|open)$/i;

export function tablePreviews(body: string): Preview[] {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const previews: Preview[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].trim().startsWith("|") || !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) continue;
    const header = cells(lines[i]).map(plain);
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith("|"); j++) {
      const row = cells(lines[j]);
      const app = plain(row[0] ?? "");
      const links = row
        .map((cell, col) => ({ col, match: LINK.exec(cell) }))
        .filter((l) => l.col > 0 && l.match)
        .map((l) => ({ col: l.col, url: l.match![2] ?? l.match![3] }))
        .filter((l) => !NOT_PREVIEWS.test(hostOf(l.url)));
      for (const { col, url } of links) {
        const variant = header[col] && !GENERIC_HEADER.test(header[col]) ? header[col] : null;
        previews.push({ app: app || hostOf(url), variant, url, state: "unknown", inspectUrl: null, source: "comment", commentId: null });
      }
    }
    i = j - 1;
  }
  return previews;
}

type VercelProject = { name: string; previewUrl?: string; inspectorUrl?: string; nextCommitStatus?: string };

/** The projects in Vercel's comment, from the data on its `[vc]: #hash:base64` line. */
export function vercelProjects(body: string): Preview[] {
  const match = /^\[vc\]: #[^:\s]*:(\S+)/m.exec(body);
  if (!match) return [];
  let projects: VercelProject[];
  try {
    const bytes = Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0));
    projects = JSON.parse(new TextDecoder().decode(bytes)).projects ?? [];
  } catch {
    return [];
  }
  return projects.map((p) => ({
    app: p.name,
    variant: null,
    url: p.previewUrl ? (p.previewUrl.startsWith("http") ? p.previewUrl : `https://${p.previewUrl}`) : null,
    state: vercelState(p.nextCommitStatus),
    inspectUrl: p.inspectorUrl ?? null,
    source: "vercel" as const,
    commentId: null,
  }));
}

function vercelState(status: string | undefined): PreviewState {
  switch (status) {
    case "DEPLOYED":
      return "ready";
    case "PENDING":
    case "BUILDING":
    case "QUEUED":
    case "INITIALIZING":
      return "building";
    case "FAILED":
    case "ERROR":
      return "failed";
    case "IGNORED":
    case "SKIPPED":
    case "CANCELED":
      return "skipped";
    default:
      return "unknown";
  }
}

/** Vercel's commit statuses ("Vercel – app"): how each project's build went, without its URL. */
export function vercelStatuses(checks: Check[]): Preview[] {
  return checks
    .filter((c) => c.group === "Vercel" && c.name !== "Vercel Preview Comments")
    .map((c) => ({
      app: c.name,
      variant: null,
      url: null,
      state:
        c.status === "success"
          ? /ignored|cancel|skip/i.test(c.description ?? "")
            ? "skipped"
            : "ready"
          : c.status === "pending"
            ? "building"
            : c.status === "failure"
              ? "failed"
              : "unknown",
      inspectUrl: c.url,
      source: "vercel" as const,
      commentId: null,
    }));
}

export type RawDeployment = {
  environment: string | null;
  state: string;
  createdAt: string;
  latestStatus: { environmentUrl: string | null; logUrl: string | null; state: string } | null;
};

/** The newest deployment of each environment that has a URL. */
export function deploymentPreviews(deployments: RawDeployment[]): Preview[] {
  const newest = new Map<string, RawDeployment>();
  for (const d of [...deployments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const env = d.environment ?? "Preview";
    if (!newest.has(env)) newest.set(env, d);
  }
  return [...newest.entries()]
    .filter(([, d]) => d.latestStatus?.environmentUrl)
    .map(([env, d]) => {
      const state = (d.latestStatus?.state ?? d.state).toUpperCase();
      return {
        // Vercel and others name environments "Preview – app".
        app: env.replace(/^preview\s*[–—-]\s*/i, ""),
        variant: null,
        url: d.latestStatus!.environmentUrl,
        state: (["SUCCESS", "ACTIVE"].includes(state)
          ? "ready"
          : ["FAILURE", "ERROR"].includes(state)
            ? "failed"
            : ["INACTIVE", "DESTROYED"].includes(state)
              ? "skipped"
              : "building") as PreviewState,
        inspectUrl: d.latestStatus?.logUrl ?? null,
        source: "deployment" as const,
        commentId: null,
      };
    });
}
