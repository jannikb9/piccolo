// Draws the README video's frames from stills of the app (see record.mjs): a page with a canvas
// whose `render(t)` draws the video at `t` seconds. Every frame depends only on `t`, so they can be
// drawn in any order. The story: the logo opens into the backdrop, agents' pull requests fly into
// Piccolo's sidebar, the reviewer comments on a bug, the agent fixes it, and it goes to GitHub.

export const OUT = { width: 1920, height: 1080, fps: 60 };
/** The app's window as the video first shows it, and the narrow one of the review (CSS pixels). */
export const WIDE = { width: 1200, height: 640 };
export const NARROW = { width: 740, height: 596 };
/**
 * The moments of the sidebar's animation there are stills of, in milliseconds: one for each of the
 * video's frames. The row slides in a third of a second, too quick to follow in a video, so that
 * part is slowed down; the tint where it lands plays at about its own pace.
 */
export const MOVE = Array.from({ length: 130 }, (_, i) => (i < 80 ? i * 5 : 400 + (i - 80) * 20));

export function compositorPage(data) {
  return /* html */ `<!doctype html>
<meta charset="utf-8">
<style>@font-face { font-family: Inter; src: url(/inter.woff2); font-weight: 100 900; }</style>
<canvas width="${OUT.width}" height="${OUT.height}"></canvas>
<script>
(${film})(${JSON.stringify({ OUT, WIDE, NARROW, moves: MOVE.length, ...data })});
</script>`;
}

