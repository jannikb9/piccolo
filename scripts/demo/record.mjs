#!/usr/bin/env node
// Records the README demo: `pnpm demo` → docs/Piccolo.Demo.mp4, and a still of it, docs/review.png.
//
// The browser build's demo mode (src/demo) stands in for Claude and GitHub; this script plays the
// reviewer with a real mouse and keyboard and captures the page at 2x. The video is then drawn
// frame by frame (scripts/demo/compose.mjs): an opening card, Claude Code saying it opened the
// pull request, the recording as a window under a headline, and a closing card, with a short
// score (scripts/demo/score.mjs). The whole window stays in view: outlines point things out. Edit
// the scenes below to change the story's pacing, and src/demo/story.ts to change its code and
// comments.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { compositorPage, OUT, STAGE } from "./compose.mjs";
import { score } from "./score.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT_FILE = path.join(ROOT, "docs/Piccolo.Demo.mp4");
/** A still of the review, for the README: the comment on the diff and Claude's answer. */
const STILL_FILE = path.join(ROOT, "docs/review.png");
/**
 * The page, in CSS pixels; it's captured at twice that. Small, so the app is large in the video,
 * and shaped like the stage it's shown on.
 */
const VIEW = { width: 1200, height: (1200 * STAGE.h) / STAGE.w };
const SCALE = 2;
/** How long the cards before and after the recording take, in seconds. */
const INTRO = 1.9;
const TERMINAL = 2.7;
const OUTRO = 2.8;
/** The steps the progress marks at the top right count through. */
const STEPS = ["Open", "Review", "Fix", "Ship"];

const now = () => Date.now() / 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

// Typing rhythm varies, but the same way on every run.
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

// --- Recording ------------------------------------------------------------------------------

const frameDir = fs.mkdtempSync(path.join(os.tmpdir(), "piccolo-demo-"));
const server = await createServer({ root: ROOT, logLevel: "error", server: { port: 1431, strictPort: true } });
await server.listen();

// Headless Chromium captures at 1x unless the device scale is forced.
const browser = await chromium.launch({ args: [`--force-device-scale-factor=${SCALE}`] });
const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, colorScheme: "dark" });
const page = await context.newPage();
page.on("pageerror", (error) => console.error("Page error:", error.message));
await page.goto("http://localhost:1431/?demo");
await page.waitForFunction(() => window.demo && document.querySelector("[data-file-path], h1"));
await page.evaluate(() => document.fonts.ready);
let mouse = { x: VIEW.width * 0.62, y: VIEW.height * 0.72 };
await page.mouse.move(mouse.x, mouse.y);
await sleep(1200);

const frames = [];
const writes = [];
const cdp = await context.newCDPSession(page);
cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
  const file = path.join(frameDir, `${frames.length}.jpg`);
  frames.push({ t: metadata.timestamp, file });
  writes.push(fs.promises.writeFile(file, Buffer.from(data, "base64")));
  cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: VIEW.width * SCALE, maxHeight: VIEW.height * SCALE });

// What the video shows besides the page, timed like the frames.
/** The headline, and which of STEPS it belongs to. */
const titles = [];
/** How fast the video plays from here on, to fast-forward the routine parts. */
const paces = [];
/** When the reviewer clicked, for the score. */
const clicks = [];

const title = (text, step) => titles.push({ t: now(), text, step: STEPS.indexOf(step) });
const pace = (rate) => paces.push({ t: now(), rate });

async function box(target) {
  const b = await target.boundingBox();
  if (!b) throw new Error(`Not on screen: ${target}`);
  return b;
}

