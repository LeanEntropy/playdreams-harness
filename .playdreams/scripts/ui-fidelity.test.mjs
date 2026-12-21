import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  COMPARISONS,
  comparisonProblems,
  DEFAULT_TOLERANCE_PX,
  elementInventory,
  MEASUREMENTS,
  sceneNodes,
  uiFidelityVerdict,
  uiFidelityWork,
} from "./ui-fidelity.mjs";

const CLI = fileURLToPath(new URL("./ui-fidelity.mjs", import.meta.url));

// A real project on disk. Every derivation reads design documents, a measurement ledger, an engine
// tree and now the CAPTURE FILES THEMSELVES, so mocking the filesystem away would test something
// other than what runs.
const SCREENS = [
  "| # | Screen / popup | Kind | Status |",
  "|---|---|---|---|",
  "| S1 | **Home** | full screen | `[observed]` |",
  "| P1 | **More Lives!** | modal card over Home | `[observed]` |",
  "| X1 | **Ticket booth** | Home prop, possibly a screen | `[unknown]` |",
  "",
  "## Screen detail",
  "",
  "### S1 — Home `[observed]`",
  "",
  "| Element | Position | Behaviour |",
  "|---|---|---|",
  "| **Coin badge** | top-left | coin glyph + balance |",
  "| **Play button** | centre | opens the level card |",
  "| `booth` prop `[unknown]` | left edge | never established to be on screen |",
  "",
  "### P1 — More Lives! `[observed]`",
  "",
  "| Element | Exact on-screen text | Notes |",
  "|---|---|---|",
  "| Title bar | **`More Lives!`** | blue pill |",
  "| Refill button | green | soft-currency refill |",
  "",
  "## Layout notes",
  "",
  "| Element | x range | y range |",
  "|---|---|---|",
  "| Estimate that belongs to no screen | 0.1 | 0.2 |",
].join("\n");

const cite = {
  clip: "clip-05",
  frame: "f_00232.png",
  extraction: "clip-05@native/59.366fps/1170x2532",
  fps: 59.366,
};
const SRC = { w: 1170, h: 2532 };

const ui = (over = {}) => ({
  id: "M-001",
  kind: "ui-element",
  what: "Coin badge box on Home",
  screen: "S1",
  element: "Coin badge",
  role: "icon",
  box: { x: 140, y: 170, w: 330, h: 92 },
  resolution: `${SRC.w}x${SRC.h}`,
  citation: cite,
  evidenceImage: "e.png",
  ...over,
});

// Every element the fixture flowchart names, measured — one record each.
const FULL_LEDGER = {
  schemaVersion: 1,
  measurements: [
    ui(),
    ui({
      id: "M-002",
      what: "Play button box on Home",
      element: "Play button",
      role: "button",
      box: { x: 292, y: 1470, w: 586, h: 118 },
    }),
    ui({
      id: "M-003",
      what: "Title bar box on the More Lives! popup",
      screen: "P1",
      element: "Title bar",
      role: "label",
      box: { x: 70, y: 354, w: 1030, h: 140 },
    }),
    ui({
      id: "M-004",
      what: "Refill button box on the More Lives! popup",
      screen: "P1",
      element: "Refill button",
      role: "button",
      box: { x: 292, y: 1470, w: 586, h: 118 },
    }),
  ],
};
const boxOf = (ledger, id) =>
  ledger.measurements.find((m) => m.id === id)?.box ?? { x: 0, y: 0, w: 1, h: 1 };

// A comparison is DERIVED ALL THE WAY DOWN: the rendered rect is READ from the capture-time
// node-rect dump, and deltaPx/worstPx are computed from it. Nothing here is a number an author
// types, which is the point — `deltaPx`/`worstPx` are optional restatements, checked if present.
//
// The fixtures still AUTHOR a delta, because a test has to be able to say "this element is 31 px
// out". They express it the way the production path does: by placing the node's rect in the DUMP.
// `project()` writes the dump from the comparisons below.
const CAPTURE = "screenshots/x.png";
const RECTS = "screenshots/x.rects.json";
const cmp = (measurement, over = {}, ledger = FULL_LEDGER) => {
  const { deltaPx = { x: 1, y: 2, w: 0, h: -1 }, rectOverride, ...rest } = over;
  const b = boxOf(ledger, measurement);
  return {
    measurement,
    capture: CAPTURE,
    captureResolution: `${SRC.w}x${SRC.h}`,
    renderedFrom: RECTS,
    node: `N-${measurement}`,
    // Not part of the record — `project()` reads it to build the dump, then drops it.
    _rect: rectOverride ?? {
      x: b.x + deltaPx.x,
      y: b.y + deltaPx.y,
      w: b.w + deltaPx.w,
      h: b.h + deltaPx.h,
    },
    ...rest,
  };
};

/** The dump a set of comparisons implies: one visible node per record, at the rect it asks for. */
const rectsFor = (comparisons, dim = SRC) => ({
  schemaVersion: 1,
  label: "x",
  space: "image",
  image: { w: dim.w, h: dim.h },
  viewport: { w: dim.w, h: dim.h },
  nodes: (comparisons?.comparisons ?? [])
    .filter((c) => c._rect)
    .map((c) => ({
      name: c.node,
      path: `Root/${c.node}`,
      class: "Control",
      visible: true,
      rect: c._rect,
    })),
});

const strip = (doc) =>
  doc == null ? doc : { ...doc, comparisons: (doc.comparisons ?? []).map(({ _rect, ...c }) => c) };

const FULL_COMPARISONS = {
  schemaVersion: 1,
  comparisons: ["M-001", "M-002", "M-003", "M-004"].map((id) => cmp(id)),
};

// A DECOMPOSED tree: one scene per screen, one node per named element. Every `[node …]` line
// declares a type or a parent, because a line that declares neither is not a node declaration.
const DECOMPOSED = {
  "screens/home.tscn": [
    '[node name="Home" type="Control"]',
    '[node name="Background" type="TextureRect" parent="."]',
    '[node name="CoinBadge" type="Control" parent="."]',
    '[node name="PlayButton" type="Button" parent="."]',
  ].join("\n"),
  "popups/more_lives.tscn": [
    '[node name="MoreLives" type="Control"]',
    '[node name="Backdrop" type="ColorRect" parent="."]',
    '[node name="TitleBar" type="Label" parent="."]',
    '[node name="RefillButton" type="Button" parent="."]',
  ].join("\n"),
};