/** Runs in the page. */
function film({ OUT, WIDE, NARROW, moves, stills, places, typed }) {
  const GREEN = "#3fb950", INK = "#0d1117", WHITE = "#f0f6fc", GREY = "#8b949e", SIDEBAR = "#161b22";
  /** The names of the pull requests' cards go around this. */
  const DONE = "Your agents say they’re done.";
  /** The logo's shape, from src-tauri/icons/icon.svg, and a spot in it that's green all around. */
  const BODY = new Path2D("M330 470a210 210 0 1 1 120 190v130a60 60 0 0 1-120 0z");
  const ANTENNAE = new Path2D("M470 300C450 220 410 190 380 150M545 285C545 205 520 170 505 125");
  const PLUS = new Path2D("M500 470h80M540 430v80");
  const SPOT = { x: 395, y: 590 };

  /** Where the windows are shown. */
  const WIDE_AT = { x: 160, y: 182, w: 1600, h: 1600 * (WIDE.height / WIDE.width) };
  const NARROW_AT = { x: 672, y: 72, w: 1162, h: 1162 * (NARROW.height / NARROW.width) };

  // --- The timeline, in seconds -------------------------------------------------------------

  const T = {
    open: 0.9, cards: 1.75, window: 4.3, fly: 4.6, files: 8.55, review: 8.75,
    add: 12.35, type: 12.7, comment: 15.45, request: 17.25, fix: 18.75, scroll: 19.0, reply: 20.0,
    resolve: 21.85, back: 22.35, create: 24.0, created: 24.15, move: 24.5, close: 27.4,
  };
  window.duration = 30.1;
  const TYPE_RATE = 19;

  /** Headlines over the wide window, then beside the narrow one: from, to, lines. */
  const ABOVE = [
    [5.0, 6.75, "Each one opens a local pull request."],
    [6.95, 8.7, "Nothing is pushed until you’ve read it."],
    [22.85, 27.4, "Then create it on GitHub."],
  ];
  const BESIDE = [
    [9.3, 11.35, ["Read it like", "any pull", "request."]],
    [11.55, 16.0, ["Comment on", "the line", "that’s wrong."]],
    [16.2, 18.35, ["Send it back", "to your", "agent."]],
    [18.55, 22.4, ["It fixes the", "code and", "replies."]],
  ];

  /** What the narrow window shows from when on. Changes of the page fade into each other. */
  const SHOWN = [
    [0, "diff"], [11.95, "hover"], [T.add + 0.05, "typed0"],
    ...Array.from({ length: typed }, (_, i) => [T.type + i / TYPE_RATE, "typed" + (i + 1), 0]),
    [T.comment + 0.05, "commented"], [T.request + 0.05, "working"], [T.fix, "fixed", 0.25],
    ...Array.from({ length: 25 }, (_, i) => [T.scroll + i / 42, "scrolled" + (i + 1), 0]),
    [T.reply, "replied", 0.25], [T.resolve + 0.05, "resolved"],
  ];

  const middle = (b, dx = 0.5, dy = 0.5) => ({ x: b.x + b.w * dx, y: b.y + b.h * dy });
  /** The pointer: when it leaves for a place, when it's there. In the coordinates of the window shown. */
  const WIDE_PATH = [
    [7.5, 7.5, { x: 820, y: 700 }],
    [7.7, T.files - 0.12, middle(places.filesTab, 0.5, 0.6)],
  ];
  const line14 = places.line14;
  const NARROW_PATH = [
    [9, 9, { x: 520, y: 640 }],
    [9.7, 10.4, { x: 430, y: 240 }],
    [10.7, 11.85, { x: 300, y: line14.y + 10 }],
    [11.9, T.add - 0.12, middle(places.add)],
    [T.type + typed / TYPE_RATE + 0.05, T.comment - 0.12, middle(places.comment)],
    [16.35, T.request - 0.15, middle(places.request)],
    [17.7, 18.3, { x: 640, y: 330 }],
    [21.15, T.resolve - 0.12, middle(places.resolve)],
  ];
  const CREATE_PATH = [
    [T.back, T.back, { x: 900, y: 470 }],
    [23.05, T.create - 0.15, middle(places.createWide)],
  ];
  const CLICKS = [T.files, T.add, T.comment, T.request, T.resolve, T.create];
  /** The pointer hides while the reviewer types, as macOS's does. */
  const TYPING = [T.type - 0.05, T.type + typed / TYPE_RATE];

  // --- Drawing ------------------------------------------------------------------------------

  const canvas = document.querySelector("canvas");
  const g = canvas.getContext("2d");
  g.imageSmoothingQuality = "high";
  const images = {};
  window.ready = Promise.all([
    document.fonts.load("600 40px Inter"),
    ...Object.entries(stills).map(async ([name, file]) => {
      const img = new Image();
      img.src = "/" + file;
      await img.decode();
      images[name] = img;
    }),
  ]);

  const clamp = (u) => Math.min(1, Math.max(0, u));
  const mix = (a, b, u) => a + (b - a) * u;
  const smooth = (u) => u * u * (3 - 2 * u);
  const inOut = (u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
  const out = (u) => 1 - (1 - u) ** 4;
  /** 0 to 1 over `d` seconds from `a`. */
  const ramp = (t, a, d, ease = smooth) => ease(clamp((t - a) / d));
  /** 1 from `a` to `b`, fading in and out at the ends. */
  const during = (t, a, b, d = 0.25) => Math.min(ramp(t, a, d), 1 - ramp(t, b - d, d));

  function faded(alpha, draw) {
    if (alpha <= 0) return;
    g.save();
    g.globalAlpha *= alpha;
    draw();
    g.restore();
  }

  function text(s, x, y, size, { color = INK, weight = 650, align = "left", spacing = -0.035 } = {}) {
    g.fillStyle = color;
    g.font = weight + " " + size + "px Inter";
    g.textAlign = align;
    g.letterSpacing = spacing * size + "px";
    g.fillText(s, x, y);
  }

  /** A box with the shadow the windows and cards cast, clipped to its corners for `draw`. */
  function panel({ x, y, w, h }, r, fill, draw, lift = 1) {
    g.save();
    g.shadowColor = "rgb(0 0 0 / " + 0.38 * lift + ")";
    g.shadowBlur = 44 * lift;
    g.shadowOffsetY = 16 * lift;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fillStyle = fill;
    g.fill();
    g.restore();
    g.save();
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.clip();
    draw();
    g.restore();
  }

  function mark(details) {
    g.fillStyle = g.strokeStyle = GREEN;
    g.lineCap = "round";
    g.fill(BODY);
    g.lineWidth = 26;
    g.stroke(ANTENNAE);
    for (const [x, y] of [[380, 150], [505, 125]]) {
      g.beginPath();
      g.arc(x, y, 22, 0, 7);
      g.fill();
    }
    g.fillStyle = INK;
    g.beginPath();
    g.arc(540, 470, 105, 0, 7);
    g.fill();
    g.lineWidth = 30;
    faded(details, () => g.stroke(PLUS));
  }

  /** The opening and closing card. `u` is how far the logo has opened into the backdrop, `words` how visible the text is. */
  function card(u, words) {
    g.fillStyle = INK;
    g.fillRect(0, 0, OUT.width, OUT.height);
    const small = 0.54, scale = small * (24 / small) ** u;
    // The spot goes from its place in the logo to the middle of the frame.
    const from = { x: 960 + (SPOT.x - 540) * small, y: 325 + (SPOT.y - 480) * small };
    g.save();
    g.translate(mix(from.x, 960, u), mix(from.y, 540, u));
    g.scale(scale, scale);
    g.translate(-SPOT.x, -SPOT.y);
    mark(1 - clamp(u * 2.5));
    g.restore();
    faded(words, () => {
      text("Piccolo", 960, 700, 168, { color: WHITE, weight: 700, align: "center" });
      text("Local pull requests for your coding agent", 960, 795, 58, { color: WHITE, weight: 560, align: "center", spacing: -0.02 });
      text("Free and open source, for macOS", 960, 875, 40, { color: GREY, weight: 420, align: "center", spacing: -0.01 });
    });
  }

  /** The sidebar's rows of pull requests, first as cards around the headline, then in their places. */
  const WIDE_SCALE = WIDE_AT.w / WIDE.width;
  const CARD_SCALE = 2.36;
  const SPOTS = [[-1, -1], [0, -1], [1, -1], [-1, 1], [0, 1], [1, 1]];
  /** The order the cards land in: not row by row, so they don't all cross. */
  const LANDS = [0, 2, 1, 4, 3, 5];

  function drawCard(t, i, windowY) {
    const row = places.rows[i], [col, side] = SPOTS[i];
    const inAt = T.cards + 0.1 + i * 0.09;
    const u = ramp(t, T.fly + LANDS[i] * 0.09, 0.75, inOut);
    if (u === 1) return;
    const w0 = row.w * CARD_SCALE, h0 = row.h * CARD_SCALE;
    const float = 5 * Math.sin(t * 1.3 + i * 1.7) * ramp(t, inAt, 1);
    const rise = 46 * (1 - ramp(t, inAt, 0.6, out));
    const start = { x: 960 + col * (w0 + 34) - w0 / 2, y: 540 + side * 268 - h0 / 2 + float + rise };
    const end = { x: WIDE_AT.x + row.x * WIDE_SCALE, y: windowY + row.y * WIDE_SCALE };
    const k = mix(CARD_SCALE, WIDE_SCALE, u);
    const at = { x: mix(start.x, end.x, u), y: mix(start.y, end.y, u), w: row.w * k, h: row.h * k };
    faded(ramp(t, inAt, 0.35), () =>
      panel(at, mix(18, 10, u), SIDEBAR, () => g.drawImage(images.wide, row.x * 3, row.y * 3, row.w * 3, row.h * 3, at.x, at.y, at.w, at.h), 1 - 0.9 * u),
    );
  }

  /** The whole window again: Create on GitHub, and the row leaves Local for My pull requests. */
  function moveWindow(at, t) {
    const h = at.w * (WIDE.height / WIDE.width), k = at.w / WIDE.width, { sidebar } = places;
    const u = ramp(t, T.created, 0.2);
    if (u < 1) g.drawImage(images.reviewed, at.x, at.y, at.w, h);
    faded(u, () => g.drawImage(images.onGitHub, at.x, at.y, at.w, h));
    // The sidebar starts a moment later than in the app, once the viewer has seen the click.
    if (t < T.created) return;
    const i = Math.min(moves - 1, Math.max(0, Math.round((t - T.move) * OUT.fps)));
    g.drawImage(images["move" + i], at.x + sidebar.x * k, at.y + sidebar.y * k, sidebar.w * k, sidebar.h * k);
  }

  function wideWindow(at, t) {
    if (t >= T.back) return moveWindow(at, t);
    g.drawImage(images.wide, at.x, at.y, at.w, at.w * (WIDE.height / WIDE.width));
    // A row is empty until its card is there.
    places.rows.forEach((row, i) => {
      if (t >= T.fly + LANDS[i] * 0.09 + 0.75) return;
      const k = at.w / WIDE.width;
      g.fillStyle = SIDEBAR;
      g.fillRect(at.x + row.x * k - 1, at.y + row.y * k - 1, row.w * k + 2, row.h * k + 2);
    });
  }

  function narrowWindow(at, t) {
    const i = SHOWN.findLastIndex(([from]) => from <= t);
    const [from, name, fade = 0.12] = SHOWN[i];
    const h = at.w * (NARROW.height / NARROW.width);
    const u = fade ? ramp(t, from, fade) : 1;
    if (u < 1 && i > 0) g.drawImage(images[SHOWN[i - 1][1]], at.x, at.y, at.w, h);
    faded(u, () => g.drawImage(images[name], at.x, at.y, at.w, h));
    // A glow over the line the agent fixed, as the fix comes into view.
    const glow = during(t, T.scroll + 0.55, T.reply + 0.7, 0.3);
    const k = at.w / NARROW.width, fix = places.fix;
    faded(glow * 0.2, () => {
      g.fillStyle = "#7ee787";
      g.fillRect(at.x + (fix.x - 20) * k, at.y + (fix.y - fix.h) * k, (NARROW.width - 18 - fix.x + 20) * k, fix.h * 2 * k);
    });
  }

  const POINTER = new Path2D("M5.5 3.2v15.9l4.2-4 2.7 6.3 2.6-1.1-2.7-6.2h5.9z");
  /** The pointer on its `path` over a window at `at`, and a ring where it clicks. */
  function pointer(t, path, at, width) {
    const i = path.findLastIndex(([leaves]) => leaves <= t);
    if (i < 1) return;
    const [leaves, there, to] = path[i], from = path[i - 1][2];
    const u = ramp(t, leaves, there - leaves, inOut), arc = Math.sin(Math.PI * u) * 0.07;
    const k = at.w / width;
    const x = at.x + (mix(from.x, to.x, u) - (to.y - from.y) * arc) * k;
    const y = at.y + (mix(from.y, to.y, u) + (to.x - from.x) * arc) * k;
    const click = CLICKS.find((c) => t >= c - 0.1 && t < c + 0.5);
    if (click !== undefined && t >= click) {
      const spread = ramp(t, click, 0.5, out);
      faded(1 - spread, () => {
        g.beginPath();
        g.arc(x, y, 14 + 40 * spread, 0, 7);
        g.lineWidth = 5;
        g.strokeStyle = WHITE;
        g.stroke();
      });
    }
    if (t > TYPING[0] && t < TYPING[1]) return;
    const size = 2.5 * (click === undefined ? 1 : 1 - 0.14 * during(t, click - 0.1, click + 0.16, 0.1));
    g.save();
    g.translate(x, y);
    g.scale(size, size);
    g.translate(-5.5, -3.2);
    g.shadowColor = "rgb(0 0 0 / 0.45)";
    g.shadowBlur = 8;
    g.shadowOffsetY = 3;
    g.fillStyle = "#000";
    g.fill(POINTER);
    g.shadowColor = "transparent";
    g.lineWidth = 1.4;
    g.lineJoin = "round";
    g.strokeStyle = "#fff";
    g.stroke(POINTER);
    g.restore();
  }

  function draw(t) {
    if (t < T.cards - 0.05) return card(ramp(t, T.open, 0.8, (u) => u ** 1.6), 1 - ramp(t, T.open - 0.1, 0.3));
    if (t >= T.close) return card(1 - ramp(t, T.close, 0.85, (u) => 1 - (1 - u) ** 2.2), ramp(t, T.close + 0.65, 0.35));

    g.fillStyle = GREEN;
    g.fillRect(0, 0, OUT.width, OUT.height);
    const leave = ramp(t, T.close - 0.35, 0.33);

    faded(during(t, T.cards, T.window + 0.15, 0.3), () => text(DONE, 960, 540 + 38 + 20 * (1 - ramp(t, T.cards, 0.5, out)), 112, { align: "center", weight: 700 }));
    for (const [from, to, line] of ABOVE) faded(during(t, from, to), () => text(line, WIDE_AT.x, 128 + 16 * (1 - ramp(t, from, 0.4, out)), 74, { weight: 700 }));
    for (const [from, to, lines] of BESIDE) {
      faded(during(t, from, to) * (1 - leave), () =>
        lines.forEach((line, i) => text(line, 86, 446 + i * 100 + 18 * (1 - ramp(t, from + i * 0.05, 0.45, out)), 88, { weight: 700 })),
      );
    }

    if (t >= T.window) {
      // The wide window rises, turns into the narrow one for the review, and back.
      const windowY = mix(OUT.height + 60, WIDE_AT.y, ramp(t, T.window, 0.8, out));
      const u = ramp(t, T.review, 0.7, inOut) * (1 - ramp(t, T.back, 0.7, inOut));
      const at = { x: mix(WIDE_AT.x, NARROW_AT.x, u), y: mix(windowY, NARROW_AT.y, u) + 40 * leave, w: mix(WIDE_AT.w, NARROW_AT.w, u), h: mix(WIDE_AT.h, NARROW_AT.h, u) };
      faded(1 - leave, () =>
        panel(at, 22, INK, () => {
          if (u < 1) wideWindow(at, t);
          faded(ramp(u, 0.12, 0.3), () => narrowWindow(at, t));
          if (u < 0.5) faded(1 - 2 * u, () => pointer(t, t < T.back ? WIDE_PATH : CREATE_PATH, at, WIDE.width));
          else if (u === 1) pointer(t, NARROW_PATH, at, NARROW.width);
        }),
      );
    }
    if (t < T.fly + 1.5) {
      const windowY = mix(OUT.height + 60, WIDE_AT.y, ramp(t, T.window, 0.8, out));
      for (let i = SPOTS.length - 1; i >= 0; i--) drawCard(t, i, windowY);
    }
  }

  window.render = (t) => {
    draw(t);
    return canvas.toDataURL("image/jpeg", 0.96).slice("data:image/jpeg;base64,".length);
  };
}
