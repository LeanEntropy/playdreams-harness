// Text-over-image contrast on synthetic captures: flat, gradient and noisy backgrounds, plus every
// fail-closed path (no sidecar, unreadable PNG, a sidecar of another picture, a colour not on screen).
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { main } from "./mobile-ui-check.mjs";
import { checkCapture } from "./mobile-ui-contrast.mjs";
import { encodePng } from "./png-codec.mjs";

const dir = makeTempDir("mui-contrast-");
after(() => rmSync(dir, { recursive: true, force: true }));

const W = 360; // 360x640 maps 1 image px to 1 pt on the worst-case phone
const H = 640;
const TEXT = { x: 40, y: 100, w: 200, h: 40 };

let seed = 7;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

/** bg(x,y) -> [r,g,b]; glyph stems of `fg` (3 px on, 5 px off) fill the text rect's middle rows. */
function capture(
  name,
  bg,
  fg,
  { rect = TEXT, nodes = null, image = { w: W, h: H }, extra = {} } = {},
) {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const inGlyph =
        fg &&
        x >= rect.x + 4 &&
        x < rect.x + rect.w - 4 &&
        y >= rect.y + 8 &&
        y < rect.y + rect.h - 8 &&
        (x - rect.x) % 8 < 3;
      const c = inGlyph ? fg : bg(x, y);
      data.set([c[0], c[1], c[2], 255], (y * W + x) * 4);
    }
  const png = join(dir, `${name}.png`);
  writeFileSync(png, encodePng({ width: W, height: H, data }));
  const hex = fg ? `#${fg.map((v) => v.toString(16).padStart(2, "0")).join("")}ff` : "#ffffffff";
  const sidecar = {
    schemaVersion: 1,
    space: "image",
    image,
    nodes: nodes ?? [
      {
        name: "Title",
        path: "/root/Main/Title",
        visible: true,
        rect,
        text: "Play",
        fontPx: 16,
        textColor: hex,
      },
    ],
    ...extra,
  };
  writeFileSync(join(dir, `${name}.rects.json`), JSON.stringify(sidecar));
  return png;
}

const WHITE = [255, 255, 255];
const flat = (v) => () => [v, v, v];

test("flat: white text on near-black passes, with the ratio measured off real pixels", () => {
  const r = checkCapture(capture("flat-dark", flat(32), WHITE));
  assert.equal(r.status, "pass");
  assert.equal(r.findings[0].sample, "inside");
  assert.ok(r.findings[0].ratio > 15, `ratio ${r.findings[0].ratio}`);
});

test("flat: grey on a near-identical grey fails — the ring fallback still measures it", () => {
  const r = checkCapture(capture("flat-low", flat(0x77), [0x88, 0x88, 0x88]));
  assert.equal(r.status, "fail");
  assert.equal(r.findings[0].sample, "ring");
  assert.ok(r.findings[0].ratio < 1.5);
});

test("gradient: a black-to-white gradient fails on its bright end (low percentile, not the mean)", () => {
  const r = checkCapture(
    capture(
      "grad-full",
      (x) => [((x / W) * 255) | 0, ((x / W) * 255) | 0, ((x / W) * 255) | 0],
      WHITE,
      { rect: { x: 0, y: 100, w: 360, h: 40 } },
    ),
  );
  assert.equal(r.status, "fail");
  const f = r.findings[0];
  // Background within TEXT_TOL of the text colour is masked as glyph, so p5 bottoms out near 1.6:1
  // rather than 1:1 — still far below 4.5:1.
  assert.ok(f.median > 2 && f.ratio < 2, `p5 ${f.ratio}, median ${f.median}`);
});

test("gradient: a dark-only gradient passes", () => {
  const r = checkCapture(
    capture("grad-dark", (x) => [((x / W) * 64) | 0, 0, ((x / W) * 64) | 0], WHITE),
  );
  assert.equal(r.status, "pass");
});

test("noisy image: white text over full-range noise fails; over dark noise it passes", () => {
  const loud = checkCapture(
    capture(
      "noise-loud",
      () => [rand() * 256, rand() * 256, rand() * 256].map((v) => v | 0),
      WHITE,
    ),
  );
  assert.equal(loud.status, "fail");
  const quiet = checkCapture(
    capture("noise-dark", () => [rand() * 50, rand() * 50, rand() * 50].map((v) => v | 0), WHITE),
  );
  assert.equal(quiet.status, "pass");
});

test("an outlined label below threshold is a WARN naming the outline, not a fail", () => {
  const rect = TEXT;
  const node = {
    name: "T",
    path: "T",
    visible: true,
    rect,
    text: "Hi",
    fontPx: 16,
    textColor: "#ffffffff",
    outlinePx: 2,
    outlineColor: "#000000ff",
  };
  const r = checkCapture(
    capture(
      "noise-outline",
      () => [rand() * 256, rand() * 256, rand() * 256].map((v) => v | 0),
      WHITE,
      { nodes: [node] },
    ),
  );
  assert.equal(r.findings[0].level, "warn");
  assert.equal(r.findings[0].reliesOn, "outline");
  assert.equal(r.status, "pass");
});