// THE ENGINE-PROJECT MARKER IS WRITTEN BY `project()`, NOT BY A FILE FIXTURE. It used to ride along
// inside DECOMPOSED, so every test that passed its own `files` silently dropped the engine project
// too — which is why the test NAMED "no engine project is the VIOLATION" was passing `files: {}`
// and testing "no scenes" instead. `marker: false` is now the only way to remove it, and it is
// what that test asserts.
const MARKERS = {
  godot: { "project.godot": "config_version=5\n" },
  unity: { "ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.0.1f1\n" },
  web: { "package.json": JSON.stringify({ dependencies: { phaser: "3" } }) },
};

/** A byte-correct PNG header at the given dimensions — the capture files the ledger must open. */
function pngBytes(w, h) {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 6;
  return b;
}

function project({
  engine = "godot",
  gameDir = "Game",
  screens = SCREENS,
  files = DECOMPOSED,
  ledger = FULL_LEDGER,
  comparisons = FULL_COMPARISONS,
  marker = true,
  captures = { [CAPTURE]: SRC },
  // The node-rect dump. Defaults to the one the comparisons imply; pass it explicitly to test a
  // dump that is missing, malformed, of the wrong picture, or carrying a hidden/duplicate node.
  rects = undefined,
  extraDocs = {},
} = {}) {
  const root = makeTempDir("ui-fidelity-");
  const put = (rel, body) => {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(
      join(root, rel),
      typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    );
  };
  put(".playdreams/config.json", JSON.stringify({ engine, gameDir }));
  if (screens !== null) put("docs/screens-flowchart.md", screens);
  for (const [rel, body] of Object.entries(extraDocs)) put(join("docs", rel), body);
  if (ledger !== null) put(MEASUREMENTS, ledger);
  if (comparisons !== null) put(COMPARISONS, strip(comparisons));
  const dump = rects === undefined ? rectsFor(comparisons) : rects;
  if (dump !== null) put(RECTS, dump);
  for (const [rel, dim] of Object.entries(captures ?? {})) put(rel, pngBytes(dim.w, dim.h));
  const tree = { ...(marker ? MARKERS[engine] : {}), ...(files ?? {}) };
  for (const [rel, body] of Object.entries(tree)) put(join(gameDir, rel), body);
  return root;
}

const v = (root, opts = {}) => uiFidelityVerdict({ root, ...opts });
const byId = (verdict, id) => verdict.concepts.find((c) => c.concept === id);

// ── the property the whole file exists for ──────────────────────────────────
test("PASSES: a decomposed, measured, compared tree satisfies every screen", () => {
  const r = v(project());
  assert.equal(r.ok, true, JSON.stringify(r.violations, null, 2));
  assert.equal(byId(r, "engineProject").status, "satisfied");
  assert.equal(byId(r, "screen:S1 Home").status, "satisfied");
  assert.equal(byId(r, "popup:P1 More Lives!").status, "satisfied");
  assert.deepEqual(uiFidelityWork(r), [], "a compliant tree owes nothing");
  // The recall source is reported as a first-class number, not left silent.
  assert.deepEqual(r.counts.elementTables, { with: 2, of: 2 });
});

// ── THE ONE-TO-ONE RULE: the defect that needs no adversarial intent ─────────
// One measurement `element: "badge"` and one node `Badge` satisfied BOTH `Coin badge` and
// `Lives badge`, and the report read "decomposed into 2 individually addressable element(s)".
// Nobody had to lie. Generic naming was enough.
test("FIRES: ONE measurement may not satisfy TWO elements, and the violation names both", () => {
  const screens = SCREENS.replace(
    "| **Play button** | centre | opens the level card |",
    "| **Lives badge** | top-right | hearts + count |",
  );
  const ledger = {
    schemaVersion: 1,
    measurements: [
      ui({ id: "M-001", what: "badge box on Home", element: "badge" }),
      ...FULL_LEDGER.measurements.slice(2),
    ],
  };
  const c = byId(
    v(
      project({
        screens,
        ledger,
        comparisons: { schemaVersion: 1, comparisons: [cmp("M-003"), cmp("M-004")] },
      }),
    ),
    "screen:S1 Home",
  );
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "decomposition");
  assert.equal(c.priority, 1);
  assert.match(
    c.missing.join("\n"),
    /Lives badge: the only measurement matching it \(M-001\) is already the measurement for "Coin badge"/,
  );
  assert.match(c.missing.join("\n"), /ONE MEASUREMENT CANNOT SATISFY TWO ELEMENTS/);
  assert.match(c.why, /false statement of fact/);
});