/** Glides the pointer to `target` (a locator or a point) along an eased path. */
async function moveTo(target, { ms, offset = { x: 0.5, y: 0.5 } } = {}) {
  let to = target;
  if (typeof target.boundingBox === "function") {
    const b = await box(target);
    to = { x: b.x + b.width * offset.x, y: b.y + b.height * offset.y };
  }
  const from = mouse;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const duration = ms ?? clamp(240 + distance * 0.5, 280, 600);
  // A slight arc, like a hand moving a mouse.
  const bend = { x: -(to.y - from.y) * 0.08, y: (to.x - from.x) * 0.08 };
  const start = performance.now();
  for (;;) {
    const p = clamp((performance.now() - start) / duration, 0, 1);
    const e = ease(p);
    const arc = Math.sin(Math.PI * e);
    await page.mouse.move(from.x + (to.x - from.x) * e + bend.x * arc, from.y + (to.y - from.y) * e + bend.y * arc);
    if (p === 1) break;
    await sleep(8);
  }
  mouse = to;
}

async function click(target, options) {
  await moveTo(target, options);
  await sleep(90);
  clicks.push(now());
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
  await sleep(60);
}

/** Outlines `target` (a locator or a box) for `ms`: what's about to be used, or, with `warn`, what's wrong. */
async function highlight(target, ms = 1300, warn = false) {
  const b = typeof target.boundingBox === "function" ? await box(target) : target;
  await page.evaluate(({ b, ms, warn }) => window.demoHighlight(b, ms, warn), { b, ms, warn });
}

/**
 * A click the viewer should notice: after a beat of hovering. If `outline`, the target is outlined
 * as the pointer travels to it, and the outline fades while the pointer rests on it: a click can
 * resize its target (Request changes loses its count), and the outline doesn't follow.
 */
async function press(target, { outline = false } = {}) {
  if (outline) {
    await highlight(target, 5000);
    await sleep(300);
  }
  await moveTo(target);
  if (outline) await page.evaluate(() => window.demoUnhighlight());
  await sleep(220);
  await click(target);
  await sleep(240);
}

async function type(text) {
  for (const char of text) {
    await page.keyboard.type(char);
    await sleep(char === " " ? 24 + random() * 18 : 9 + random() * 16);
  }
}

/** Scrolls what's under the pointer by `dy` pixels, smoothly. */
async function scroll(dy, ms = 700) {
  const steps = Math.max(1, Math.round(ms / 16));
  let done = 0;
  for (let i = 1; i <= steps; i++) {
    const target = Math.round(dy * ease(i / steps));
    await page.mouse.wheel(0, target - done);
    done = target;
    await sleep(16);
  }
  await sleep(120);
}

/** The box of `line`'s code, without its indentation (CSS pixels). */
function codeBox(line) {
  return line.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let started = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent;
      if (!started && text.trim()) {
        range.setStart(node, text.length - text.trimStart().length);
        started = true;
      }
      if (text.trim()) range.setEnd(node, text.trimEnd().length);
    }
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x: x - 4, y, width: width + 8, height };
  });
}

/** Has Claude or GitHub do something (see `demo` in src/demo/index.ts). */
const agent = (action, ...args) => page.evaluate(([action, args]) => window.demo[action](...args), [action, args]);

const KNIGHT = "src/moves/knight.ts";
/** The pull request's title, as in src/demo/story.ts. */
const PULL_TITLE = "Knight moves";
const fileDiff = page.locator("diffs-container", { has: page.locator(`[data-file-path="${KNIGHT}"]`) });
/** A line of the knight's file, by its number after the change. */
const line = (n) => fileDiff.locator(`[data-line="${n}"]`).first();

// --- The story ------------------------------------------------------------------------------

