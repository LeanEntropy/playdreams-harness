import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { MECHANIC_STATUSES } from "./reference-vocabulary.mjs";
import {
  codeOnly,
  MANIFEST,
  pointerResolves,
  referenceFactHolds,
  TEMPLATE,
  workVerdict,
} from "./reference-work.mjs";

// A project on disk, because every derivation here reads the engine project rather than a
// stamp — mocking the filesystem away would test something other than what runs.
// `workRemaining` now also carries THE MATERIALITY RULE (materiality.mjs) and THE UI-FIDELITY RULE
// (ui-fidelity.mjs), both derived from the design documents and the engine project rather than from
// the manifest. So every fixture lays down a COMPLIANT minimum — one screen with a decomposed
// scene, an element table, a ui-element measurement and a comparison per element, one piece family
// with an object file and an image, a HUD, editable level data, one `art/` root — and the tests
// below stay statements about the mechanics manifest alone. `materiality: false` drops the lot,
// which is how the "a materiality violation is outstanding work" test gets a violating tree.
const CITE = { clip: "clip1", frame: 40, extraction: "clip1-native-30fps", fps: 30 };
const UI_MEASUREMENT = (id, screen, element) => ({
  id,
  kind: "ui-element",
  what: `${element} box on ${screen}`,
  screen,
  element,
  role: "button",
  box: { x: 10, y: 20, w: 300, h: 100 },
  resolution: "720x1558",
  citation: CITE,
  evidenceImage: "e.png",
});
// A record carrying only the visual-reference STATE for a screen. `subject` is the join key the
// recall check matches against the flowchart's own inventory.
const VISUAL_REF = (id, subject, visualReference) => ({
  id,
  kind: "count",
  what: `${subject} composition provenance`,
  value: 1,
  confidence: "medium",
  citation: CITE,
  evidenceImage: "e.png",
  visualReference: { subject, ...visualReference },
});
// And an ANIMATION record, which is a behaviour claim and goes through the behavioural machinery
// unchanged. `no-reference-in-footage` with every facet undetermined is the honest cheap form and
// the one a fixture should model: it asserts nothing about how the reference animates.
const ANIMATION_RECORD = (id, name) => ({
  id,
  kind: "timing",
  what: `${name} duration`,
  value: 300,
  confidence: "medium",
  sourceRegion: { x: 0, y: 0, w: 720, h: 1558, of: `the ${name} panel` },
  eventEdges: { start: "the panel leaves the button", end: "the panel comes to rest" },
  citation: CITE,
  evidenceImage: "e.png",
  visualReference: { subject: name, state: "no-reference-in-footage", gapKind: "coverage" },
  animation: {
    name,
    facets: {
      established: [],
      undetermined: [
        "host-surface",
        "direction",
        "travel-path",
        "spawn-region",
        "duration",
        "easing",
        "stagger",
        "scale",
        "count",
        "termination",
      ],
    },
  },
  behavioural: {
    claim: `the ${name} panel slides in from the button that opened it`,
    samplingModel: "continuous",
    eventTimescaleMs: 100,
    cycleTimescaleMs: 300,
    timescaleBasis: "assumed",
    sampleFrames: Array.from(
      { length: 19 },
      (_, i) => `clip1__native30__f_${String(40 + i).padStart(5, "0")}.png`,
    ),
    spanMs: 600,
    intervalMs: 33.333,
  },
});

// The rendered rect is READ from the capture-time node-rect dump, never typed — so a comparison
// record names WHERE it came from and WHICH node, and the deltas are computed.
const UI_COMPARISON = (id) => ({
  measurement: id,
  capture: "screenshots/x.png",
  captureResolution: "720x1558",
  renderedFrom: "screenshots/x.rects.json",
  node: `N-${id}`,
});
const UI_RECTS = (ids) => ({
  schemaVersion: 1,
  space: "image",
  image: { w: 720, h: 1558 },
  viewport: { w: 720, h: 1558 },
  nodes: ids.map((id) => ({
    name: `N-${id}`,
    path: `Root/N-${id}`,
    class: "Control",
    visible: true,
    rect: { x: 10, y: 20, w: 300, h: 100 },
  })),
});