test("FIRES: ONE node may not satisfy TWO elements", () => {
  const screens = SCREENS.replace(
    "| **Play button** | centre | opens the level card |",
    "| **Lives badge** | top-right | hearts + count |",
  );
  const ledger = {
    schemaVersion: 1,
    measurements: [
      ui(),
      ui({
        id: "M-002",
        what: "Lives badge box on Home",
        element: "Lives badge",
        box: { x: 700, y: 170, w: 330, h: 92 },
      }),
      ...FULL_LEDGER.measurements.slice(2),
    ],
  };
  const files = {
    ...DECOMPOSED,
    "screens/home.tscn": [
      '[node name="Home" type="Control"]',
      '[node name="Background" type="TextureRect" parent="."]',
      '[node name="Badge" type="Control" parent="."]',
    ].join("\n"),
  };
  const c = byId(v(project({ screens, ledger, files })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "separability");
  assert.match(
    c.missing.join("\n"),
    /the only node matching it \(Badge\) is already the node for "Coin badge"/,
  );
  assert.match(c.missing.join("\n"), /ONE NODE CANNOT BE TWO ELEMENTS/);
});

// ── THE SCRAPE: text that is not a declaration is not a node ────────────────
test("FIRES: comments, string values and dead declarations are NOT addressable nodes", () => {
  const files = {
    ...DECOMPOSED,
    "screens/home.tscn": [
      '[node name="Home" type="Control"]',
      '; [node name="CoinBadge" type="Control" parent="."]   <- a comment, not a node',
      'text = "[node name=\\"PlayButton\\" type=\\"Button\\"]"',
      '[node name="Background"]',
    ].join("\n"),
  };
  const c = byId(v(project({ files })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "separability");
  assert.match(c.why, /1 addressable node\(s\) while the design names 2 element\(s\)/);
});

test("an INSTANCED sub-scene is a node — the best decomposition must not be refused", () => {
  const files = {
    ...DECOMPOSED,
    "screens/home.tscn": [
      "[gd_scene load_steps=3 format=3]",
      '[ext_resource type="PackedScene" path="res://widgets/coin_badge.tscn" id="1_a"]',
      '[node name="Home" type="Control"]',
      '[node name="Background" type="TextureRect" parent="."]',
      '[node name="CoinBadge" parent="." instance=ExtResource("1_a")]',
      '[node name="PlayButton" type="Button" parent="."]',
    ].join("\n"),
  };
  assert.equal(byId(v(project({ files })), "screen:S1 Home").status, "satisfied");
});

test('`node: ""` is ABSENT, not a wildcard that matches every node in the scene', () => {
  // An empty node used to match everything (`norm("")` is `""`), so the one field naming which node
  // an element IS became a way to address the whole scene. It is now refused by the ledger itself.
  const ledger = {
    schemaVersion: 1,
    measurements: [ui({ node: "" }), ...FULL_LEDGER.measurements.slice(1)],
  };
  const c = byId(v(project({ ledger })), "measurementLedger");
  assert.match(c.why, /does not validate/);
  assert.match(c.why, /wildcard that matches every node/);
});

// ── THE TRAP: the flat screenshot ───────────────────────────────────────────
test("FIRES: a screen that is ONE FLAT IMAGE fails priority 1, however well it matches", () => {
  const flat = { ...DECOMPOSED, "screens/home.tscn": '[node name="Home" type="TextureRect"]' };
  const r = v(project({ files: flat }));
  const c = byId(r, "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "separability");
  assert.equal(c.priority, 1);
  assert.match(c.why, /1 addressable node\(s\) while the design names 2 element\(s\)/);
  assert.match(c.why, /FLAT SCREENSHOT PASTED AS A BACKGROUND/);
  // …and the comparison records still say every delta is within tolerance. Resemblance did not
  // save it, which is the entire point.
  assert.equal(byId(r, "comparisonLedger").status, "satisfied");
});

test("FIRES: a non-background element measured FULL-BLEED is a pasted plate", () => {
  const ledger = {
    schemaVersion: 1,
    measurements: [
      ui({ id: "M-001", box: { x: 0, y: 0, w: SRC.w, h: SRC.h } }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  const comparisons = {
    schemaVersion: 1,
    comparisons: [cmp("M-001", {}, ledger), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "separability");
  assert.match(
    c.missing.join("\n"),
    /Coin badge: measured full-bleed \(>=90% of the frame\) with role "icon"/,
  );
  // The same box under the `background` role is legitimate and must not fire.
  const bg = {
    schemaVersion: 1,
    measurements: [
      ui({ id: "M-001", role: "background", box: { x: 0, y: 0, w: SRC.w, h: SRC.h } }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  assert.equal(byId(v(project({ ledger: bg, comparisons })), "screen:S1 Home").status, "satisfied");
});

test("FIRES: an IMPOSSIBLE box evades the coverage test by not being in the picture", () => {
  const ledger = {
    schemaVersion: 1,
    measurements: [
      ui({ box: { x: -9000, y: -9000, w: 1, h: 1 } }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  const c = byId(v(project({ ledger })), "measurementLedger");
  assert.match(c.why, /falls outside the frame it declares/);
  // …and a box clipped by a few pixels at the edge is real and must still pass.
  const clipped = {
    schemaVersion: 1,
    measurements: [
      ui({ box: { x: -4, y: 170, w: 330, h: 92 } }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  assert.equal(byId(v(project({ ledger: clipped })), "measurementLedger").status, "satisfied");
});

test("FIRES: an element with no individually addressable node cannot be reskinned", () => {
  const files = {
    ...DECOMPOSED,
    "screens/home.tscn": [
      '[node name="Home" type="Control"]',
      '[node name="Background" type="TextureRect" parent="."]',
      '[node name="CoinBadge" type="Control" parent="."]',
      '[node name="Blob" type="Node2D" parent="."]',
    ].join("\n"),
  };
  const c = byId(v(project({ files })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "separability");
  assert.deepEqual(c.found, ["Coin badge"]);
  assert.match(c.missing.join("\n"), /Play button: no individually addressable node/);
});

// ── one scene file may not satisfy two screens ──────────────────────────────
test("FIRES: two inventory entries resolving to ONE scene file is a violation naming both", () => {
  const files = { "screens/home_more_lives.tscn": DECOMPOSED["screens/home.tscn"] };
  const r = v(project({ files }));
  const home = byId(r, "screen:S1 Home");
  const popup = byId(r, "popup:P1 More Lives!");
  // One of the two claims the file; the other is refused BY NAME rather than silently sharing it.
  const loser =
    home.stage === "scene" && /both resolve to the same file/.test(home.missing.join(""))
      ? home
      : popup;
  assert.equal(loser.status, "violated");
  assert.equal(loser.stage, "scene");
  assert.match(loser.missing.join("\n"), /both resolve to the same file/);
  assert.match(loser.missing.join("\n"), /one artifact cannot be two screens/i);
});

test("a directory named for a screen no longer lends its name to every file beneath it", () => {
  const files = { ...DECOMPOSED, "home/main.tscn": '[node name="Main" type="Control"]' };
  // `home/main.tscn` used to satisfy "Home" by whole-path substring; the real `screens/home.tscn`
  // is the one that must be matched, and it still is.
  assert.equal(byId(v(project({ files })), "screen:S1 Home").status, "satisfied");
  const only = {
    "popups/more_lives.tscn": DECOMPOSED["popups/more_lives.tscn"],
    "home/main.tscn": '[node name="Main" type="Control"]',
  };
  const c = byId(v(project({ files: only })), "screen:S1 Home");
  assert.equal(c.stage, "scene");
  assert.equal(c.status, "violated");
});

// ── fail closed ─────────────────────────────────────────────────────────────
test("FAILS CLOSED: a screen with a scene but NO measurements is a violation, never a pass", () => {
  const r = v(
    project({
      ledger: { schemaVersion: 1, measurements: FULL_LEDGER.measurements.slice(2) },
      comparisons: { schemaVersion: 1, comparisons: [cmp("M-003"), cmp("M-004")] },
    }),
  );
  const c = byId(r, "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "decomposition");
  assert.equal(c.priority, 1);
  assert.deepEqual(c.missing, [
    "Coin badge: no ui-element measurement (role + box + source resolution)",
    "Play button: no ui-element measurement (role + box + source resolution)",
  ]);
  assert.match(c.why, /an unmeasured screen is a VIOLATION, never an exemption/);
  assert.equal(byId(r, "popup:P1 More Lives!").status, "satisfied", "the control passes");
});

test("FAILS CLOSED: an absent measurement ledger is undetermined, and undetermined BLOCKS", () => {
  const r = v(project({ ledger: null }));
  assert.equal(r.ok, false);
  const c = byId(r, "measurementLedger");
  // THE STATUS IS THE SAFE ANSWER. `unknown` as a public status was safe only while every present
  // and future consumer remembered to treat it as blocking — a prose guarantee. The epistemics
  // survive in their own field, where reading them is a choice rather than a requirement.
  assert.equal(c.status, "violated");
  assert.equal(c.epistemic, "unknown");
  assert.ok(r.violations.some((x) => x.concept === "measurementLedger"));
  assert.ok(
    uiFidelityWork(r).some(
      (w) => w.id === "ui-fidelity:measurementLedger" && w.status === "unknown",
    ),
  );
});

test("FAILS CLOSED: a VALID ledger holding 0 ui-element records is a violation, not a clean sheet", () => {
  const ledger = {
    schemaVersion: 1,
    measurements: [
      {
        id: "M-900",
        what: "tray slot count",
        value: 4,
        kind: "count",
        citation: cite,
        evidenceImage: "e.png",
      },
    ],
  };
  const c = byId(
    v(project({ ledger, comparisons: { schemaVersion: 1, comparisons: [] } })),
    "measurementLedger",
  );
  assert.equal(c.status, "violated");
  assert.equal(c.epistemic, undefined);
  assert.match(c.why, /NO SCREEN IS MEASURED, and unmeasured is a violation/);
});

test("FAILS CLOSED: a screen the flowchart gives NO element table is undetermined, not owing nothing", () => {
  const screens = SCREENS.replace(
    /### S1 — Home[\s\S]*?(?=### P1)/,
    "### S1 — Home `[observed]`\n\nProse only, no element table.\n\n",
  );
  const r = v(project({ screens }));
  const c = byId(r, "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.epistemic, "unknown");
  assert.equal(c.stage, "decomposition");
  assert.match(
    c.why,
    /A screen whose parts were never written down cannot be shown to be BROKEN INTO PARTS/,
  );
  // …and the recall source says so as a number rather than leaving it to be inferred.
  assert.deepEqual(r.counts.elementTables, { with: 1, of: 2 });
});

test("FAILS CLOSED: an unreadable flowchart checks nothing and therefore passes nothing", () => {
  const r = v(project({ screens: "prose about screens, no tables at all" }));
  assert.equal(r.ok, false);
  assert.equal(byId(r, "screenInventory").epistemic, "unknown");
});

test("FAILS CLOSED: TWO files matching the screens pattern is ambiguity, not a choice", () => {
  const r = v(project({ extraDocs: { "screens-flowchart-v2.md": SCREENS } }));
  assert.equal(r.ok, false);
  const c = byId(r, "screenInventory");
  assert.equal(c.epistemic, "unknown");
  assert.match(c.why, /files match the screens-flowchart pattern/);
  assert.match(c.why, /two candidate sources of truth/);
});

test("FAILS CLOSED: an unknown engine has no node pattern, so every screen is undetermined", () => {
  const r = v(project({ engine: "unreal" }));
  assert.equal(r.ok, false);
  assert.equal(r.concepts.length, 1);
  assert.equal(r.concepts[0].epistemic, "unknown");
  assert.match(r.concepts[0].why, /no scene mapping or node pattern/);
});

// THE TEST THAT USED TO ASSERT A PROPERTY IT DID NOT CHECK. It was named "no engine project" and
// passed `files: {}` — which is NO SCENES. `spec.markers` was never read at all, so the check ran
// happily against a tree with no `project.godot` in it. Both halves are now separate tests, and
// this one removes the marker while LEAVING the scenes in place.
test("FAILS CLOSED: no engine project is the VIOLATION, never the off-switch", () => {
  // The scenes are LEFT IN PLACE and only the marker is removed — the state the old test could not
  // express, because Stage 1 only ever asked "is there a scene file?" and had no code path that
  // told the two conditions apart.
  const r = v(project({ marker: false }));
  assert.equal(r.ok, false);
  const c = byId(r, "engineProject");
  assert.equal(c.status, "violated");
  assert.deepEqual(c.missing, ["Game/project.godot"]);
  assert.match(c.why, /nothing-enumerated is a violation, never a pass/);
  assert.ok(uiFidelityWork(r).some((w) => w.id === "ui-fidelity:engineProject"));

  // …and the per-screen verdict says the SAME thing, rather than reporting a missing scene for a
  // scene file that is sitting right there.
  const s = byId(r, "screen:S1 Home");
  assert.equal(s.stage, "scene");
  assert.equal(s.epistemic, "unknown", "nobody looked");
  assert.match(s.why, /was never looked for/);
  assert.deepEqual(s.missing, ["Game/project.godot"]);
});

test("`no engine project` and `no scene for this screen` are DIFFERENT verdicts", () => {
  const noProject = byId(v(project({ marker: false })), "screen:S1 Home");
  const noScene = byId(v(project({ files: {} })), "screen:S1 Home");
  assert.equal(noProject.stage, "scene");
  assert.equal(noScene.stage, "scene");
  // Same stage, different epistemics: "nobody looked" vs "we looked and it is not there".
  assert.equal(noProject.epistemic, "unknown");
  assert.equal(noScene.epistemic, undefined);
  assert.equal(noScene.status, "violated");
  assert.match(noScene.why, /no scene file for "Home"/);
  assert.notDeepEqual(noProject.missing, noScene.missing);
});

test("FAILS CLOSED: an engine project with NO scenes leaves every screen at the scene stage", () => {
  const r = v(project({ files: {} }));
  assert.equal(r.ok, false);
  assert.equal(byId(r, "engineProject").status, "satisfied");
  assert.equal(byId(r, "screen:S1 Home").stage, "scene");
  assert.equal(byId(r, "screen:S1 Home").status, "violated");
});

// ── per-element tolerance ───────────────────────────────────────────────────
// A COMPARISON TOLERANCE MUST NEVER BE TIGHTER THAN THE DECLARED UNCERTAINTY OF THE THING BEING
// COMPARED. A reference that wanders 30 px across its own stable interval cannot be checked to
// 6 px: a green tick would mean the comparison sampled a lucky frame, not that the build matches.
const WANDERS = (px = 30, provenance = "measured") => ({
  schemaVersion: 1,
  measurements: [
    ui({
      plateau: { frames: "f_03252..f_03268", sampledAt: "f_03260", stabilityPx: px, provenance },
    }),
    ...FULL_LEDGER.measurements.slice(1),
  ],
});

test("a MEASURED uncertainty widens the tolerance for that element and nothing else", () => {
  const ledger = WANDERS();
  // 20 px of delta: over the 6 px default, inside the reference's own 30 px wander.
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 20, y: 0, w: 0, h: 0 } }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.equal(c.status, "satisfied");
  // The same 20 px on an element with NO declared uncertainty still fails at 6 px.
  const other = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", {}, ledger),
      cmp("M-002", { deltaPx: { x: 20, y: 0, w: 0, h: 0 } }),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c2 = byId(v(project({ ledger, comparisons: other })), "screen:S1 Home");
  assert.equal(c2.status, "violated");
  assert.match(c2.missing.join("\n"), /Play button: worst box delta 20px > 6px of source frame/);
});

test("the per-element tolerance is a FLOOR — it may loosen a check, never tighten one", () => {
  // A declared uncertainty NARROWER than the global default changes nothing: 2 px does not buy a
  // 2 px check. Otherwise the field would be a way to make a comparison stricter on paper, or to
  // hand an author a dial that decides its own verdict.
  const ledger = WANDERS(2);
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 5, y: 0, w: 0, h: 0 } }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.equal(
    c.status,
    "satisfied",
    "5px is inside the 6px default and the 2px declaration must not tighten it",
  );
  assert.deepEqual(c.tolerances, [], "nothing was loosened, so nothing is reported as loosened");
});

test("a widened tolerance is NAMED per element — a cheap pass must not print like an earned one", () => {
  const ledger = WANDERS();
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 20, y: 0, w: 0, h: 0 } }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const r = v(project({ ledger, comparisons }));
  const c = byId(r, "screen:S1 Home");
  assert.equal(c.tolerances.length, 1);
  assert.match(
    c.tolerances[0],
    /Coin badge: box judged at 30px — the reference's OWN measured uncertainty \(plateau\.stabilityPx\), not the 6px default \(M-001\)/,
  );
  assert.match(c.why, /1 at its own measured uncertainty, WIDER than the 6px default/);
  assert.equal(r.counts.loosenedTolerances, 1);
});

test("beyond the declared uncertainty it still FIRES, and the message names which ruler was used", () => {
  const ledger = WANDERS();
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 44, y: 0, w: 0, h: 0 } }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.match(
    c.missing.join("\n"),
    /worst box delta 44px > 30px — the reference's own declared uncertainty \(plateau\.stabilityPx\), not the 6px default/,
  );
});

test("a tolerance bought by an ASSUMED uncertainty is undetermined, not a clean pass", () => {
  const ledger = WANDERS(30, "assumed");
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 20, y: 0, w: 0, h: 0 } }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.epistemic, "unknown");
  assert.match(c.why, /judged at a tolerance resting on an ASSUMED uncertainty/);
});

test("the WIDEST declared uncertainty wins — two fields are not averaged", () => {
  const ledger = {
    schemaVersion: 1,
    measurements: [
      ui({
        boxUncertaintyPx: 12,
        plateau: { frames: "a..b", sampledAt: "a", stabilityPx: 30, provenance: "measured" },
      }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 25, y: 0, w: 0, h: 0 } }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.equal(c.status, "satisfied");
  assert.match(c.tolerances[0], /judged at 30px/);
});

test("a comparison may not disagree with the record about what is knowable", () => {
  const ledger = WANDERS();
  // The comparison states a NARROWER reference uncertainty than the record declares — it was
  // computed without knowing what the reference could support.
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { referenceUncertaintyPx: 6 }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "comparisonLedger");
  assert.equal(c.status, "violated");
  assert.match(
    c.missing.join("\n"),
    /declares referenceUncertaintyPx=6 while measurement M-001 declares 30 \(plateau\.stabilityPx\)/,
  );
  // Echoing the SAME number is fine — restating it is allowed, contradicting it is not.
  const agree = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { referenceUncertaintyPx: 30 }, ledger),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  assert.equal(
    byId(v(project({ ledger, comparisons: agree })), "comparisonLedger").status,
    "satisfied",
  );
});

test("a comparison may not invent slack the record does not claim", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { referenceUncertaintyPx: 40 }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ comparisons })), "comparisonLedger");
  assert.match(c.missing.join("\n"), /while measurement M-001 declares NO uncertainty/);
});

test("the ledger refuses an unstated plateau stability and an unstated provenance", () => {
  const noStability = {
    schemaVersion: 1,
    measurements: [
      ui({ plateau: { frames: "a..b", sampledAt: "a", provenance: "measured" } }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  assert.match(
    byId(v(project({ ledger: noStability })), "measurementLedger").why,
    /plateau\.stabilityPx` must be a positive finite number/,
  );
  const noProvenance = {
    schemaVersion: 1,
    measurements: [
      ui({ plateau: { frames: "a..b", sampledAt: "a", stabilityPx: 30 } }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  assert.match(
    byId(v(project({ ledger: noProvenance })), "measurementLedger").why,
    /plateau\.provenance` must be "measured" or "assumed"/,
  );
});

test("FAILS CLOSED: an element the footage cannot resolve is undetermined with a named remedy", () => {
  const ledger = {
    schemaVersion: 1,
    measurements: [
      ui({
        unresolved: true,
        remedy: "film the Home screen at native resolution",
        assumed: { x: 140, y: 170, w: 330, h: 92 },
      }),
      ...FULL_LEDGER.measurements.slice(1),
    ],
  };
  const c = byId(v(project({ ledger })), "screen:S1 Home");
  assert.equal(c.epistemic, "unknown");
  assert.equal(c.status, "violated");
  assert.equal(c.priority, 1);
  assert.match(c.missing.join("\n"), /remedy: film the Home screen at native resolution/);
  assert.ok(uiFidelityWork(v(project({ ledger }))).some((w) => w.status === "unknown"));
});

// ── priority 2: the skin, and the capture behind it ─────────────────────────
test("FIRES: a decomposed screen whose measured boxes are OUT OF TOLERANCE", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 31, y: 0, w: 0, h: 0 } }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ comparisons })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "skin");
  assert.equal(c.priority, 2);
  assert.match(
    c.missing.join("\n"),
    new RegExp(`worst box delta 31px > ${DEFAULT_TOLERANCE_PX}px`),
  );
});