test("large text gets 3:1: white on mid-grey (3.95:1) passes at 30 pt and fails at 16 pt", () => {
  const big = {
    name: "B",
    path: "B",
    visible: true,
    rect: TEXT,
    text: "BIG",
    fontPx: 30,
    textColor: "#ffffffff",
  };
  assert.equal(
    checkCapture(capture("grey-big", flat(0x80), WHITE, { nodes: [big] })).status,
    "pass",
  );
  assert.equal(checkCapture(capture("grey-small", flat(0x80), WHITE)).status, "fail");
});

test("UNVERIFIABLE: the dumped colour is nowhere in the rect (shader/gradient text, wrong frame)", () => {
  const node = {
    name: "T",
    path: "T",
    visible: true,
    rect: TEXT,
    text: "x",
    fontPx: 16,
    textColor: "#ff0000ff",
  };
  const r = checkCapture(capture("wrong-colour", flat(20), WHITE, { nodes: [node] }));
  assert.equal(r.status, "unverifiable");
  assert.match(r.findings[0].why, /not the dumped text colour|is the dumped text colour/);
});

test("UNVERIFIABLE: no sidecar, a sidecar of another picture, an unreadable PNG, no visible text", () => {
  const png = capture("nosidecar", flat(20), WHITE);
  rmSync(join(dir, "nosidecar.rects.json"));
  assert.equal(checkCapture(png).status, "unverifiable");
  assert.equal(
    checkCapture(capture("other-pic", flat(20), WHITE, { image: { w: 720, h: 1280 } })).status,
    "unverifiable",
  );
  const bad = join(dir, "bad.png");
  writeFileSync(bad, "not a png");
  writeFileSync(
    join(dir, "bad.rects.json"),
    JSON.stringify({ space: "image", image: { w: 1, h: 1 }, nodes: [] }),
  );
  assert.match(checkCapture(bad).why, /unreadable PNG/);
  const hidden = { name: "T", path: "T", visible: false, rect: TEXT, text: "x", textColor: "#fff" };
  assert.equal(
    checkCapture(capture("hidden", flat(20), WHITE, { nodes: [hidden] })).status,
    "unverifiable",
  );
});

test("UNMEASURED is listed by element and reason: a shader-coloured label, canvases, a truncated dump", () => {
  const good = {
    name: "Ok",
    path: "/root/Ok",
    visible: true,
    rect: TEXT,
    text: "Play",
    fontPx: 16,
    textColor: "#ffffffff",
  };
  const shader = {
    ...good,
    name: "Glow",
    path: "/root/Glow",
    text: "Glow",
    textColor: "#ff0000ff",
  };
  const r = checkCapture(
    capture("mixed", flat(20), WHITE, {
      nodes: [good, shader],
      extra: { canvases: 2, canvasText: "not-dumped", truncated: true },
    }),
  );
  assert.equal(r.status, "unverifiable", "any unmeasured text element keeps the verdict strict");
  assert.equal(r.measured, 1);
  assert.deepEqual(
    r.unmeasured.map((u) => u.id),
    ["/root/Glow", "canvas x2", "dump-truncated"],
  );
  assert.match(r.unmeasured[0].why, /shader, gradient or texture/);
  assert.match(r.unmeasured[1].why, /drawn into a canvas/);
  assert.match(r.why, /3 unmeasured: \/root\/Glow, canvas x2, dump-truncated/);
  // A web page with no canvas and every text measured stays a pass, with nothing unmeasured.
  const clean = checkCapture(
    capture("dom-only", flat(20), WHITE, { extra: { canvases: 0, canvasText: "not-dumped" } }),
  );
  assert.equal(clean.status, "pass");
  assert.deepEqual(clean.unmeasured, []);
});

test("CLI: `capture` mode exits 0 pass / 1 fail / 2 unverifiable, never a pass without a sidecar", () => {
  const quiet = () => {};
  const project = join(dir, "proj");
  mkdirSync(join(project, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(
    join(project, ".playdreams", "var", "state", "scope-state.json"),
    JSON.stringify({ targets: ["android"], engine: { engine: "godot" } }),
  );
  const run = (args, log = quiet) => main([...args, "--project", project], log);
  assert.equal(run(["capture", capture("cli-pass", flat(20), WHITE)]), 0);
  assert.equal(run(["capture", capture("cli-fail", flat(0x80), WHITE)]), 1);
  const png = capture("cli-none", flat(20), WHITE);
  rmSync(join(dir, "cli-none.rects.json"));
  const out = [];
  assert.equal(
    run(["capture", png], (l) => out.push(l)),
    2,
  );
  assert.match(out.join("\n"), /no element-rects sidecar/);
  const listed = [];
  run(
    [
      "capture",
      capture("cli-canvas", flat(20), WHITE, { extra: { canvases: 1, canvasText: "not-dumped" } }),
    ],
    (l) => listed.push(l),
  );
  assert.match(listed.join("\n"), /\[\?\] contrast canvas x1: 1 canvas\(es\) on screen/);
});
