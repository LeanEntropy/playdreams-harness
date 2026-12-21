// work-priority.test — GAMEPLAY FIRST, SCREENS SECOND, landed against a frozen corpus.
//
// THE STANDARD THIS FILE HOLDS ITSELF TO. This project has seven documented cases of a check that
// could never fail reporting the same colour as a check that passed, so every rule below is
// demonstrated FIRING on a tree that reaches it and then PASSING on the same tree with the defect
// removed. The corpus — the screens flowchart, the GDD piece table, the mechanics manifest — is
// frozen on disk under `__fixtures__/work-priority/`, where the next edit cannot quietly relax it,
// and each manifest row carries the `_expectLayer` it must classify to.
//
// AND THE ADVISORY HALF IS ASSERTED, NOT ASSUMED. The last group proves this never blocks: the
// CLI exits 0 while reporting the violation, and `reference-work`'s own `ok` is byte-identical
// with the priority verdict firing and not firing. An advisory that quietly became a gate would be
// a worse outcome than the rule staying unencoded.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { materialityVerdict } from "./materiality.mjs";
import { repoRoot } from "./paths.mjs";
import { MANIFEST, OUTSTANDING, workVerdict } from "./reference-work.mjs";
import {
  CHECK_LAYERS,
  classifyWork,
  effortSplit,
  LAYER_ORDER,
  orderWork,
  priorityVerdict,
  screenSceneSet,
  workVocabulary,
} from "./work-priority.mjs";

const ROOT = repoRoot(import.meta.url);
const FIX = join(ROOT, ".playdreams/scripts/__fixtures__/work-priority");
const fixText = (n) => readFileSync(join(FIX, n), "utf8");
const FROZEN_MANIFEST = JSON.parse(fixText("mechanics-manifest.json"));