test("FIRES: a capture that is not on disk — a delta with no render behind it", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { capture: "screenshots/nope.png" }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const r = v(project({ comparisons }));
  assert.match(byId(r, "comparisonLedger").missing.join("\n"), /no file at/);
  assert.equal(byId(r, "screen:S1 Home").status, "violated");
  assert.match(byId(r, "screen:S1 Home").missing.join("\n"), /no comparison record for M-001/);
});

test("FIRES: a captureResolution the capture file itself contradicts", () => {
  // `captureResolution` was REQUIRED and never read — a column of nulls that reads as rigour. It is
  // now the scale of the derivation AND is corroborated against the file's own header.
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { captureResolution: "720x1560" }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ comparisons })), "comparisonLedger");
  assert.match(c.missing.join("\n"), /is 1170x2532 but captureResolution declares 720x1560/);
});

test("FIRES: a TYPED zero delta the CAPTURE does not produce", () => {
  // The exploit's shape exactly: four zeroes typed in, nothing behind them. The dump says the
  // element rendered 40 px to the right of where it was measured.
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 40, y: 0, w: 0, h: 0 } }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  comparisons.comparisons[0].deltaPx = { x: 0, y: 0, w: 0, h: 0 };
  comparisons.comparisons[0].worstPx = 0;
  const c = byId(v(project({ comparisons })), "comparisonLedger");
  assert.match(
    c.missing.join("\n"),
    /deltaPx\.x disagrees with the delta the CAPTURE's own rect implies/,
  );
  assert.match(
    c.missing.join("\n"),
    /worstPx=0 disagrees with the deltas the capture's own rect implies \(max \|delta\| = 40\)/,
  );
});

