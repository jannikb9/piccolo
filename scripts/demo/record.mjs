#!/usr/bin/env node
// Makes the README's video: `pnpm demo` → docs/piccolo.mp4, docs/piccolo.webp (which plays in the
// README and links to the MP4) and docs/review.png, a still of a review.
//
// The browser build's demo mode (src/demo) stands in for Claude and GitHub. This script plays the
// reviewer in it and takes a sharp still of every state the video shows; scripts/demo/compose.mjs
// then draws the video from them, with its own pointer, headlines and camera, so every frame is
// smooth. Edit the timeline there to change the pacing and the headlines, and src/demo/story.ts to
// change the code and the comments.
//
// `pnpm demo --at 5.2,12` only draws those seconds, into the folder it prints. `--from <folder>` uses
// that folder's stills instead of taking them again, for working on compose.mjs.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { compositorPage, MOVE, NARROW, OUT, WIDE } from "./compose.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const MP4 = path.join(ROOT, "docs/piccolo.mp4");
const WEBP = path.join(ROOT, "docs/piccolo.webp");
const STILL = path.join(ROOT, "docs/review.png");
/** The WebP is smaller and has half the frames, for a README that loads quickly. */
const WEBP_SIZE = { width: 1280, height: 720 };
/** How many pages draw the video's frames side by side. */
const WORKERS = 4;

const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const only = option("--at")?.split(",").map(Number);
const from = option("--from");
const work = from ?? fs.mkdtempSync(path.join(os.tmpdir(), "piccolo-demo-"));

// --- The app's stills -----------------------------------------------------------------------

/** The pull request's title, the reviewed file and the comment, as in src/demo/story.ts. */
const PULL_TITLE = "Knight moves";
const FILE = "src/moves/knight.ts";
const COMMENT = "A knight can land on its own pieces here.";

/** The stills by name (files in `work`), and the places in them the pointer goes to (CSS pixels). */
const stills = {};
const places = {};
let browser;

/** The demo in a window of `view`'s size, with what the reviewer does in it. */
async function openApp(view, scale) {
  const context = await browser.newContext({ viewport: view, deviceScaleFactor: scale, colorScheme: "dark" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => console.error("Page error:", error.message));
  await page.goto("http://localhost:1431/?demo");
  await page.waitForFunction(() => window.demo && document.querySelector("h1"));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);

  const diff = page.locator("diffs-container", { has: page.locator(`[data-file-path="${FILE}"]`) });
  const line = (n) => diff.locator(`[data-line="${n}"]`).first();
  const box = async (target) => {
    const b = await target.boundingBox();
    if (!b) throw new Error(`Not on screen: ${target}`);
    return b;
  };
  /** Has Claude or GitHub do something (see `demo` in src/demo/index.ts). */
  const agent = (action) => page.evaluate((name) => window.demo[name](), action);
  const button = (name) => page.getByRole("button", { name }).first();
  /** Takes the pointer off the page's controls. */
  const away = () => page.mouse.move(view.width - 3, view.height - 3);
  const settle = (ms = 350) => page.waitForTimeout(ms);
  const app = {
    page, line, box, agent, button, away, settle,
    async still(name) {
      const file = `${name}.png`;
      await page.screenshot({ path: path.join(work, file), animations: "disabled" });
      stills[name] = file;
    },
    async place(name, target) {
      const b = await box(target);
      places[name] = { x: b.x, y: b.y, w: b.width, h: b.height };
    },
    async openFiles() {
      await page.getByText("Files changed").first().click();
      await line(14).waitFor();
      await away();
      await settle();
    },
    async startComment() {
      await diff.locator('[data-column-number="14"]').first().hover();
    },
    addButton: diff.locator("[data-utility-button]"),
    commentButton: page.getByRole("button", { name: "Comment", exact: true }),
    resolveButton: page.getByRole("button", { name: "Resolve", exact: true }).first(),
    async fix() {
      await agent("claudeFixes");
      // The file is two lines longer once the fix is in.
      await line(19).waitFor();
      await settle();
    },
    async reply() {
      await agent("claudeReplies");
      await agent("claudeDone");
      await settle();
    },
    /** The whole review at once, up to Claude's answer. */
    async reviewed() {
      await app.openFiles();
      await app.startComment();
      await app.addButton.click();
      await page.keyboard.type(COMMENT);
      await app.commentButton.click();
      await settle();
      await button(/^Request changes/).click();
      await agent("claudeWorks");
      await app.fix();
      await app.reply();
      await away();
      await settle();
    },
  };
  return app;
}

