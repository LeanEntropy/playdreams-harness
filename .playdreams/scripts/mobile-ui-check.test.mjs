import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { checkAspects, checkSpec, flatten, main as runMain } from "./mobile-ui-check.mjs";
import {
  classifyAspect,
  contrastRatio,
  parseHex,
  pngSize,
  unsafeRects,
  worstScale,
} from "./mobile-ui-metrics.mjs";
import { encodePng } from "./png-codec.mjs";

const VP = { width: 720, height: 1280 };
const spec = (elements, extra = {}) => ({
  screen: "s",
  viewport: VP,
  palette: { ink: "#1c1b19", cream: "#fff8e7" },
  typography: { body: { size: 32 }, tiny: { size: 18 } },
  styles: {
    btn: { bg_color: "#9d6232", font_color: "#fff8e7" },
    grey: { bg_color: "#777777", font_color: "#888888" },
  },
  elements,
  ...extra,
});
const at = (x, y) => ({ preset: "top_left", offset_x: x, offset_y: y });
const button = (id, x, y, w, h, more = {}) => ({
  id,
  node_type: "Button",
  text: id,
  font_key: "body",
  style: "btn",
  anchor: at(x, y),
  min_size: [w, h],
  ...more,
});
const findings = (r, check) => r.findings.filter((f) => f.check === check);

// ── metrics ─────────────────────────────────────────────────────────────────────────────────
test("worst-case scale: a 720x1280 portrait canvas is 0.5 pt per unit on a 360 dp phone", () => {
  assert.equal(worstScale(VP).scale, 0.5);
  // a 9:19.5 design is height-bound on the 16:9 phone — smaller than its width ratio
  const tall = worstScale({ width: 1170, height: 2532 });
  assert.ok(Math.abs(tall.scale - 640 / 2532) < 1e-9);
  assert.equal(tall.device, "360x640 (16:9)");
  // landscape swaps the phone
  assert.equal(worstScale({ width: 1280, height: 720 }).scale, 0.5);
});

test("contrast follows WCAG: black on white is 21:1, equal colours 1:1, translucent bg unknown", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 1e-9);
  assert.equal(contrastRatio("#777777", "#777777"), 1);
  assert.equal(contrastRatio("#000", "#ffffff80"), null);
  assert.equal(parseHex("#12345"), null);
  // a translucent foreground is composited onto the bg first
  assert.ok(contrastRatio("#00000000", "#ffffff") < 1.0001);
});

test("unsafe bands convert points to design units at the given scale", () => {
  const bands = unsafeRects(VP, 0.5);
  assert.deepEqual(
    bands.map((b) => [b.edge, b.rect.y, b.rect.h]),
    [
      ["top", 0, 136],
      ["bottom", 1184, 96],
    ],
  );
  assert.deepEqual(
    unsafeRects({ width: 1280, height: 720 }, 0.5).map((b) => b.edge),
    ["top", "bottom", "left", "right"],
  );
});

test("aspect classes: the run-capture matrix windows classify to their rows", () => {
  const rows = [
    [377, 880, "9x21"],
    [406, 880, "9x19.5"],
    [495, 880, "9x16"],
    [587, 880, "2x3"],
    [660, 880, "3x4"],
    [1080, 2400, "9x20"],
    [880, 660, "3x4"],
  ];
  for (const [width, height, want] of rows) assert.equal(classifyAspect({ width, height }), want);
  assert.equal(classifyAspect({ width: 1000, height: 1000 }), null);
});

// ── spec checks ─────────────────────────────────────────────────────────────────────────────
test("flatten resolves anchor points against the parent and inherits the background", () => {
  const items = flatten(
    spec([
      {
        id: "bar",
        node_type: "PanelContainer",
        style: "btn",
        anchor: { preset: "bottom_left", offset_x: 0, offset_y: -300 },
        min_size: [720, 300],
        children: [
          { id: "lbl", node_type: "Label", text: "Hi", anchor: at(10, 20), min_size: [100, 40] },
        ],
      },
    ]),
  );
  assert.deepEqual(items[0].rect, { x: 0, y: 980, w: 720, h: 300 });
  assert.deepEqual(items[1].rect, { x: 10, y: 1000, w: 100, h: 40 });
  assert.equal(items[1].bg, "#9d6232");
});

test("touch: 80 units (40 pt) fails, 92 units (46 pt) warns, 120 units passes", () => {
  const r = checkSpec(
    spec([
      button("a", 100, 300, 300, 80),
      button("b", 100, 500, 300, 92),
      button("c", 100, 700, 300, 120),
    ]),
  );
  assert.equal(r.status, "fail");
  assert.deepEqual(
    findings(r, "touch").map((f) => [f.id, f.level]),
    [
      ["a", "fail"],
      ["b", "warn"],
    ],
  );
});