// A byte-correct PNG header. The comparison ledger OPENS its captures and requires the file's own
// pixel dimensions to equal the declared `captureResolution` — a named-but-absent capture was how a
// fully self-certified comparison used to pass.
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
  manifest,
  absence = { gaps: [] },
  files = {},
  csv = {},
  materiality = true,
} = {}) {
  const root = makeTempDir("work-");
  const put = (rel, body) => {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put(".playdreams/config.json", JSON.stringify({ gameDir: "Game", engine: "godot" }));
  if (materiality) {
    put("Game/project.godot", "config_version=5\n");
    put(
      "docs/screens-flowchart.md",
      [
        "| # | Screen / popup | Kind | Status |",
        "|---|---|---|---|",
        "| S1 | **Home** | full screen | `[observed]` |",
        "| P1 | **Shop** | modal card | `[observed]` |",
        "",
        "### S1 — Home `[observed]`",
        "",
        "| Element | Position |",
        "|---|---|",
        "| Play button | centre |",
        "",
        "### P1 — Shop `[observed]`",
        "",
        "| Element | Position |",
        "|---|---|",
        "| Buy button | centre |",
        "",
        // THE VISUAL-REFERENCE RULE's recall source (reference-provenance.mjs), laid down for the
        // same reason the element tables above are: without it every fixture would carry an
        // `animationInventory` unknown and the tests below would stop being statements about the
        // mechanics manifest. Its own violating case is exercised in reference-provenance.test.mjs.
        "## Animation inventory",
        "",
        "| # | Animation | Kind | Surface |",
        "|---|---|---|---|",
        "| A1 | **Shop slide** | popup transition | P1 Shop |",
      ].join("\n"),
    );
    // Every `[node …]` line declares a type or a parent — a line that declares neither is not a
    // node declaration, and text that merely reads like one was never a node at all.
    put(
      "Game/screens/shop.tscn",
      '[gd_scene]\n[node name="Shop" type="Control"]\n[node name="Background" type="TextureRect" parent="."]\n[node name="BuyButton" type="Button" parent="."]\n',
    );
    put("docs/GDD.md", "The gameplay HUD.\n\n| Piece | Shape |\n|---|---|\n| jar | cylinder |\n");
    put("docs/levels-reference.csv", "level,balls\n1,10\n");
    put(
      "Game/screens/home.tscn",
      '[gd_scene]\n[node name="Home" type="Control"]\n[node name="Background" type="TextureRect" parent="."]\n[node name="PlayButton" type="Button" parent="."]\n',
    );
    put("screenshots/x.png", pngBytes(720, 1558));
    put("screenshots/x.rects.json", JSON.stringify(UI_RECTS(["M-001", "M-002"])));
    put(
      ".playdreams/var/reference/measurements.json",
      JSON.stringify({
        measurements: [
          UI_MEASUREMENT("M-001", "S1", "Play button"),
          UI_MEASUREMENT("M-002", "P1", "Buy button"),
          // A compliant visual-reference minimum: a state for each screen the inventory names and
          // one for the animation it names. Two of the three are the CHEAP states, which is the
          // realistic shape — `no-reference-in-footage` and `not-copied` cost an enum value each,
          // and that is the point of their being cheap.
          VISUAL_REF("M-003", "Home", { state: "no-reference-in-footage", gapKind: "coverage" }),
          VISUAL_REF("M-004", "Shop", { state: "not-copied" }),
          ANIMATION_RECORD("M-005", "Shop slide"),
        ],
      }),
    );
    put(
      ".playdreams/var/reference/ui-comparisons.json",
      JSON.stringify({ comparisons: [UI_COMPARISON("M-001"), UI_COMPARISON("M-002")] }),
    );
    put("Game/ui/hud.tscn", "[gd_scene]\n");
    put("Game/objects/jar.tscn", "[gd_scene]\n");
    put("Game/art/textures/jar.png", "png");
    put("Game/levels/levels.json", "[]");
  }
  if (manifest) put(MANIFEST, JSON.stringify(manifest));
  for (const [rel, body] of Object.entries(files)) put(`Game/${rel}`, body);
  for (const [rel, body] of Object.entries(csv)) put(rel, body);
  return { root, absence };
}

const verdict = (p) => workVerdict({ root: p.root, absenceDoc: p.absence });
const byId = (v, id) => v.statuses.find((s) => s.id === id);

// ── the property the whole file exists for ──────────────────────────────────
test("PASSES: every pointer resolves in the engine project", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "aim",
          mechanic: "the cannon aims",
          satisfiedBy: [{ file: "scripts/main.gd", contains: "aim_at(" }],
        },
      ],
    },
    files: { "scripts/main.gd": "func _fire():\n\tcannon.aim_at(x, y)\n" },
  });
  const v = verdict(p);
  assert.equal(byId(v, "aim").status, "implemented");
  assert.deepEqual(v.workRemaining, []);
  assert.equal(v.ok, true);
});