/** The whole window, with the agents' pull requests in the sidebar; then README's still. */
async function captureWide() {
  const app = await openApp(WIDE, 3);
  await app.away();
  await app.still("wide");
  await app.place("filesTab", app.page.getByText("Files changed").first());
  places.rows = await app.page.evaluate((first) => {
    // The rows of the sidebar's Local section, as boxes.
    const title = [...document.querySelectorAll("#sidebar *")].find((e) => e.children.length === 0 && e.textContent === first);
    let row = title;
    while (row.getBoundingClientRect().height < 44) row = row.parentElement;
    let list = row.parentElement;
    while (list.children.length < 2) list = (row = list).parentElement;
    return [...list.children].map((e) => e.getBoundingClientRect()).filter((b) => b.height > 40).map(({ x, y, width, height }) => ({ x, y, w: width, h: height }));
  }, PULL_TITLE);

  const review = await openApp({ width: 1200, height: 720 }, 2);
  await review.reviewed();
  await review.page.screenshot({ path: STILL, animations: "disabled" });
}

/**
 * The reviewed pull request goes to GitHub, in the whole window: the sidebar's own animation of its
 * row moving from Local to My pull requests (src/lib/listMotion.ts), stepped through a still at a time.
 */
async function captureMove() {
  const app = await openApp(WIDE, 2);
  await app.reviewed();
  await app.resolveButton.click();
  await app.away();
  await app.settle();
  await app.still("reviewed");
  await app.place("createWide", app.page.getByText("Create on GitHub").first());
  await app.place("sidebar", app.page.locator("#sidebar"));
  // From here on animations stand still, and `step` takes them to a moment.
  await app.page.evaluate(() => {
    const running = [];
    let now = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      animation.pause();
      running.push({ animation, from: now, done: false });
      return animation;
    };
    window.step = async (ms) => {
      now = ms;
      for (const each of running) {
        if (each.done) continue;
        const at = ms - each.from;
        if (at >= each.animation.effect.getComputedTiming().endTime) {
          each.done = true;
          each.animation.finish();
        } else each.animation.currentTime = at;
      }
      // What follows an animation starts once it has finished.
      await new Promise((resolve) => setTimeout(resolve));
      return running.length;
    };
  });
  await app.agent("published");
  await app.page.getByText("Create on GitHub").first().click();
  await app.away();
  await app.page.getByText("Draft", { exact: true }).first().waitFor();
  await app.settle(900);
  const { x, y, w: width, h: height } = places.sidebar;
  for (const [i, at] of MOVE.entries()) {
    if (!(await app.page.evaluate((ms) => window.step(ms), at))) throw new Error("The sidebar didn't move");
    await app.page.screenshot({ path: path.join(work, `move${i}.png`), clip: { x, y, width, height } });
    stills[`move${i}`] = `move${i}.png`;
  }
  await app.still("onGitHub");
}

/** The review, in a narrow window that shows the diff large. */
async function captureNarrow() {
  const app = await openApp(NARROW, 2);
  await app.page.getByRole("button", { name: "Hide sidebar" }).click();
  // Just the diff: at this width the list of files would leave no room for it.
  await app.page.addStyleTag({ content: "#files, #files + [data-separator] { display: none !important } #diff { flex-grow: 100 !important }" });
  await app.openFiles();
  await app.still("diff");
  await app.place("line14", app.line(14));
  await app.startComment();
  await app.settle();
  await app.still("hover");
  await app.place("add", app.addButton);
  await app.addButton.click();
  await app.settle();
  await app.still("typed0");
  for (let i = 0; i < COMMENT.length; i++) {
    await app.page.keyboard.type(COMMENT[i]);
    await app.still(`typed${i + 1}`);
  }
  await app.place("comment", app.commentButton);
  await app.commentButton.click();
  await app.away();
  await app.settle();
  await app.still("commented");
  await app.place("request", app.button(/^Request changes/));
  await app.button(/^Request changes/).click();
  await app.agent("claudeWorks");
  await app.away();
  await app.settle();
  await app.still("working");
  await app.fix();
  await app.still("fixed");

  // The thread, with room for Claude's answer: scrolled there in small steps.
  const scroll = 150;
  await app.page.mouse.move(NARROW.width / 2, NARROW.height - 40);
  for (let i = 1; i <= 25; i++) {
    const at = (k) => Math.round(scroll * (k / 25) ** 2 * (3 - (2 * k) / 25));
    await app.page.mouse.wheel(0, at(i) - at(i - 1));
    await app.page.waitForTimeout(50);
    await app.still(`scrolled${i}`);
  }
  await app.away();
  await app.settle();
  await app.still("scrolled25");
  await app.place("fix", app.line(16));
  await app.reply();
  await app.still("replied");
  await app.place("resolve", app.resolveButton);
  await app.resolveButton.click();
  await app.away();
  await app.settle();
  await app.still("resolved");
}