test("deltaPx and worstPx are OPTIONAL — there is nothing left for an author to supply", () => {
  // Every record in the default fixture already omits them; assert it explicitly, because "the
  // field a person cannot get wrong" is the whole point of the dump.
  const r = v(project());
  assert.equal(byId(r, "comparisonLedger").status, "satisfied");
  const doc = JSON.parse(readFileSync(join(project(), COMPARISONS), "utf8"));
  assert.ok(
    doc.comparisons.every(
      (c) => c.deltaPx === undefined && c.worstPx === undefined && c.rendered === undefined,
    ),
  );
  assert.equal(byId(r, "screen:S1 Home").status, "satisfied");
});

test("FIRES: a declared `rendered` that contradicts the capture's own dump", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { rendered: { x: 999, y: 170, w: 330, h: 92 } }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ comparisons })), "comparisonLedger");
  assert.match(
    c.missing.join("\n"),
    /the declared `rendered`\.x\/y\/h disagrees with the rect the capture's own node-rect dump recorded for "N-M-001"/,
  );
  assert.match(
    c.missing.join("\n"),
    /the dump is the measurement and the declaration is a restatement/,
  );
});

test("the capture is scaled INTO the measurement's source pixels, not compared raw", () => {
  // A 585x1266 capture of a 1170x2532 source is a 0.5x downscale: a 3-capture-pixel offset in the
  // DUMP is a 6-SOURCE-pixel delta, and the tolerance lives in source pixels.
  const half = { w: SRC.w / 2, h: SRC.h / 2 };
  const b = boxOf(FULL_LEDGER, "M-001");
  const at = (offset) => {
    const comparisons = {
      schemaVersion: 1,
      comparisons: [
        {
          measurement: "M-001",
          capture: "screenshots/half.png",
          captureResolution: `${half.w}x${half.h}`,
          renderedFrom: "screenshots/half.rects.json",
          node: "CoinBadge",
        },
        cmp("M-002"),
        cmp("M-003"),
        cmp("M-004"),
      ],
    };
    const halfDump = {
      schemaVersion: 1,
      space: "image",
      image: half,
      viewport: half,
      nodes: [
        {
          name: "CoinBadge",
          path: "Root/CoinBadge",
          class: "Control",
          visible: true,
          rect: { x: b.x / 2 + offset, y: b.y / 2, w: b.w / 2, h: b.h / 2 },
        },
      ],
    };
    return { comparisons, halfDump };
  };
  const captures = { [CAPTURE]: SRC, "screenshots/half.png": half };
  const run = (offset) => {
    const { comparisons, halfDump } = at(offset);
    const root = project({ comparisons, captures });
    writeFileSync(join(root, "screenshots/half.rects.json"), JSON.stringify(halfDump));
    return byId(v(root), "screen:S1 Home");
  };
  assert.equal(run(3).status, "satisfied", "6 source px is exactly the tolerance");
  const over = run(4);
  assert.equal(over.status, "violated");
  assert.match(over.missing.join("\n"), /worst box delta 8px > 6px of source frame/);
});