test("FIRES: a mechanic the design names and the code lacks is work remaining", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "aim",
          mechanic: "the cannon aims",
          satisfiedBy: [{ file: "scripts/main.gd", contains: "aim_at(" }],
        },
      ],
    },
    files: { "scripts/main.gd": "func _fire():\n\tball.launch()\n" },
  });
  const v = verdict(p);
  assert.equal(byId(v, "aim").status, "missing");
  assert.equal(v.workRemaining.length, 1);
  assert.match(v.workRemaining[0].why, /does not contain "aim_at\("/);
});

// ── de-scoped is not work ───────────────────────────────────────────────────
test("a DE-SCOPED feature is not work remaining — the project already decided not to build it", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "boosters",
          mechanic: "booster selection and effects",
          descopedBy: "booster-effects",
        },
      ],
    },
    absence: {
      gaps: [
        { id: "booster-effects", scopeReduction: "DROPPED FROM v1: all boosters and power-ups." },
      ],
    },
  });
  const v = verdict(p);
  assert.equal(byId(v, "boosters").status, "descoped");
  assert.deepEqual(
    v.workRemaining,
    [],
    "a decided cut must not sit in the queue for the life of the project",
  );
  assert.match(byId(v, "boosters").why, /DROPPED FROM v1/);
});

test("a RE-SCOPED feature is work again — the cut is the scopeReduction, not the gap", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "boosters",
          mechanic: "booster selection and effects",
          descopedBy: "booster-effects",
        },
      ],
    },
    absence: { gaps: [{ id: "booster-effects", disposition: "supplied" }] }, // scopeReduction withdrawn
  });
  assert.equal(byId(verdict(p), "boosters").status, "missing");
});

test("descopedBy naming a gap the absence list does not carry is UNKNOWN, never descoped", () => {
  const p = project({
    manifest: { mechanics: [{ id: "boosters", mechanic: "boosters", descopedBy: "no-such-gap" }] },
  });
  const s = byId(verdict(p), "boosters");
  assert.equal(s.status, "unknown");
  assert.match(s.why, /the absence list does not carry/);
});

// ── undeterminable is UNKNOWN, and unknown is outstanding ───────────────────
test("an undeterminable mechanic returns unknown rather than implemented", () => {
  const p = project({
    manifest: {
      mechanics: [
        { id: "no-pointer", mechanic: "hold, repeat-fire and debounce behaviour" },
        { id: "malformed", mechanic: "something", satisfiedBy: [{ file: "scripts/x.gd" }] },
        { id: "unnamed-sentence", mechanic: "", satisfiedBy: [{ file: "a", contains: "b" }] },
      ],
    },
  });
  const v = verdict(p);
  assert.equal(byId(v, "no-pointer").status, "unknown");
  assert.equal(byId(v, "malformed").status, "unknown");
  assert.equal(
    v.statuses.find((s) => s.status === "unknown" && s.id === "unnamed-sentence").status,
    "unknown",
  );
  assert.equal(v.counts.implemented, 0, "nothing undeterminable may land on the done shelf");
  assert.equal(
    v.workRemaining.length,
    3,
    "unknown is outstanding — it is exactly what must not let a route finish",
  );
});

test("an absent or empty manifest is UNKNOWN — a check over an empty set passes vacuously", () => {
  const absent = verdict(project({}));
  assert.equal(absent.workRemaining.length, 1);
  assert.equal(absent.workRemaining[0].status, "unknown");
  assert.match(absent.workRemaining[0].why, /is absent/);

  const empty = verdict(project({ manifest: { mechanics: [] } }));
  assert.equal(empty.workRemaining.length, 1);
  assert.match(empty.workRemaining[0].why, /declares no mechanics\[\]/);
});

// ── the discovery-contradicts-the-build arm ─────────────────────────────────
test("FIRES: a refuted mechanic still present in the code is work, not a pass", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "per-level-budget",
          mechanic: "the ball budget is authored per level",
          refutedBy: [{ file: "scripts/config.gd", contains: "const START_BALLS :=" }],
          satisfiedBy: [{ file: "scripts/levels.gd", contains: "balls" }],
        },
      ],
    },
    files: {
      "scripts/config.gd": "const START_BALLS := 22\n",
      "scripts/levels.gd": "var balls := 22\n",
    },
  });
  const s = byId(verdict(p), "per-level-budget");
  assert.equal(s.status, "missing", "satisfiedBy alone would have called this done");
  assert.match(s.why, /still contains "const START_BALLS :="/);
});

