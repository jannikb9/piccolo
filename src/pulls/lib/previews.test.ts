import { describe, expect, it } from "vitest";
import { useStore } from "../../store";
import type { Check, Comment } from "../types";
import { botName, cleanBody, isKnownReviewer, parseLogins, toActor } from "./bots";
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
      { name: "acme-web-dev", previewUrl: "acme-web-dev-git-x.vercel.app", inspectorUrl: "https://vercel.com/i/1", nextCommitStatus: "DEPLOYED" },
      { name: "acme-docs-preview", previewUrl: "docs.vercel.app", inspectorUrl: "https://vercel.com/i/2", nextCommitStatus: "IGNORED" },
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
| Acme Web | [deploy-preview-6036-acme-web-dev.vercel.app](https://deploy-preview-6036-acme-web-dev.vercel.app) | [prod](https://deploy-preview-6036-acme-web-prod.vercel.app) |
| 🚀 **Acme Auth** | [dev](https://deploy-preview-6036-acme-auth-dev.vercel.app) | |
`,
);

describe("previews", () => {
  it("reads a bot's table of links, named by row and column", () => {
    const previews = tablePreviews(tableComment.body);
    expect(previews.map((p) => [p.app, p.variant, p.url])).toEqual([
      ["Acme Web", "Dev", "https://deploy-preview-6036-acme-web-dev.vercel.app"],
      ["Acme Web", "Prod", "https://deploy-preview-6036-acme-web-prod.vercel.app"],
      ["Acme Auth", "Dev", "https://deploy-preview-6036-acme-auth-dev.vercel.app"],
    ]);
  });

  it("ignores tables without deployment links", () => {
    expect(tablePreviews("| Name | Type |\n| --- | --- |\n| @x/y | Patch |")).toEqual([]);
    expect(tablePreviews("| File | Link |\n| --- | --- |\n| a.ts | [a](https://github.com/o/r/blob/x/a.ts) |")).toEqual([]);
  });

  it("decodes Vercel's comment data", () => {
    const projects = vercelProjects(vercelComment.body);
    expect(projects.map((p) => [p.app, p.url, p.state])).toEqual([
      ["acme-web-dev", "https://acme-web-dev-git-x.vercel.app", "ready"],
      ["acme-docs-preview", "https://docs.vercel.app", "skipped"],
    ]);
  });

  it("puts a bot's table first, with the status of the Vercel project it deploys", () => {
    const previews = findPreviews([vercelComment, tableComment], [], []);
    expect(previews[0]).toMatchObject({ app: "Acme Web", variant: "Dev", state: "ready", inspectUrl: "https://vercel.com/i/1", commentId: "github-actions" });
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
  it("counts an account named in Settings as a review bot, and only that one", () => {
    expect(toActor({ login: "Robin", __typename: "User" })?.isBot).toBe(false);
    expect(isKnownReviewer("robin")).toBe(false);
    useStore.setState({ reviewBots: parseLogins("@Robin, sam[bot]  robin,, a/login") });
    expect(useStore.getState().reviewBots).toEqual(["robin", "sam"]);
    expect(toActor({ login: "Robin", __typename: "User" })?.isBot).toBe(true);
    expect(toActor({ login: "robinson", __typename: "User" })?.isBot).toBe(false);
    expect(isKnownReviewer("robin")).toBe(true);
    expect(botName("robin")).toBe("Robin");
    useStore.setState({ reviewBots: [] });
  });

  it("names bots as people call them", () => {
    expect(botName("robin-aka-acme-review-bot")).toBe("Robin");
    expect(botName("github-actions")).toBe("GitHub Actions");
    expect(botName("changeset-bot")).toBe("Changesets");
    expect(botName("my-deploy-bot[bot]")).toBe("My Deploy");
  });

  it("knows the bots that review code", () => {
    for (const login of ["coderabbitai[bot]", "copilot-pull-request-reviewer", "claude[bot]", "cursor[bot]", "robin-aka-acme-review-bot"])
      expect(isKnownReviewer(login), login).toBe(true);
    for (const login of ["github-actions[bot]", "vercel[bot]", "codecov[bot]", "dependabot[bot]", "sonarcloud[bot]"]) expect(isKnownReviewer(login), login).toBe(false);
  });

  it("drops the markers bots keep state in", () => {
    expect(cleanBody("<!-- acme-review-bot:latest-review -->\nRobin checked it.\n<!-- x -->")).toBe("Robin checked it.");
    expect(cleanBody(`[vc]: #a:b\nHello`)).toBe("Hello");
  });
});

describe("linear", async () => {
  const { linearIssues } = await import("./linear");
  it("finds the issue Linear's bot links, with its title, and ones the description links", () => {
    const issues = linearIssues({
      body: "Closes [WEB-2267](https://linear.app/acme/issue/WEB-2267/) and see https://linear.app/acme/issue/ENG-7/x",
      comments: [
        bot(
          "linear-code",
          '<!-- linear-linkback -->\n<details>\n<summary><a href="https://linear.app/acme/issue/WEB-2267/sidebar-width">WEB-2267 Remember the sidebar width</a></summary>',
        ),
      ],
    });
    expect(issues).toEqual([
      { key: "WEB-2267", url: "https://linear.app/acme/issue/WEB-2267/sidebar-width", title: "Remember the sidebar width" },
      { key: "ENG-7", url: "https://linear.app/acme/issue/ENG-7/x", title: null },
    ]);
  });

  it("keeps the brackets in a title", () => {
    const url = "https://linear.app/acme/issue/WEB-8/x";
    const title = (body: string) => linearIssues({ body, comments: [] })[0].title;
    expect(title(`<a href="${url}">WEB-8 [Web][Bug] Blank page</a>`)).toBe("[Web][Bug] Blank page");
    expect(title(`[WEB-8 [Web] Blank page](${url})`)).toBe("[Web] Blank page");
    expect(title(`[WEB-8](${url}) and [the docs](https://acme.dev)`)).toBe(null);
  });
});