const start = now();
try {
  pace(1.2);
  /** The pull request's row in the sidebar, whose title the header repeats. */
  const row = async () => {
    const heading = await box(page.getByRole("heading", { name: PULL_TITLE }).first());
    // The sidebar's rows slide to a new place when the list changes: wait until this one rests.
    const title = page.getByText(PULL_TITLE, { exact: true }).first();
    let name = await box(title);
    for (let rests = 0; rests < 3; ) {
      await sleep(120);
      const next = await box(title);
      rests = next.y === name.y ? rests + 1 : 0;
      name = next;
    }
    return { x: 10, y: name.y - 9, width: heading.x - 36, height: 52 };
  };

  // 1. The pull request Claude just opened.
  title("It lands in Piccolo. Nothing is pushed yet.", "Open");
  await page.mouse.move(mouse.x + 1, mouse.y);
  await sleep(350);
  const local = await row();
  await highlight(local, 1300);
  await sleep(1700);
  await press(page.getByText("Files changed").first());
  await line(14).waitFor();

  // 2. Reading the diff, the reviewer finds a bug.
  title("Read the diff like any pull request.", "Review");
  await moveTo({ x: VIEW.width * 0.82, y: VIEW.height * 0.62 }, { ms: 300 });
  await sleep(500);
  await scroll(140, 600);
  await sleep(500);
  title("Spot a bug? Comment on the line.", "Review");
  await highlight(await codeBox(line(14)), 1500, true);
  await sleep(1000);
  await moveTo(fileDiff.locator('[data-column-number="14"]').first());
  await sleep(160);
  await click(fileDiff.locator("[data-utility-button]"));
  await sleep(300);
  await type("A knight can land on its own pieces here. Skip those squares.");
  await sleep(300);
  await press(page.getByRole("button", { name: "Comment", exact: true }));
  await sleep(450);

  // 3. Request changes sends the comment to Claude, which fixes the line and answers.
  title("Send your review straight to the agent.", "Fix");
  await press(page.getByRole("button", { name: /^Request changes/ }).first(), { outline: true });
  await agent("claudeWorks");
  await sleep(900);
  title("Claude fixes it and replies in the thread.", "Fix");
  await moveTo({ x: VIEW.width - 36, y: VIEW.height * 0.5 }, { ms: 300 });
  await sleep(300);
  await agent("claudeFixes");
  // The file is two lines longer once the fix is in.
  await line(19).waitFor();
  const [above, fixed] = [await codeBox(line(15)), await codeBox(line(16))];
  await highlight({ ...above, width: Math.max(above.width, fixed.width), height: fixed.y + fixed.height - above.y }, 1300);
  await sleep(1100);
  await agent("claudeReplies");
  await sleep(450);
  await agent("claudeDone");
  await sleep(600);
  await page.screenshot({ path: STILL_FILE });
  await sleep(1100);
  // The comment is settled. The whole thread has to be in view to resolve it.
  const resolve = page.getByRole("button", { name: "Resolve", exact: true }).first();
  const below = (await box(resolve)).y + 60 - VIEW.height;
  if (below > 0) await scroll(below, 300);
  await press(resolve);
  await sleep(500);

  // 4. The pull request moves to GitHub as a draft.
  title("Happy with it? Create it on GitHub.", "Ship");
  await agent("published");
  await press(page.getByText("Create on GitHub").first(), { outline: true });
  await moveTo({ x: VIEW.width * 0.55, y: VIEW.height * 0.82 }, { ms: 500 });
  await page.getByText("Draft", { exact: true }).first().waitFor();
  title("Reviewed before the first push.", "Ship");
  // It's listed with the reviewer's GitHub pull requests now, further down.
  await page.waitForFunction(
    ([name, y]) => [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && e.textContent === name)?.getBoundingClientRect().y > y + 20,
    [PULL_TITLE, local.y],
  );
  await highlight(await row(), 1300);
  await sleep(2400);
} catch (error) {
  // Shows where the story got stuck.
  await page.screenshot({ path: path.join(os.tmpdir(), "piccolo-demo-error.png") });
  console.error(`Stuck; see ${path.join(os.tmpdir(), "piccolo-demo-error.png")}`);
  await browser.close();
  await server.close();
  throw error;
}
const end = now();

await cdp.send("Page.stopScreencast");
await Promise.all(writes);
await browser.close();
await server.close();
console.log(`Recorded ${frames.length} frames over ${(end - start).toFixed(1)}s`);

// --- Framing --------------------------------------------------------------------------------