// ── comments are not code ───────────────────────────────────────────────────
// MEASURED: this module's first run called the break thresholds implemented because
// piece.gd contained "break" inside "## breakage/debris system -- out of scope for v1".
test("a match inside a comment does not resolve a pointer", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "breakage",
          mechanic: "pieces break",
          satisfiedBy: [{ file: "scripts/piece.gd", contains: "break" }],
        },
      ],
    },
    files: {
      "scripts/piece.gd":
        "## No breakage/debris system -- out of scope for v1.\nfunc _ready():\n\tpass\n",
    },
  });
  assert.equal(byId(verdict(p), "breakage").status, "missing");
  assert.equal(codeOnly("a # b\nc // d\ne"), "a \nc \ne");
});

test("a missing file is a miss, and an unusable pointer is undeterminable", () => {
  const p = project({ files: {} });
  assert.equal(
    pointerResolves({ file: "scripts/gone.gd", contains: "x" }, join(p.root, "Game")),
    false,
  );
  assert.equal(pointerResolves({ file: "scripts/gone.gd" }, join(p.root, "Game")), null);
  assert.equal(pointerResolves(null, join(p.root, "Game")), null);
});

// ── the reference tables ────────────────────────────────────────────────────
const LEVELS = 'level,balls,target_motion\n855,22,none\n859,27,none\n858,,"horizontal sweep"\n';

test("a referenceFact the table supports lets the code pointers decide", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "per-level-budget",
          mechanic: "the ball budget is authored per level",
          referenceFact: { csv: "docs/levels.csv", column: "balls", varies: true },
          satisfiedBy: [{ file: "scripts/levels.gd", contains: "per_level_balls" }],
        },
      ],
    },
    csv: { "docs/levels.csv": LEVELS },
    files: { "scripts/levels.gd": "var per_level_balls := {}\n" },
  });
  assert.equal(byId(verdict(p), "per-level-budget").status, "implemented");
});

test("a referenceFact that cannot be read, or that the table does not show, is UNKNOWN", () => {
  const mechanics = (column, csv) => ({
    mechanics: [
      {
        id: "fact",
        mechanic: "m",
        referenceFact: { csv, column, varies: true },
        satisfiedBy: [{ file: "a.gd", contains: "x" }],
      },
    ],
  });
  const missingFile = verdict(
    project({ manifest: mechanics("balls", "docs/nope.csv"), files: { "a.gd": "x" } }),
  );
  assert.equal(byId(missingFile, "fact").status, "unknown");
  assert.match(byId(missingFile, "fact").why, /is not readable/);

  const missingCol = verdict(
    project({
      manifest: mechanics("coins", "docs/levels.csv"),
      csv: { "docs/levels.csv": LEVELS },
      files: { "a.gd": "x" },
    }),
  );
  assert.match(byId(missingCol, "fact").why, /has no "coins" column/);

  // The column exists and holds one value: the DESIGN's claim about the reference is not
  // supported, and demanding the work anyway would be inventing a requirement.
  const flat = verdict(
    project({
      manifest: mechanics("balls", "docs/flat.csv"),
      csv: { "docs/flat.csv": "level,balls\n1,22\n2,22\n" },
      files: { "a.gd": "x" },
    }),
  );
  assert.equal(byId(flat, "fact").status, "unknown");
  assert.match(byId(flat, "fact").why, /1 distinct value/);
});

test("blank cells are absent, not a distinct value", () => {
  const root = project({ csv: { "docs/levels.csv": LEVELS } }).root;
  assert.equal(
    referenceFactHolds({ csv: "docs/levels.csv", column: "balls", varies: true }, root).ok,
    true,
  );
  // target_motion: "none", "none", "horizontal sweep" -> 2. Its blanks would have made 3.
  assert.match(
    referenceFactHolds({ csv: "docs/levels.csv", column: "target_motion", varies: true }, root).why,
    /2 distinct/,
  );
});