test("FIRES: a measured element with NO comparison — fidelity is verified, never asserted", () => {
  const comparisons = { schemaVersion: 1, comparisons: [cmp("M-002"), cmp("M-003"), cmp("M-004")] };
  const c = byId(v(project({ comparisons })), "screen:S1 Home");
  assert.equal(c.status, "violated");
  assert.equal(c.stage, "skin");
  assert.match(c.missing.join("\n"), /no comparison record for M-001/);
});

test("FIRES: colour and font-size deltas, but only where the measurement declares them", () => {
  const ledger = {
    schemaVersion: 1,
    measurements: [ui({ colour: "#3fbf4a", fontSizePx: 46 }), ...FULL_LEDGER.measurements.slice(1)],
  };
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { colourDeltaMax: 40, fontSizeDeltaPx: 9 }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ ledger, comparisons })), "screen:S1 Home");
  assert.match(c.missing.join("\n"), /colour delta 40 > 8 per channel/);
  assert.match(c.missing.join("\n"), /font-size delta 9px > 2px/);
});

test("FIRES: DUPLICATE comparisons for one measurement — the later used to overwrite the earlier", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { deltaPx: { x: 40, y: 0, w: 0, h: 0 } }),
      cmp("M-001"),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const r = v(project({ comparisons }));
  assert.match(
    byId(r, "comparisonLedger").missing.join("\n"),
    /duplicate comparison for a measurement already compared at comparisons\[0\]/,
  );
  // Neither record backs anything: the element is left with NO comparison rather than the last one.
  assert.match(byId(r, "screen:S1 Home").missing.join("\n"), /no comparison record for M-001/);
});