async function takeStills() {
  const server = await createServer({ root: ROOT, logLevel: "error", server: { port: 1431, strictPort: true } });
  await server.listen();
  browser = await chromium.launch();
  try {
    await Promise.all([captureWide(), captureNarrow(), captureMove()]);
  } finally {
    await browser.close();
    await server.close();
  }
  fs.writeFileSync(path.join(work, "stills.json"), JSON.stringify({ stills, places }));
  console.log(`Took ${Object.keys(stills).length} stills`);
}
if (from) {
  const taken = JSON.parse(fs.readFileSync(path.join(from, "stills.json"), "utf8"));
  Object.assign(stills, taken.stills);
  Object.assign(places, taken.places);
} else await takeStills();

// --- The video ------------------------------------------------------------------------------

const compositor = await chromium.launch();
const asset = (file) => fs.readFileSync(path.join(ROOT, file));

async function openCompositor() {
  const page = await compositor.newPage();
  page.on("pageerror", (error) => console.error("Compositor error:", error.message));
  await page.route("http://demo.local/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: compositorPage({ stills, places, typed: COMMENT.length }) });
    if (pathname === "/inter.woff2") return route.fulfill({ contentType: "font/woff2", body: asset("node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2") });
    return route.fulfill({ contentType: "image/png", body: fs.readFileSync(path.join(work, path.basename(pathname))) });
  });
  await page.goto("http://demo.local/");
  await page.evaluate(() => window.ready);
  return page;
}

const frameFile = (n) => path.join(work, `frame${String(n).padStart(5, "0")}.jpg`);
async function drawFrame(page, n, t) {
  const jpeg = await page.evaluate((at) => window.render(at), t);
  await fs.promises.writeFile(frameFile(n), Buffer.from(jpeg, "base64"));
}

const run = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });

if (only) {
  const page = await openCompositor();
  for (const [n, t] of only.entries()) await drawFrame(page, n, t);
  await compositor.close();
  console.log(work);
  process.exit(0);
}

const pages = await Promise.all(Array.from({ length: WORKERS }, openCompositor));
const total = Math.round((await pages[0].evaluate(() => window.duration)) * OUT.fps);
let next = 0;
await Promise.all(
  pages.map(async (page) => {
    for (let n = next++; n < total; n = next++) await drawFrame(page, n, n / OUT.fps);
  }),
);
await compositor.close();
console.log(`Drew ${total} frames`);

async function writeMp4() {
  await run("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(OUT.fps), "-i", path.join(work, "frame%05d.jpg"),
    "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", MP4]);
}

async function writeWebp() {
  const small = path.join(work, "small");
  fs.rmSync(small, { recursive: true, force: true });
  fs.mkdirSync(small);
  await run("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(OUT.fps), "-i", path.join(work, "frame%05d.jpg"),
    "-vf", `select=not(mod(n\\,2)),scale=${WEBP_SIZE.width}:${WEBP_SIZE.height}:flags=lanczos`, "-fps_mode", "passthrough", path.join(small, "%05d.png")]);
  // A frame lasts 33⅓ ms, which WebP rounds to whole ones. Key frames are frequent: between them
  // the encoder leaves pixels that changed only a little, which shows as smears behind what moves.
  const frames = fs.readdirSync(small).sort().flatMap((file, i) => ["-d", String(i % 3 === 2 ? 34 : 33), path.join(small, file)]);
  await run("img2webp", ["-loop", "0", "-kmin", "3", "-kmax", "5", "-lossy", "-q", "80", "-m", "4", ...frames, "-o", WEBP]);
}

if (spawnSync("img2webp", ["-version"]).error) throw new Error("img2webp is missing: brew install webp");
await Promise.all([writeMp4(), writeWebp()]);
if (!from) fs.rmSync(work, { recursive: true, force: true });
for (const file of [MP4, WEBP, STILL]) console.log(`${path.relative(ROOT, file)}: ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
