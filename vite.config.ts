import { execFile } from "node:child_process";
import process from "node:process";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import mutations from "./src/pulls/lib/mutations.json" with { type: "json" };

const host = process.env.TAURI_DEV_HOST;

/**
 * In a plain browser (`pnpm dev`), pull requests are read from GitHub through this endpoint, which runs the same
 * `gh api graphql` the Tauri app does, so the pull requests can be worked on with real data (worktrees use src/mock.ts). Only the dev
 * server has it: queries at `/__github`, the mutations in `src/pulls/lib/mutations.json`, by name, at
 * `/__github/mutation`, REST reads of repository paths at `/__github/rest`, GitHub Actions job
 * logs at `/__github/log`, reruns of failed jobs at `/__github/rerun`, and asynchronous merges (of
 * pull requests in stacks) at `/__github/merge`.
 */
function githubDevProxy(): Plugin {
  return {
    name: "github-dev-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__github", (req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          const send = (status: number, value: unknown) => {
            res.statusCode = status;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(value));
          };
          const mutation = req.url?.startsWith("/mutation");
          const answer = (_error: unknown, stdout: string, stderr: string) => {
            try {
              const json = JSON.parse(stdout);
              if (json.errors?.length && mutation) return send(500, { error: json.errors[0].message });
              if (json.data) return send(200, { data: json.data });
              return send(500, { error: json.errors?.[0]?.message ?? stderr.trim() });
            } catch {
              return send(500, { error: stderr.trim() || "gh failed" });
            }
          };
          let request: { query?: string; name?: string; variables: Record<string, unknown> };
          try {
            request = JSON.parse(body);
          } catch {
            return send(400, { error: "Bad request" });
          }
          if (req.url?.startsWith("/log")) {
            // As in src-tauri/src/github.rs: an "owner/name" and a job's number.
            const { repo = "", job } = request as { repo?: string; job?: number };
            if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo) || !Number.isSafeInteger(job)) return send(400, { error: "Not a repository" });
            const path = `repos/${repo}/actions/jobs/${job}/logs`;
            return execFile("gh", ["api", "--method", "GET", "--allow-escape-sequences", path], { maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) =>
              error ? send(500, { error: stderr.trim() || "gh failed" }) : send(200, { data: stdout }),
            );
          }
          if (req.url?.startsWith("/rerun")) {
            // As in src-tauri/src/github.rs: a job and the jobs that need it, or a run's failed jobs.
            const { repo = "", job, run } = request as { repo?: string; job?: number; run?: number };
            if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo)) return send(400, { error: "Not a repository" });
            const action = Number.isSafeInteger(job) ? `actions/jobs/${job}/rerun` : Number.isSafeInteger(run) ? `actions/runs/${run}/rerun-failed-jobs` : null;
            if (!action) return send(400, { error: "Nothing to rerun" });
            return execFile("gh", ["api", "--method", "POST", `repos/${repo}/${action}`], (error, stdout, stderr) => {
              if (!error) return send(200, { data: null });
              let message = stderr.trim();
              try {
                message = JSON.parse(stdout).message ?? message;
              } catch {
                // gh's own error, as it said it.
              }
              return send(500, { error: message || "gh failed" });
            });
          }
          if (req.url?.startsWith("/merge")) {
            // As in src-tauri/src/github.rs: only the asynchronous merge's own fields.
            const { repo = "", number, request: merge = {} } = request as { repo?: string; number?: number; request?: Record<string, unknown> };
            if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo) || !Number.isSafeInteger(number)) return send(400, { error: "Not a repository" });
            const valid: Record<string, (v: unknown) => boolean> = {
              commit_title: (v) => typeof v === "string",
              commit_message: (v) => typeof v === "string",
              sha: (v) => typeof v === "string" && /^[0-9a-f]{40}$/i.test(v),
              merge_method: (v) => v === "merge" || v === "squash" || v === "rebase",
              merge_action: (v) => v === "default" || v === "direct_merge" || v === "merge_queue",
              bypass_rules: (v) => typeof v === "boolean",
            };
            if (!Object.entries(merge).every(([k, v]) => valid[k]?.(v))) return send(400, { error: "Not a merge" });
            const child = execFile("gh", ["api", "--method", "PUT", `repos/${repo}/pulls/${number}/merge-async`, "--input", "-"], (_error, stdout, stderr) => {
              try {
                const json = JSON.parse(stdout);
                // A merge already pending (409), or one that can't be (400), is GitHub's answer too.
                return typeof json.status === "string" ? send(200, { data: json }) : send(500, { error: json.message ?? stderr.trim() });
              } catch {
                return send(500, { error: stderr.trim() || "gh failed" });
              }
            });
            child.stdin?.end(JSON.stringify(merge));
            return;
          }
          if (req.url?.startsWith("/rest")) {
            const path = (request as { path?: string }).path ?? "";
            // As in src-tauri/src/github.rs: encoded file paths, but no dots or slashes that climb.
            const climbs = path.split(/[/?&]/).some((part) => part === ".." || part === ".") || /%2e|%2f/i.test(path);
            if (!/^repos\/[\w./?=&%-]+$/.test(path) || climbs) return send(400, { error: "Only repository reads can be run" });
            return execFile("gh", ["api", "--method", "GET", path], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
              try {
                const json = JSON.parse(stdout);
                return error ? send(500, { error: json.message ?? stderr.trim() }) : send(200, { data: json });
              } catch {
                return send(500, { error: stderr.trim() || "gh failed" });
              }
            });
          }
          if (mutation) {
            const document = (mutations as Record<string, string>)[request.name ?? ""];
            if (!document) return send(400, { error: `Unknown change: ${request.name}` });
            const child = execFile("gh", ["api", "graphql", "--input", "-"], { maxBuffer: 64 * 1024 * 1024 }, answer);
            child.stdin?.end(JSON.stringify({ query: document, variables: request.variables ?? {} }));
            return;
          }
          const query = request.query ?? "";
          if (/\b(mutation|subscription)\b/.test(query)) return send(400, { error: "Only queries can be run" });
          const args = ["api", "graphql", "-f", `query=${query}`];
          for (const [name, value] of Object.entries(request.variables ?? {})) {
            if (typeof value === "string") args.push("-f", `${name}=${value}`);
            else if (typeof value === "number" || typeof value === "boolean") args.push("-F", `${name}=${value}`);
          }
          execFile("gh", args, { maxBuffer: 64 * 1024 * 1024 }, answer);
        });
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss(), githubDevProxy()],
  // The diff highlighter's web worker is an ES module.
  worker: { format: "es" as const },
  build: {
    // The default 500 kB warning is about download size on the web; the app loads from disk. The
    // largest chunks are the app itself (~1.2 MB) and Shiki grammars that already load on demand
    // (C++, Emacs Lisp, ~800 kB each). This still flags a chunk that grows far beyond that.
    chunkSizeWarningLimit: 2000,
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