test("spacing: overlapping targets fail, targets 10 units (5 pt) apart warn", () => {
  const r = checkSpec(
    spec([
      button("a", 100, 300, 200, 120),
      button("b", 250, 300, 200, 120),
      button("c", 100, 430, 200, 120),
    ]),
  );
  const s = findings(r, "spacing").map((f) => [f.id, f.level]);
  assert.deepEqual(s, [
    ["a+b", "fail"],
    ["a+c", "warn"],
    ["b+c", "warn"],
  ]);
});

test("text: 18 units (9 pt) fails, 24 units (12 pt) warns; contrast fails grey on grey", () => {
  const r = checkSpec(
    spec(
      [
        {
          id: "t1",
          node_type: "Label",
          text: "x",
          font_key: "tiny",
          anchor: at(100, 300),
          min_size: [200, 40],
        },
        {
          id: "t2",
          node_type: "Label",
          text: "y",
          font_size: 24,
          anchor: at(100, 400),
          min_size: [200, 40],
        },
        button("g", 100, 600, 300, 120, { style: "grey" }),
      ],
      {},
    ),
  );
  assert.deepEqual(
    findings(r, "text").map((f) => [f.id, f.level]),
    [
      ["t1", "fail"],
      ["t2", "warn"],
    ],
  );
  assert.deepEqual(
    findings(r, "contrast").map((f) => f.id),
    ["g"],
  );
});

test("safe: a button in the top 136 units fails, unless the screen has a safe-area root", () => {
  const s = spec([button("settings", 600, 20, 100, 100)]);
  assert.deepEqual(
    findings(checkSpec(s), "safe").map((f) => f.id),
    ["settings"],
  );
  assert.equal(checkSpec(s, { safeAreaRoot: true }).status, "pass");
});

test("the emit fixture passes with warnings; a spec with nothing measurable is unverifiable", () => {
  const r = checkSpec(
    spec([
      { id: "bg", node_type: "TextureRect", anchor_preset: "full_rect" },
      button("play", 210, 1086, 300, 92),
    ]),
  );
  assert.equal(r.status, "pass");
  assert.ok(r.findings.every((f) => f.level === "warn"));
  assert.equal(checkSpec(spec([{ id: "bg", node_type: "TextureRect" }])).status, "unverifiable");
  assert.equal(checkSpec({ elements: [] }).status, "unverifiable");
});

test("sem_node wins over node_type: a web div resolved from a button is a touch target", () => {
  const r = checkSpec(
    spec([
      { id: "w", node_type: "div", sem_node: "button", anchor: at(100, 300), min_size: [60, 60] },
    ]),
  );
  assert.equal(findings(r, "touch")[0].level, "fail");
});

test("aspects: missing classes fail, full coverage passes, no captures is unverifiable", () => {
  const caps = [
    { path: "a", width: 495, height: 880 },
    { path: "b", width: 660, height: 880 },
  ];
  const r = checkAspects(caps);
  assert.equal(r.status, "fail");
  assert.deepEqual(r.missing, ["9x21", "9x19.5", "2x3"]);
  assert.equal(checkAspects(caps, ["9x16", "3x4"]).status, "pass");
  assert.equal(checkAspects([]).status, "unverifiable");
  assert.equal(checkAspects(caps, ["5x7"]).status, "unverifiable");
});

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────
test("CLI: exit codes for pass, fail, absent, and PNG aspect reading", () => {
  const dir = makeTempDir("mobile-ui-");
  const good = join(dir, "good.json");
  const bad = join(dir, "bad.json");
  writeFileSync(good, JSON.stringify(spec([button("play", 210, 900, 300, 120)])));
  writeFileSync(bad, JSON.stringify(spec([button("x", 210, 900, 40, 40)])));
  mkdirSync(join(dir, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(
    join(dir, ".playdreams", "var", "state", "scope-state.json"),
    JSON.stringify({ targets: ["android"], engine: { engine: "godot" } }),
  );
  const quiet = () => {};
  const main = (argv, log) => runMain([...argv, "--project", dir], log);
  assert.equal(main(["spec", good], quiet), 0);
  assert.equal(main(["spec", good, bad], quiet), 1);
  assert.equal(main(["spec", join(dir, "nope.json")], quiet), 3);
  assert.equal(runMain(["spec"], quiet), 2);

  const png = (name, width, height) => {
    const p = join(dir, name);
    writeFileSync(p, encodePng({ width, height, data: Buffer.alloc(width * height * 4) }));
    return p;
  };
  const a = png("a.png", 18, 32);
  const b = png("b.png", 30, 40);
  assert.deepEqual(pngSize(a), { width: 18, height: 32 });
  assert.equal(main(["aspects", a, b, "--require", "9x16,3x4"], quiet), 0);
  assert.equal(main(["aspects", a, b], quiet), 1);
  const lines = [];
  main(["aspects", a, "--require", "9x16", "--json"], (l) => lines.push(l));
  assert.deepEqual(JSON.parse(lines[0]).covered, { "9x16": [a] });
});
