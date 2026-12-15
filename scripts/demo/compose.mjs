// Draws the README demo's video frames (see record.mjs): a page with a canvas, which a headless
// browser renders one scene at a time. A scene is the opening card, Claude Code in a terminal
// saying it opened the pull request, a frame of the recording under its headline, or the closing card.

/** The video. */
export const OUT = { width: 1920, height: 1080, fps: 30 };
/** Where the recording is shown in it: a window under the headline. The page is recorded in this shape. */
export const STAGE = { x: 80, y: 150, w: 1760, h: 880 };

/** What the story says outside the app; the rest is in src/demo/story.ts. */
const COPY = {
  intro: ["Catch the bug", "before you push."],
  introNote: "Local pull requests for your coding agent",
  terminalTitle: "Your agent opens a local pull request.",
  terminal: ["Knight moves are done.", "Opened a local pull request in Piccolo."],
  outro: ["Review locally.", "Push when ready."],
  outroNote: "github.com/jannikb9/piccolo",
};

export function compositorPage() {
  return /* html */ `<!doctype html>
<meta charset="utf-8">
<style>
  @font-face { font-family: Inter; src: url(/inter.woff2); font-weight: 100 900; }
  @font-face { font-family: Mono; src: url(/mono.woff2); font-weight: 100 800; }
</style>
<canvas width="${OUT.width}" height="${OUT.height}"></canvas>
<script>
  const OUT = ${JSON.stringify(OUT)}, STAGE = ${JSON.stringify(STAGE)}, COPY = ${JSON.stringify(COPY)};
  const MINT = "#93ffbe", WHITE = "#eff6f2", GREY = "#a3bab5", CORAL = "#ff9979", PANEL = "#0d1117";
  const canvas = document.querySelector("canvas");
  const g = canvas.getContext("2d");
  g.imageSmoothingQuality = "high";

  const icon = new Image();
  icon.src = "/icon.png";
  window.ready = Promise.all([icon.decode(), document.fonts.load("600 40px Inter"), document.fonts.load("500 40px Mono")]);

  let loaded = { src: null, img: null };
  async function image(src) {
    if (loaded.src !== src) {
      const img = new Image();
      img.src = src;
      await img.decode();
      loaded = { src, img };
    }
    return loaded.img;
  }

  const clamp = (u) => Math.min(1, Math.max(0, u));
  /** 0 to 1 over \`d\` seconds from \`a\`, eased. */
  const ramp = (t, a, d = 0.6) => { const u = clamp((t - a) / d); return u * u * (3 - 2 * u); };

  function box(x, y, w, h, r, fill, stroke, width = 2) {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.lineWidth = width; g.strokeStyle = stroke; g.stroke(); }
  }

  function text(s, x, y, size, { color = WHITE, weight = 570, font = "Inter", align = "left" } = {}) {
    g.fillStyle = color;
    g.font = weight + " " + size + "px " + font;
    g.textAlign = align;
    g.letterSpacing = (font === "Inter" ? -size * 0.036 : 0) + "px";
    g.fillText(s, x, y);
    return g.measureText(s).width;
  }

  /** The backdrop every frame has: two glows, one drifting, over a faint chessboard. */
  function backdrop(t) {
    g.fillStyle = "#061314";
    g.fillRect(0, 0, OUT.width, OUT.height);
    for (const [x, y, color] of [[1500 + 240 * Math.sin(t * 0.3), 930, "#135147"], [190, 0, "#1a293d"]]) {
      const glow = g.createRadialGradient(x, y, 0, x, y, 1080);
      glow.addColorStop(0, color);
      glow.addColorStop(1, color + "00");
      g.fillStyle = glow;
      g.fillRect(0, 0, OUT.width, OUT.height);
    }
    g.fillStyle = "#ffffff04";
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++) if ((i + j) % 2) g.fillRect(i * 96, j * 96, 96, 96);
  }

  function logo(x, y, size) {
    g.drawImage(icon, x, y, size, size);
    text("Piccolo", x + size * 1.05, y + size * 0.7, size * 0.56, { weight: 675 });
  }

  /**
   * The opening and closing cards: the claim beside a corner of a chessboard. On the opening one a
   * knight jumps onto its own pawn; on the closing one the square is fine.
   */
  function card(t, closing) {
    g.save();
    g.scale(1.2, 1.2);
    logo(84, 104, 104);
    const [first, second] = closing ? COPY.outro : COPY.intro;
    text(first, 94, 411, 106);
    text(second, 94, 531, 106, { color: MINT });
    text(closing ? COPY.outroNote : COPY.introNote, 100, 656, closing ? 36 : 37, { color: GREY, weight: 460, font: closing ? "Mono" : "Inter" });
    const accent = closing ? MINT : CORAL;
    g.translate(1260, 447);
    g.rotate(-0.11 + 0.03 * ramp(t, 0, 3));
    for (let i = -2; i < 2; i++) for (let j = -2; j < 2; j++) box(i * 119, j * 119, 116, 116, 10, (i + j) % 2 ? "#305855" : "#1c3739");
    const up = ramp(t, 0.35, 0.65), across = ramp(t, 1, 0.48);
    box(-119, -238, 116, 116, 10, accent + "44", accent);
    g.beginPath();
    g.moveTo(58, 58);
    g.lineTo(58, 58 - 238 * up);
    g.lineTo(58 - 119 * across, 58 - 238 * up);
    g.strokeStyle = accent;
    g.lineWidth = 7;
    g.setLineDash([12, 10]);
    g.stroke();
    g.setLineDash([]);
    text("♞", 58, 94, 105, { weight: 400, font: "serif", align: "center" });
    if (closing) text("✓", -61, -149, 83, { color: MINT, weight: 600, align: "center" });
    else text("♟", -61, -145, 102, { weight: 400, font: "serif", align: "center" });
    g.restore();
  }

  /** The bar over the stage: the app's icon, the headline, and which step of the review this is. */
  function heading(title, age, step, steps) {
    g.drawImage(icon, STAGE.x, 46, 68, 68);
    const slide = ramp(age, 0, 0.32);
    g.globalAlpha = slide;
    text(title, STAGE.x + 88, 100 + 12 * (1 - slide), 54, { weight: 600 });
    g.globalAlpha = 1;
    const right = STAGE.x + STAGE.w, width = 44, gap = 8;
    steps.forEach((_, i) => box(right - (steps.length - i) * (width + gap) + gap, 86, width, 7, 3.5, i <= step ? MINT : "#ffffff26"));
    text(steps[step].toUpperCase(), right - steps.length * (width + gap) - 14, 98, 25, { color: MINT, weight: 560, font: "Mono", align: "right" });
  }

  /** The stage: a window with what \`draw\` puts in it. */
  function stage(draw) {
    const { x, y, w, h } = STAGE;
    g.save();
    g.shadowBlur = 60;
    g.shadowColor = "#000a";
    g.shadowOffsetY = 22;
    box(x, y, w, h, 22, PANEL);
    g.restore();
    g.save();
    box(x, y, w, h, 22, PANEL);
    g.clip();
    draw();
    g.restore();
    box(x, y, w, h, 22, null, "#ffffff24", 2);
  }

  /** Claude Code in a terminal: it says it's done, and that the pull request is open. */
  function terminal(t) {
    const { x, y, w } = STAGE;
    g.fillStyle = "#161b22";
    g.fillRect(x, y, w, 62);
    g.fillStyle = "#ffffff14";
    g.fillRect(x, y + 62, w, 2);
    ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) => { g.beginPath(); g.arc(x + 38 + i * 30, y + 31, 9.5, 0, 7); g.fillStyle = color; g.fill(); });
    text("claude — ~/code/chess", x + w / 2, y + 41, 26, { color: GREY, weight: 500, font: "Mono", align: "center" });

    const left = x + 96, size = 56;
    text("✳", left - 4, y + 232, 66, { color: CORAL, weight: 500, font: "serif" });
    text("Claude Code", left + 68, y + 226, 52, { weight: 620 });
    COPY.terminal.forEach((says, i) => {
      const top = y + 390 + i * 124;
      g.globalAlpha = ramp(t, 0.25 + i * 0.7, 0.3);
      g.beginPath();
      g.arc(left + 14, top - 19, 14, 0, 7);
      g.fillStyle = i ? MINT : WHITE;
      g.fill();
      text(says, left + 62, top, size, { color: i ? MINT : WHITE, weight: i ? 560 : 450, font: "Mono" });
    });
    g.globalAlpha = 1;

    // Where the next prompt goes.
    box(x + 48, y + STAGE.h - 136, w - 96, 88, 14, null, "#ffffff2e", 2);
    text(">", x + 80, y + STAGE.h - 76, 44, { color: GREY, weight: 500, font: "Mono" });
  }

  async function draw(scene) {
    backdrop(scene.kind === "outro" ? 40 + scene.t : scene.t);
    if (scene.kind === "intro" || scene.kind === "outro") {
      // The opening card is whole from the first frame, which GitHub shows before the video plays.
      g.globalAlpha = scene.kind === "intro" ? 1 - ramp(scene.t, scene.t + scene.left - 0.3, 0.3) : ramp(scene.t, 0, 0.35);
      card(scene.t, scene.kind === "outro");
      g.globalAlpha = 1;
      return;
    }
    if (scene.kind === "terminal") {
      g.globalAlpha = ramp(scene.t, 0, 0.3);
      heading(COPY.terminalTitle, scene.t, scene.step, scene.steps);
      stage(() => terminal(scene.t));
      g.globalAlpha = 1;
      return;
    }
    const frame = await image(scene.src);
    g.globalAlpha = 1 - ramp(scene.t, scene.t + scene.left - 0.3, 0.3);
    heading(scene.title, scene.titleAge, scene.step, scene.steps);
    stage(() => g.drawImage(frame, STAGE.x, STAGE.y, STAGE.w, STAGE.h));
    g.globalAlpha = 1;
  }

  window.render = async (scene) => {
    await draw(scene);
    return canvas.toDataURL("image/jpeg", 0.96).slice("data:image/jpeg;base64,".length);
  };
</script>`;
}