// The moment of the recording each of its video frames shows, sped up as `pace` says.
const times = [];
for (let t = start; t < end; t += (paces.findLast((p) => p.t <= t)?.rate ?? 1) / OUT.fps) times.push(t);
/** The video frame of the recording that shows the moment `t`. */
const frameAt = (t) => {
  const i = times.findIndex((time) => time >= t);
  return i === -1 ? times.length : i;
};
for (const event of titles) event.frame = frameAt(event.t);

const lead = Math.round((INTRO + TERMINAL) * OUT.fps);
const total = lead + times.length + Math.round(OUTRO * OUT.fps);

/** What to draw for video frame `n`. */
function sceneAt(n) {
  const t = n / OUT.fps;
  if (t < INTRO) return { kind: "intro", t, left: INTRO - t };
  if (n < lead) return { kind: "terminal", t: t - INTRO, left: lead / OUT.fps - t, step: 0, steps: STEPS };
  const i = n - lead;
  if (i >= times.length) return { kind: "outro", t: (i - times.length) / OUT.fps };
  const frame = frames[Math.max(0, frames.findLastIndex((f) => f.t <= times[i]))];
  const heading = titles.findLast((h) => h.frame <= i) ?? titles[0];
  return {
    kind: "app",
    t: i / OUT.fps,
    left: (times.length - i) / OUT.fps,
    src: `/${path.basename(frame.file)}`,
    title: heading.text,
    titleAge: (i - heading.frame) / OUT.fps,
    step: heading.step,
    steps: STEPS,
  };
}

const compositor = await chromium.launch();
const canvasPage = await compositor.newPage();
const asset = (file) => fs.readFileSync(path.join(ROOT, file));
await canvasPage.route("http://demo.local/**", (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: compositorPage() });
  if (url.pathname === "/inter.woff2") return route.fulfill({ contentType: "font/woff2", body: asset("node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2") });
  if (url.pathname === "/mono.woff2") return route.fulfill({ contentType: "font/woff2", body: asset("node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2") });
  if (url.pathname === "/icon.png") return route.fulfill({ contentType: "image/png", body: asset("src-tauri/icons/128x128@2x.png") });
  return route.fulfill({ contentType: "image/jpeg", body: fs.readFileSync(path.join(frameDir, path.basename(url.pathname))) });
});
await canvasPage.goto("http://demo.local/");
await canvasPage.evaluate(() => window.ready);

// The score: a click where the reviewer clicks, a chime where a step begins.
const second = (frame) => (lead + frame) / OUT.fps;
const stepStarts = titles.filter((h, i) => i > 0 && h.step !== titles[i - 1].step).map((h) => second(h.frame));
const scoreFile = path.join(frameDir, "score.raw");
fs.writeFileSync(
  scoreFile,
  score({
    seconds: total / OUT.fps,
    clicks: clicks.map((t) => second(frameAt(t))),
    chimes: [INTRO, ...stepStarts, total / OUT.fps - OUTRO],
  }),
);

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const ffmpeg = spawn(
  "ffmpeg",
  ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(OUT.fps), "-c:v", "mjpeg", "-i", "-",
    "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", scoreFile,
    "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", OUT_FILE],
  { stdio: ["pipe", "inherit", "inherit"] },
);
const finished = new Promise((resolve, reject) => ffmpeg.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`)))));

for (let n = 0; n < total; n++) {
  const jpeg = await canvasPage.evaluate((scene) => window.render(scene), sceneAt(n));
  if (!ffmpeg.stdin.write(Buffer.from(jpeg, "base64"))) await new Promise((resolve) => ffmpeg.stdin.once("drain", resolve));
  if (n % OUT.fps === 0) process.stdout.write(`\rFraming ${Math.round((n / total) * 100)}%`);
}
ffmpeg.stdin.end();
await finished;
await compositor.close();
fs.rmSync(frameDir, { recursive: true, force: true });
console.log(`\rWrote ${path.relative(ROOT, STILL_FILE)} and ${path.relative(ROOT, OUT_FILE)}: ${(total / OUT.fps).toFixed(1)}s, ${(fs.statSync(OUT_FILE).size / 1e6).toFixed(1)} MB`);