test("a comparison naming a measurement the ledger does not carry backs nothing", () => {
  const p = comparisonProblems(
    cmp("M-999", {}, { measurements: [{ id: "M-999", box: { x: 0, y: 0, w: 1, h: 1 } }] }),
    0,
    new Map(),
  );
  assert.match(p.join("\n"), /is not a VALID ui-element record in the ledger/);
});

// ── the node-rect dump: the rendered rect is READ, never typed ──────────────
test("FAILS CLOSED: a rendered rect that came from NOWHERE", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [cmp("M-001"), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  for (const c of comparisons.comparisons) {
    c.renderedFrom = undefined;
    c.rendered = { x: 141, y: 172, w: 330, h: 91 };
  }
  const c = byId(v(project({ comparisons })), "comparisonLedger");
  assert.equal(c.status, "violated");
  assert.match(c.missing.join("\n"), /no `renderedFrom`/);
  assert.match(c.missing.join("\n"), /A rect that came from nowhere is a number somebody typed/);
});

test("FAILS CLOSED: the dump is absent, unparseable, or does not state its pixel space", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [cmp("M-001"), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  const missing = byId(v(project({ comparisons, rects: null })), "comparisonLedger");
  assert.match(missing.missing.join("\n"), /no node-rect dump at/);

  const spaceless = rectsFor(comparisons);
  spaceless.space = undefined;
  assert.match(
    byId(v(project({ comparisons, rects: spaceless })), "comparisonLedger").missing.join("\n"),
    /must state that its rects are in "image" pixels/,
  );

  const wrongSchema = { ...rectsFor(comparisons), schemaVersion: 99 };
  assert.match(
    byId(v(project({ comparisons, rects: wrongSchema })), "comparisonLedger").missing.join("\n"),
    /declares schemaVersion 99, expected 1/,
  );
});

test("FAILS CLOSED: a dump of a DIFFERENT picture cannot supply this one's rects", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [cmp("M-001"), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  const other = { ...rectsFor(comparisons), image: { w: 720, h: 1280 } };
  const c = byId(v(project({ comparisons, rects: other })), "comparisonLedger");
  assert.match(
    c.missing.join("\n"),
    /is a dump of a 720x1280 image while the comparison declares captureResolution 1170x2532 — the rects and the capture are two different pictures/,
  );
});

test("FAILS CLOSED: a node the dump does not carry, and a node NAME it carries twice", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [cmp("M-001"), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  const absent = rectsFor(comparisons);
  absent.nodes = absent.nodes.slice(1);
  assert.match(
    byId(v(project({ comparisons, rects: absent })), "comparisonLedger").missing.join("\n"),
    /carries no node "N-M-001"/,
  );

  // A real scene has three `Icon`s and three `Caption`s; a name resolving to two nodes addresses
  // neither. Same one-to-one rule as the element matcher, one layer down.
  const dup = rectsFor(comparisons);
  dup.nodes.push({ ...dup.nodes[0], path: "Root/Elsewhere/N-M-001" });
  const c = byId(v(project({ comparisons, rects: dup })), "comparisonLedger");
  assert.match(c.missing.join("\n"), /"N-M-001" names 2 nodes in the captured scene/);
  assert.match(c.missing.join("\n"), /Name the node by its PATH/);
});