// ── housekeeping ────────────────────────────────────────────────────────────
test("duplicate mechanic ids are a problem, and a problem is not ok", () => {
  const p = project({
    manifest: {
      mechanics: [
        { id: "a", mechanic: "m", satisfiedBy: [{ file: "x.gd", contains: "q" }] },
        { id: "a", mechanic: "m2", satisfiedBy: [{ file: "x.gd", contains: "q" }] },
      ],
    },
    files: { "x.gd": "q\n" },
  });
  const v = verdict(p);
  assert.deepEqual(v.workRemaining, []);
  assert.equal(v.ok, false, "two rows racing to describe one mechanic is not a clean derivation");
  assert.match(v.problems[0], /duplicate mechanic id "a"/);
});

test("counts cover the whole enum and sum to the statuses", () => {
  const v = verdict(project({}));
  assert.deepEqual(Object.keys(v.counts), MECHANIC_STATUSES);
  assert.equal(
    Object.values(v.counts).reduce((a, b) => a + b, 0),
    v.statuses.length,
  );
});

// ── the materiality rule is work, so `mayFinish` cannot be true while it is broken ──────────
test("FIRES: a materiality violation is outstanding work, not a report", () => {
  const p = project({
    manifest: {
      mechanics: [
        {
          id: "aim",
          mechanic: "the cannon aims",
          satisfiedBy: [{ file: "scripts/main.gd", contains: "aim_at(" }],
        },
      ],
    },
    files: { "scripts/main.gd": "func _fire():\n\tcannon.aim_at(x, y)\n" },
    materiality: false, // no engine project, no design documents — the G38 state
  });
  const v = verdict(p);
  assert.equal(byId(v, "aim").status, "implemented", "the mechanic itself is satisfied");
  assert.equal(v.ok, false, "and the run is still not clean, because the rule is broken");
  assert.equal(v.materiality.ok, false);
  const mat = v.workRemaining.filter((s) => s.id.startsWith("materiality:"));
  assert.ok(
    mat.length >= 4,
    `expected several materiality concepts outstanding, got ${mat.length}`,
  );
  assert.ok(mat.some((s) => s.id === "materiality:engineProject"));
  assert.ok(
    mat.every((s) => ["missing", "unknown"].includes(s.status)),
    "a materiality concept is never `implemented` — it is missing or undetermined",
  );
});

test("a materiality-compliant tree leaves nothing materiality-shaped outstanding", () => {
  const v = verdict(project({}));
  assert.equal(v.materiality.ok, true);
  assert.deepEqual(
    v.workRemaining.filter((s) => s.id.startsWith("materiality:")),
    [],
  );
});

// ── the visual-reference rule is work too ───────────────────────────────────
test("FIRES: a screen or animation with no declared visual-reference state is outstanding work", () => {
  // Strip the three provenance records back out of the compliant fixture and every screen the
  // flowchart names, plus its animation, becomes undetermined — which is the state EVERY existing
  // project is in today, and the reason this had to be wired here rather than left as a report.
  const p = project({});
  writeFileSync(
    join(p.root, ".playdreams/var/reference/measurements.json"),
    JSON.stringify({
      measurements: [
        UI_MEASUREMENT("M-001", "S1", "Play button"),
        UI_MEASUREMENT("M-002", "P1", "Buy button"),
      ],
    }),
  );
  const v = verdict(p);
  const vr = v.workRemaining.filter((s) => s.id.startsWith("visual-reference:"));
  assert.ok(
    vr.length >= 3,
    `expected the two screens and the animation outstanding, got ${vr.length}`,
  );
  assert.ok(vr.some((s) => s.id === "visual-reference:animation:A1 Shop slide"));
  assert.ok(
    vr.every((s) => s.status === "unknown"),
    "nobody has said anything — that is undetermined, not missing",
  );
  assert.equal(
    v.ok,
    false,
    "mayFinish cannot be true while a copied screen has no stated provenance",
  );
});

test("a compliant tree leaves nothing visual-reference-shaped outstanding", () => {
  const v = verdict(project({}));
  assert.equal(v.visualReference.ok, true);
  assert.equal(v.visualReference.animations, 1, "the recall source is stated, not silent");
  assert.deepEqual(
    v.workRemaining.filter((s) => s.id.startsWith("visual-reference:")),
    [],
  );
});

test("the template is a manifest that DECLARES and never stamps", () => {
  assert.ok(TEMPLATE.mechanics.length);
  for (const m of TEMPLATE.mechanics) {
    assert.ok(m.id && m.mechanic, "every row names what the build owes");
    assert.equal(
      m.implemented,
      undefined,
      "a status here would be a stamp — the whole point is that it is derived",
    );
    assert.equal(m.status, undefined);
  }
});