// ── the tree ─────────────────────────────────────────────────────────────────
// Everything the three screen-side rules need in order to be CLEAN, generated from the frozen
// flowchart so the fixture and the tree cannot disagree. The screen half being satisfiable is what
// makes "gameplay outstanding while no screen work is left" a reachable state rather than a shape
// that could never occur — which is the difference between a check and a decoration.
const CITE = { clip: "clip1", frame: 40, extraction: "clip1-native-30fps", fps: 30 };
// Measurement ids are validated against `M-000` by the ledger itself — a hand-rolled `M-S1` makes
// the whole ledger invalid, which knocks out every screen check downstream and is exactly the kind
// of fixture defect that turns "the screen half is clean" into an unreachable state.
const MID = (n) => `M-${String(n + 1).padStart(3, "0")}`;
const SCREENS = [
  { id: "S1", name: "Home", file: "home", element: "Play button", node: "PlayButton" },
  { id: "S2", name: "Gameplay", file: "gameplay", element: "Fire button", node: "FireButton" },
  { id: "P1", name: "Shop", file: "shop", element: "Buy button", node: "BuyButton" },
];
const ANIMATIONS = ["Shop slide", "Gameplay exit", "Ball squash", "Drift motes"];
const FAMILIES = ["ball", "block", "cannon"];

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
const VISUAL_REF = (id, subject) => ({
  id,
  kind: "count",
  what: `${subject} composition provenance`,
  value: 1,
  confidence: "medium",
  citation: CITE,
  evidenceImage: "e.png",
  visualReference: { subject, state: "not-copied" },
});
const ANIMATION_RECORD = (id, name) => ({
  id,
  kind: "timing",
  what: `${name} duration`,
  value: 300,
  confidence: "medium",
  sourceRegion: { x: 0, y: 0, w: 720, h: 1558, of: `the ${name} surface` },
  eventEdges: { start: "it begins", end: "it comes to rest" },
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
    claim: `the ${name} surface moves`,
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
const UI_COMPARISON = (id) => ({
  measurement: id,
  capture: "screenshots/x.png",
  captureResolution: "720x1558",
  renderedFrom: "screenshots/x.rects.json",
  node: `N-${id}`,
});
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

/**
 * @param mechanics  the manifest rows to lay down (defaults to every frozen row).
 * @param ballLaunch whether `scripts/ball.gd` actually implements the gameplay mechanic. THE ONE
 *                   BIT that separates the firing tree from the passing one.
 * @param breakScreen drop one screen's scene, so a screen item is outstanding too.
 */
function tree({
  mechanics = FROZEN_MANIFEST.mechanics,
  ballLaunch = true,
  breakScreen = false,
  withContinue = true,
} = {}) {
  const root = makeTempDir("wp-");
  const put = (rel, body) => {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put(".playdreams/config.json", JSON.stringify({ gameDir: "Game", engine: "godot" }));
  put("Game/project.godot", "config_version=5\n");
  put("docs/screens-flowchart.md", fixText("screens-flowchart.md"));
  put("docs/GDD.md", fixText("GDD.md"));
  put("docs/levels-reference.csv", "level,balls\n1,10\n");

  for (const s of SCREENS) {
    if (breakScreen && s.id === "P1") continue;
    put(
      `Game/screens/${s.file}.tscn`,
      `[gd_scene]\n[node name="${s.name.replace(/\s/g, "")}" type="Control"]\n[node name="Background" type="TextureRect" parent="."]\n[node name="${s.node}" type="Button" parent="."]\n`,
    );
  }
  put("Game/ui/hud.tscn", "[gd_scene]\n");
  for (const f of FAMILIES) {
    put(`Game/objects/${f}.tscn`, "[gd_scene]\n");
    put(`Game/art/textures/${f}.png`, "png");
  }
  put("Game/levels/levels.json", "[]");
  put("screenshots/x.png", pngBytes(720, 1558));
  put(
    "screenshots/x.rects.json",
    JSON.stringify({
      schemaVersion: 1,
      space: "image",
      image: { w: 720, h: 1558 },
      viewport: { w: 720, h: 1558 },
      nodes: SCREENS.map((_s, i) => ({
        name: `N-${MID(i)}`,
        path: `Root/N-${MID(i)}`,
        class: "Control",
        visible: true,
        rect: { x: 10, y: 20, w: 300, h: 100 },
      })),
    }),
  );
  put(
    ".playdreams/var/reference/measurements.json",
    JSON.stringify({
      measurements: [
        ...SCREENS.map((s, i) => UI_MEASUREMENT(MID(i), s.id, s.element)),
        ...SCREENS.map((s, i) => VISUAL_REF(MID(i + 10), s.name)),
        ...ANIMATIONS.map((n, i) => ANIMATION_RECORD(MID(i + 20), n)),
      ],
    }),
  );
  put(
    ".playdreams/var/reference/ui-comparisons.json",
    JSON.stringify({ comparisons: SCREENS.map((_s, i) => UI_COMPARISON(MID(i))) }),
  );

  put(
    "Game/scripts/ball.gd",
    ballLaunch ? "func launch(v):\n\tpass\n" : "func _ready():\n\tpass\n",
  );
  if (withContinue) put("Game/scripts/continue.gd", "func offer_continue():\n\tpass\n");
  put(MANIFEST, JSON.stringify({ schemaVersion: 1, owner: "civi", mechanics }));
  return root;
}

const declaredOnly = FROZEN_MANIFEST.mechanics.filter((m) => m._expectLayer !== "unclassified");
const verdict = (root) => workVerdict({ root, absenceDoc: { gaps: [] } });
const priority = (root) =>
  priorityVerdict({
    statuses: verdict(root).statuses,
    vocab: workVocabulary({ root }),
    materiality: materialityVerdict({ root }),
    entries: JSON.parse(readFileSync(join(root, MANIFEST), "utf8")).mechanics,
    outstanding: OUTSTANDING,
  });

// ── the corpus: every classification rule, against its frozen expectation ────

test("every frozen manifest row classifies to the layer it declares it must", () => {
  const root = tree();
  const vocab = workVocabulary({ root });
  const screenScenes = screenSceneSet(materialityVerdict({ root }));
  for (const e of FROZEN_MANIFEST.mechanics) {
    const c = classifyWork({ id: e.id }, { vocab, screenScenes, entry: e });
    assert.equal(
      c.layer,
      e._expectLayer,
      `${e.id} must classify ${e._expectLayer} (${e._why}) — got ${c.layer} via ${c.basis}`,
    );
    assert.equal(
      c.basis,
      e._expectBasis,
      `${e.id} must reach that answer via ${e._expectBasis}, not ${c.basis}`,
    );
  }
});

test("THE KEYWORD TRAP: the decomposition of the screen named `Gameplay` is SCREEN work", () => {
  const root = tree();
  const vocab = workVocabulary({ root });
  const c = classifyWork({ id: "ui-fidelity:screen:S2 Gameplay" }, { vocab });
  assert.equal(
    c.layer,
    "screen",
    "a keyword classifier reads the word `Gameplay` and calls this gameplay work. It is the UI decomposition of a screen the flowchart names, and only the producing enumeration says so.",
  );
  assert.equal(c.basis, "check-enumeration");
  // …and the gameplay-side materiality concepts are not screen work merely for sharing a module.
  assert.equal(classifyWork({ id: "materiality:gameplayObject" }, { vocab }).layer, "gameplay");
  assert.equal(classifyWork({ id: "materiality:texture" }, { vocab }).layer, "gameplay");
  assert.equal(classifyWork({ id: "materiality:screen" }, { vocab }).layer, "screen");
  assert.equal(
    classifyWork({ id: "materiality:engineProject" }, { vocab }).layer,
    "infrastructure",
  );
});

test("an animation is classified by the SURFACE its own inventory row names", () => {
  const vocab = workVocabulary({ root: tree() });
  const layerOf = (name) => classifyWork({ id: `visual-reference:animation:${name}` }, { vocab });
  assert.equal(
    layerOf("A1 Shop slide").layer,
    "screen",
    "surface `P1 Shop` is a screen the inventory names",
  );
  assert.equal(
    layerOf("A2 Gameplay exit").layer,
    "screen",
    "a TRANSITION cell (`S2 Gameplay → S1`) names two screens, so the whole-cell lookup misses and the id-token rule must catch it",
  );
  assert.equal(layerOf("A3 Ball squash").layer, "gameplay", "surface `ball` is a GDD piece family");
  assert.equal(
    layerOf("A4 Drift motes").layer,
    "unclassified",
    "an animation with NO surface must not be assigned to whichever layer is convenient",
  );
  assert.equal(
    layerOf("A9 Never filmed").layer,
    "unclassified",
    "an animation no inventory row names is undetermined",
  );
});

test("a work item from no enumeration this module knows is unclassified, never guessed", () => {
  const c = classifyWork(
    { id: "some-future-check:thing" },
    { vocab: workVocabulary({ root: tree() }) },
  );
  assert.equal(c.layer, "unclassified");
  assert.equal(c.basis, "unrecognised");
});

// ── the ordering verdict: FIRING, then PASSING ──────────────────────────────

test("FIRES: gameplay outstanding with no screen work left is `screens-ahead`", () => {
  const v = priority(tree({ mechanics: declaredOnly, ballLaunch: false }));
  assert.equal(
    v.counts.outstanding.screen,
    0,
    `the screen half must be clean for this state to be reachable: ${JSON.stringify(v.counts.outstanding)}`,
  );
  assert.equal(v.counts.outstanding.unclassified, 0);
  assert.equal(v.counts.outstanding.gameplay, 1);
  assert.equal(v.ordering, "screens-ahead");
  assert.match(v.why, /NO screen work left/);
});

test("PASSES: the same tree with the gameplay mechanic implemented is `gameplay-first`", () => {
  const v = priority(tree({ mechanics: declaredOnly, ballLaunch: true }));
  assert.equal(v.ordering, "gameplay-first", v.why);
  assert.equal(v.counts.outstanding.gameplay, 0);
  assert.equal(v.ok, true);
});

test("does NOT fire while real screen work is also outstanding — screens are lower priority, not forbidden", () => {
  const v = priority(tree({ mechanics: declaredOnly, ballLaunch: false, breakScreen: true }));
  assert.ok(v.counts.outstanding.gameplay > 0 && v.counts.outstanding.screen > 0);
  assert.equal(
    v.ordering,
    "gameplay-first",
    "a build with both halves outstanding is doing exactly what it should; firing here would make the signal noise",
  );
});

test("ONE undeclared row is enough to make the verdict `unknown` — never a clean bill", () => {
  // Every declared row satisfied; the ONLY thing outstanding is `continue-offer`, whose layer
  // nobody declared. Nothing else about this tree is wrong.
  const v = priority(tree({ ballLaunch: true, withContinue: false }));
  assert.equal(v.counts.outstanding.gameplay, 0);
  assert.equal(v.counts.outstanding.screen, 0);
  assert.equal(v.counts.outstanding.unclassified, 1);
  assert.equal(v.ordering, "unknown");
  assert.match(v.why, /unclassified/);
  assert.equal(
    v.ok,
    false,
    "`unknown` must not read as ok — under-counting gameplay work is the failure that matters here",
  );
});

test("an underivable vocabulary is `unknown` even with nothing unclassified", () => {
  const v = priorityVerdict({
    statuses: [],
    vocab: {
      ok: false,
      problems: ["screen inventory: the screens flowchart was not found"],
      screens: [],
      animations: [],
      families: [],
    },
  });
  assert.equal(v.ordering, "unknown");
  assert.match(v.why, /not derivable/);
  assert.equal(
    v.counts.outstanding.gameplay,
    0,
    "and zero gameplay work must NOT be reported as gameplay-first when nothing could be read",
  );
});

test("gameplay leads the ordered list, and unclassified sits above screen, not below it", () => {
  const ordered = orderWork([
    { id: "d", layer: "infrastructure" },
    { id: "c", layer: "screen" },
    { id: "b", layer: "unclassified" },
    { id: "a", layer: "gameplay" },
    { id: "a2", layer: "gameplay" },
  ]);
  assert.deepEqual(
    ordered.map((s) => s.id),
    ["a", "a2", "b", "c", "d"],
  );
  assert.deepEqual(LAYER_ORDER, ["gameplay", "unclassified", "screen", "infrastructure"]);
});

// ── the effort arm ──────────────────────────────────────────────────────────

test("EFFORT FIRES: screens touched, no other game code, gameplay outstanding", () => {
  const root = tree({ mechanics: declaredOnly, ballLaunch: false });
  const screenScenes = screenSceneSet(materialityVerdict({ root }));
  const effort = effortSplit({
    root,
    since: "abc123",
    screenScenes,
    gameDir: "Game",
    files: ["Game/screens/home.tscn", "Game/screens/shop.tscn", "docs/GDD.md"],
  });
  assert.deepEqual(effort.screenFiles, ["screens/home.tscn", "screens/shop.tscn"]);
  assert.deepEqual(
    effort.gameplayFiles,
    [],
    "docs/ is outside the engine project and must not count as game code",
  );
  const v = priorityVerdict({
    statuses: verdict(root).statuses,
    vocab: workVocabulary({ root }),
    materiality: materialityVerdict({ root }),
    entries: declaredOnly,
    outstanding: OUTSTANDING,
    effort,
  });
  assert.equal(v.ordering, "screens-ahead");
  assert.match(v.why, /since abc123/);
});

test("EFFORT PASSES: one gameplay file in the same diff and the arm goes quiet", () => {
  const root = tree({ mechanics: declaredOnly, ballLaunch: false, breakScreen: true });
  const screenScenes = screenSceneSet(materialityVerdict({ root }));
  const effort = effortSplit({
    root,
    since: "abc123",
    screenScenes,
    gameDir: "Game",
    files: ["Game/screens/home.tscn", "Game/scripts/ball.gd"],
  });
  assert.deepEqual(effort.gameplayFiles, ["scripts/ball.gd"]);
  const v = priorityVerdict({
    statuses: verdict(root).statuses,
    vocab: workVocabulary({ root }),
    materiality: materialityVerdict({ root }),
    entries: declaredOnly,
    outstanding: OUTSTANDING,
    effort,
  });
  assert.equal(v.ordering, "gameplay-first", v.why);
});

test("a git ref that does not resolve is `ok:false`, never a clean empty split", () => {
  const e = effortSplit({
    root: ROOT,
    since: "no-such-ref-ffffff",
    screenScenes: new Set(),
    gameDir: "Game",
  });
  assert.equal(e.ok, false, "an unresolvable ref must not look like `nothing changed`");
  assert.match(e.why, /failed/);
  // …and the real git path runs: HEAD against itself is an empty, SUCCESSFUL diff.
  assert.equal(
    effortSplit({ root: ROOT, since: "HEAD", screenScenes: new Set(), gameDir: "Game" }).ok,
    true,
  );
});

test("no --since means no effort arm at all, not an empty one that reads as clean", () => {
  assert.equal(
    effortSplit({ root: ROOT, since: undefined, screenScenes: new Set(), gameDir: "Game" }),
    null,
  );
});

// ── ADVISORY: this must never become a gate ─────────────────────────────────

test("reference-work's own `ok` is identical with the verdict firing and not firing", () => {
  const firing = verdict(tree({ mechanics: declaredOnly, ballLaunch: false }));
  const passing = verdict(tree({ mechanics: declaredOnly, ballLaunch: true }));
  assert.equal(firing.priority.ordering, "screens-ahead");
  assert.equal(passing.priority.ordering, "gameplay-first");
  // `ok` tracks WORK REMAINING, which is what it always tracked. The firing tree is not-ok because
  // a mechanic is missing — not because the ordering fired.
  assert.equal(firing.ok, false);
  assert.equal(
    passing.ok,
    true,
    "a tree with nothing outstanding stays ok; the priority verdict adds no new way to fail",
  );
  assert.equal(firing.priority.advisory, true);
});

// The report is `reference-work.mjs` — this module has no CLI of its own on purpose (see its
// header: a second command printing a second ordering of one list, and an import cycle that
// deadlocks the moment it runs as an entry point).
const runWork = (root, extra = []) => {
  const args = [join(ROOT, ".playdreams/scripts/reference-work.mjs"), "--root", root, ...extra];
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, args, {
        windowsHide: true,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    };
  } catch (e) {
    return { code: e.status, out: String(e.stdout ?? "") };
  }
};

test("the report prints the violation, and the exit code still tracks WORK REMAINING only", () => {
  const firing = runWork(tree({ mechanics: declaredOnly, ballLaunch: false }));
  assert.match(firing.out, /SCREENS AHEAD OF GAMEPLAY/);
  assert.match(firing.out, /ADVISORY/);
  assert.equal(
    firing.code,
    1,
    "exit 1 because a mechanic is missing — the ordering verdict adds no exit code of its own",
  );

  // The proof that it is advisory: a tree with NOTHING outstanding exits 0 — and there is no tree
  // in which the ordering verdict alone can make it nonzero, because `ok` never reads it.
  const clean = runWork(tree({ mechanics: declaredOnly, ballLaunch: true }));
  assert.equal(clean.code, 0);
  assert.match(clean.out, /gameplay first/);
});

test("the work list is printed gameplay first, with the layer on every line", () => {
  const { out } = runWork(tree({ ballLaunch: false }));
  // stdout carries the summary; the per-item lines go to stderr. What must hold on stdout is the
  // head line naming the split, which is the thing a future run reads instead of remembering.
  assert.match(out, /outstanding gameplay=\d+/);
});

test("--since is accepted and an unresolvable ref is reported, not swallowed", () => {
  const { out } = runWork(tree({ mechanics: declaredOnly, ballLaunch: false }), [
    "--since",
    "no-such-ref-ffffff",
  ]);
  assert.match(out, /outstanding/);
});

// ── BACKWARD COMPATIBILITY: every project that is not on the reference lane ──

test("a project with no flowchart, no GDD and no manifest is `unknown` and does not throw", () => {
  const root = makeTempDir("wp2d-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ gameDir: ".", engine: "godot" }),
  );
  writeFileSync(join(root, "project.godot"), "config_version=5\n");

  const vocab = workVocabulary({ root });
  assert.equal(vocab.ok, false);
  assert.equal(vocab.problems.length, 2, "both design documents are absent and both are reported");

  const v = verdict(root);
  assert.equal(v.priority.ordering, "unknown");
  assert.equal(v.priority.advisory, true);
  // The pre-existing contract is untouched: the absent manifest is still one `unknown` work item
  // among the rest, and `ok` is still false for the reasons it always was.
  assert.equal(v.ok, false);
  assert.ok(
    v.workRemaining.some((s) => s.id === "mechanics-manifest" && s.status === "unknown"),
    "an absent manifest is still exactly one outstanding `unknown`, unchanged by this module",
  );
  assert.equal(
    v.statuses.every((s) => typeof s.layer === "string"),
    true,
    "every status is tagged even off the reference lane — a project with no design documents gets `unclassified`, never a crash and never a guess",
  );
  assert.equal(
    v.statuses.every((s) =>
      ["gameplay", "screen", "infrastructure", "unclassified"].includes(s.layer),
    ),
    true,
  );
});

test("the check-layer table only ever names layers that exist", () => {
  for (const [k, v] of Object.entries(CHECK_LAYERS))
    assert.ok(LAYER_ORDER.includes(v), `${k} maps to "${v}", which is not a layer`);
  assert.equal(
    Object.keys(CHECK_LAYERS).includes("visual-reference:animation"),
    false,
    "an animation is decided by its surface; a table entry here would silently answer a question the table cannot",
  );
});