test("a PATH disambiguates where a bare name cannot", () => {
  const base = {
    schemaVersion: 1,
    comparisons: [cmp("M-001"), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  const dup = rectsFor(base);
  // Two nodes NAMED `N-M-001`, at different paths — the shape a real scene has three times over.
  dup.nodes.push({ ...dup.nodes[0], path: "Root/Elsewhere/N-M-001" });
  const comparisons = {
    ...base,
    comparisons: base.comparisons.map((c, i) => (i === 0 ? { ...c, node: "Root/N-M-001" } : c)),
  };
  assert.equal(
    byId(v(project({ comparisons, rects: dup })), "comparisonLedger").status,
    "satisfied",
  );
});

test("FAILS CLOSED: a node that was NOT VISIBLE in the captured frame", () => {
  // Caught on this project's real Home capture: `LivesAddButton` has a rect and renders nothing.
  const comparisons = {
    schemaVersion: 1,
    comparisons: [cmp("M-001"), cmp("M-002"), cmp("M-003"), cmp("M-004")],
  };
  const hidden = rectsFor(comparisons);
  hidden.nodes[0].visible = false;
  const c = byId(v(project({ comparisons, rects: hidden })), "comparisonLedger");
  assert.match(c.missing.join("\n"), /was NOT VISIBLE in the captured frame/);
  assert.match(c.missing.join("\n"), /a false pass with coordinates attached/);
});

test("FAILS CLOSED: a dumped rect that is not inside the capture frame", () => {
  const comparisons = {
    schemaVersion: 1,
    comparisons: [
      cmp("M-001", { rectOverride: { x: -9000, y: -9000, w: 1, h: 1 } }),
      cmp("M-002"),
      cmp("M-003"),
      cmp("M-004"),
    ],
  };
  const c = byId(v(project({ comparisons })), "comparisonLedger");
  assert.match(c.missing.join("\n"), /the dumped rect for "N-M-001" box \{x:-9000/);
});

// ── the exclusions, stated so they are not mistaken for loopholes ───────────
test("a screen the inventory records as [unknown] is EXCLUDED, and so is an [unknown] ELEMENT", () => {
  const r = v(project());
  assert.ok(
    r.excluded.some((e) => e.id === "X1"),
    "the [unknown] screen",
  );
  assert.ok(
    r.excluded.some((e) => /booth/i.test(e.name)),
    "the [unknown] element row",
  );
  assert.deepEqual(byId(r, "screen:S1 Home").expected, ["Coin badge", "Play button"]);
});

// ── parsers ─────────────────────────────────────────────────────────────────
test("the element inventory reads per-screen tables and NOTHING outside a screen section", () => {
  const els = elementInventory(SCREENS);
  assert.equal(els.ok, true);
  assert.deepEqual(Object.keys(els.screens).sort(), ["P1", "S1"]);
  assert.deepEqual(
    els.screens.S1.elements.map((e) => e.name),
    ["Coin badge", "Play button"],
  );
  assert.equal(els.screens.S1.excluded.length, 1);
  assert.ok(
    !Object.values(els.screens).some((s) =>
      s.elements.some((e) => /belongs to no screen/i.test(e.name)),
    ),
  );
  assert.equal(elementInventory(null).ok, false);
  assert.equal(elementInventory("no tables here").ok, false);
});

test("addressable nodes are DECLARATIONS, read per engine", () => {
  assert.deepEqual(
    sceneNodes(
      '[node name="Home" type="Control"]\n[node name="PlayButton" type="Button" parent="."]',
      "godot",
    ),
    ["Home", "PlayButton"],
  );
  // A `[node …]` line declaring neither a type, a parent nor an instance is not a declaration, and
  // a commented one is text.
  assert.deepEqual(
    sceneNodes(
      '[node name="Home" type="Control"]\n[node name="Ghost"]\n; [node name="Fake" type="Node"]',
      "godot",
    ),
    ["Home"],
  );
  assert.deepEqual(sceneNodes("  m_Name: Home\n  m_Name: PlayButton", "unity"), [
    "Home",
    "PlayButton",
  ]);
  assert.deepEqual(sceneNodes('{"id":"home","children":[{"id":"play-button"}]}', "web"), [
    "home",
    "play-button",
  ]);
  // A serialised web scene is PARSED, so an "id" inside an unrelated string is not a node.
  assert.deepEqual(sceneNodes('{"id":"home","note":"the id=\\"ghost\\" thing"}', "web"), ["home"]);
  assert.deepEqual(sceneNodes("anything", "unreal"), []);
});

// ── the per-engine mapping ──────────────────────────────────────────────────
test("Unity: a prefab's m_Name entries are the addressable nodes", () => {
  const files = {
    "Assets/Screens/Home.prefab":
      "  m_Name: Home\n  m_Name: Background\n  m_Name: CoinBadge\n  m_Name: PlayButton\n",
    "Assets/UI/MoreLives.prefab":
      "  m_Name: MoreLives\n  m_Name: Backdrop\n  m_Name: TitleBar\n  m_Name: RefillButton\n",
  };
  const r = v(project({ engine: "unity", files }));
  assert.equal(r.ok, true, JSON.stringify(r.violations, null, 2));
});

test("Web: a serialised scene's ids are the addressable nodes", () => {
  const files = {
    "screens/home.json": JSON.stringify({
      id: "home",
      children: [{ id: "background" }, { id: "coin-badge" }, { id: "play-button" }],
    }),
    "screens/more-lives.json": JSON.stringify({
      id: "more-lives",
      children: [{ id: "backdrop" }, { id: "title-bar" }, { id: "refill-button" }],
    }),
  };
  const r = v(project({ engine: "web", files }));
  assert.equal(r.ok, true, JSON.stringify(r.violations, null, 2));
});

// ── the bridge into workRemaining ───────────────────────────────────────────
test("every violation becomes outstanding work, and none of it is `implemented`", () => {
  const w = uiFidelityWork(v(project({ files: {} })));
  assert.ok(w.length >= 2);
  assert.ok(w.every((s) => ["missing", "unknown"].includes(s.status)));
  assert.ok(w.every((s) => s.id.startsWith("ui-fidelity:") && s.mechanic && s.why));
  assert.ok(w.some((s) => /priority 1, DECOMPOSITION/.test(s.mechanic)));
});

// ── the CLI contract ────────────────────────────────────────────────────────
const cli = (args, cwd) =>
  spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, cwd, encoding: "utf8" });

test("CLI: exit 0 on a compliant tree, exit 1 on a violating one", () => {
  const good = cli(["--root", project()], process.cwd());
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /ELEMENT TABLE ON 2 OF 2/);
  const bad = cli(["--root", project({ files: {} })], process.cwd());
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /\[ui-fidelity\] \d+ violation\(s\)/);
  assert.match(bad.stdout, /PRIORITY 1 IS DECOMPOSITION/);
});

test("CLI: the RECALL SOURCE is printed when a screen has no element table", () => {
  const screens = SCREENS.replace(
    /### S1 — Home[\s\S]*?(?=### P1)/,
    "### S1 — Home `[observed]`\n\nProse only.\n\n",
  );
  const out = cli(["--root", project({ screens })], process.cwd());
  assert.equal(out.status, 1);
  assert.match(out.stdout, /ELEMENT TABLE ON 1 OF 2/);
  assert.match(out.stdout, /RECALL SOURCE: 1 screen\(s\) have no element table/);
  assert.match(out.stdout, /passes at 3\/3/);
});

test("CLI: --json writes the verdict, --template prints one, a bad flag exits nonzero", () => {
  const root = project({ files: {} });
  const out = join(root, "out", "ui-fidelity.json");
  assert.equal(cli(["--root", root, "--json", out], process.cwd()).status, 1);
  const doc = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(doc.ok, false);
  assert.ok(doc.violations.length);
  assert.ok(
    doc.violations.every((c) => c.status !== "unknown"),
    "`unknown` is never a public STATUS",
  );

  const tpl = cli(["--template"], process.cwd());
  assert.equal(tpl.status, 0);
  assert.ok(JSON.parse(tpl.stdout).comparisons.length);

  const bad = cli(["--root", root, "--wat"], process.cwd());
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unrecognised flag\(s\): --wat/);

  const badTol = cli(["--root", root, "--tolerance", "nope"], process.cwd());
  assert.equal(badTol.status, 2);
});
