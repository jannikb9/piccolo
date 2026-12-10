import { describe, expect, it } from "vitest";
import type { Check, Comment } from "../types";
import { botName, cleanBody, isKnownReviewer, toActor } from "./bots";
import { deploymentPreviews, findPreviews, tablePreviews, vercelProjects } from "./previews";

const bot = (login: string, body: string, id = login): Comment => ({
  id,
  author: { login, avatarUrl: null, isBot: true },
  body,
  bodyHtml: "",
  createdAt: "2026-11-13T14:00:00Z",
  url: "",
  minimized: false,
  reactions: [],
});

const vercelData = btoa(
  JSON.stringify({
    projects: [
      { name: "spoke-dispatch-dev", previewUrl: "spoke-dispatch-dev-git-x.vercel.app", inspectorUrl: "https://vercel.com/i/1", nextCommitStatus: "DEPLOYED" },
      { name: "circuit-marker-preview", previewUrl: "marker.vercel.app", inspectorUrl: "https://vercel.com/i/2", nextCommitStatus: "IGNORED" },
    ],
  }),
);
const vercelComment = bot("vercel", `[vc]: #abc=:${vercelData}\n**The latest updates on your projects**\n| Name | Status | Preview |\n| :-- | :-- | :-- |\n| x | ok | [Visit](https://vercel.live/open-feedback/x) |`);

const tableComment = bot(
  "github-actions",
  `<!-- vercel_preview_urls -->
### Deploy preview URLs

| App | Dev | Prod |
| --- | --- | --- |
| Spoke Dispatch | [deploy-preview-6036-spoke-dispatch-dev.vercel.app](https://deploy-preview-6036-spoke-dispatch-dev.vercel.app) | [prod](https://deploy-preview-6036-spoke-dispatch-prod.vercel.app) |
| 🚀 **Spoke SSO** | [dev](https://deploy-preview-6036-spoke-sso-dev.vercel.app) | |
`,
);

describe("previews", () => {
  it("reads a bot's table of links, named by row and column", () => {
    const previews = tablePreviews(tableComment.body);
    expect(previews.map((p) => [p.app, p.variant, p.url])).toEqual([
      ["Spoke Dispatch", "Dev", "https://deploy-preview-6036-spoke-dispatch-dev.vercel.app"],
      ["Spoke Dispatch", "Prod", "https://deploy-preview-6036-spoke-dispatch-prod.vercel.app"],
      ["Spoke SSO", "Dev", "https://deploy-preview-6036-spoke-sso-dev.vercel.app"],
    ]);
  });

  it("ignores tables without deployment links", () => {
    expect(tablePreviews("| Name | Type |\n| --- | --- |\n| @x/y | Patch |")).toEqual([]);
    expect(tablePreviews("| File | Link |\n| --- | --- |\n| a.ts | [a](https://github.com/o/r/blob/x/a.ts) |")).toEqual([]);
  });

  it("decodes Vercel's comment data", () => {
    const projects = vercelProjects(vercelComment.body);
    expect(projects.map((p) => [p.app, p.url, p.state])).toEqual([
      ["spoke-dispatch-dev", "https://spoke-dispatch-dev-git-x.vercel.app", "ready"],
      ["circuit-marker-preview", "https://marker.vercel.app", "skipped"],
    ]);
  });

  it("puts a bot's table first, with the status of the Vercel project it deploys", () => {
    const previews = findPreviews([vercelComment, tableComment], [], []);
    expect(previews[0]).toMatchObject({ app: "Spoke Dispatch", variant: "Dev", state: "ready", inspectUrl: "https://vercel.com/i/1", commentId: "github-actions" });
    expect(previews.filter((p) => p.source === "vercel")).toHaveLength(2);
    // Vercel's own table links to its feedback page, not a deployment.
    expect(previews.some((p) => p.url?.includes("vercel.live"))).toBe(false);
  });

  it("falls back to Vercel's statuses without its comment", () => {
    const check: Check = {
      id: "1",
      name: "auth",
      group: "Vercel",
      status: "success",
      description: "Canceled by Ignored Build Step",
      url: "https://vercel.com/x",
      required: false,
      startedAt: null,
      completedAt: null,
      job: null,
      run: null,
    };
    expect(findPreviews([], [check], [])).toEqual([
      { app: "auth", variant: null, url: null, state: "skipped", inspectUrl: "https://vercel.com/x", source: "vercel", commentId: null },
    ]);
  });

  it("takes each environment's newest deployment", () => {
    const previews = deploymentPreviews([
      { environment: "Preview – docs", state: "INACTIVE", createdAt: "2026-01-01", latestStatus: { environmentUrl: "https://old.app", logUrl: null, state: "INACTIVE" } },
      { environment: "Preview – docs", state: "ACTIVE", createdAt: "2026-01-02", latestStatus: { environmentUrl: "https://new.app", logUrl: "https://log", state: "SUCCESS" } },
    ]);
    expect(previews).toEqual([{ app: "docs", variant: null, url: "https://new.app", state: "ready", inspectUrl: "https://log", source: "deployment", commentId: null }]);
  });
});

describe("bots", () => {
  it("counts Atlas as a bot, also on a user account", () => {
    expect(toActor({ login: "atlas", __typename: "User" })?.isBot).toBe(true);
    expect(toActor({ login: "atlas[bot]", __typename: "Bot" })?.isBot).toBe(true);
    expect(toActor({ login: "atlasian", __typename: "User" })?.isBot).toBe(false);
  });

  it("names bots as people call them", () => {
    expect(botName("klippy-aka-spoke-review-bot")).toBe("Klippy");
    expect(botName("atlas[bot]")).toBe("Atlas");
    expect(botName("atlas-aka-spoke-review-bot")).toBe("Atlas");
    expect(botName("github-actions")).toBe("GitHub Actions");
    expect(botName("changeset-bot")).toBe("Changesets");
    expect(botName("my-deploy-bot[bot]")).toBe("My Deploy");
  });

  it("knows the bots that review code", () => {
    for (const login of ["coderabbitai[bot]", "copilot-pull-request-reviewer", "claude[bot]", "cursor[bot]", "klippy-aka-spoke-review-bot", "atlas"])
      expect(isKnownReviewer(login), login).toBe(true);
    for (const login of ["github-actions[bot]", "vercel[bot]", "codecov[bot]", "dependabot[bot]", "sonarcloud[bot]"]) expect(isKnownReviewer(login), login).toBe(false);
  });

  it("drops the markers bots keep state in", () => {
    expect(cleanBody("<!-- spoke-review-bot:latest-review -->\nKlippy checked it.\n<!-- x -->")).toBe("Klippy checked it.");
    expect(cleanBody(`[vc]: #a:b\nHello`)).toBe("Hello");
  });
});

describe("linear", async () => {
  const { linearIssues } = await import("./linear");
  it("finds the issue Linear's bot links, with its title, and ones the description links", () => {
    const issues = linearIssues({
      body: "Closes [PRO-22673](https://linear.app/getcircuit/issue/PRO-22673/) and see https://linear.app/getcircuit/issue/ENG-7/x",
      comments: [
        bot(
          "linear-code",
          '<!-- linear-linkback -->\n<details>\n<summary><a href="https://linear.app/spokedelivery/issue/PRO-22673/track-connect">PRO-22673 Track Connect pickups</a></summary>',
        ),
      ],
    });
    expect(issues).toEqual([
      { key: "PRO-22673", url: "https://linear.app/spokedelivery/issue/PRO-22673/track-connect", title: "Track Connect pickups" },
      { key: "ENG-7", url: "https://linear.app/getcircuit/issue/ENG-7/x", title: null },
    ]);
  });
});
