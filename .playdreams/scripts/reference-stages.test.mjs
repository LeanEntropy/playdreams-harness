import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { stageState } from "./reference-stages.mjs";

const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
const GOOD_ABSENCE = {
  schemaVersion: 1,
  sweepFps: 30,
  extraction: "clip1-native-30fps",
  screens: [{ id: "gameplay", citation: cite }],
  gaps: [
    {
      id: "tray",
      question: "how many slots?",
      limitKind: "coverage",
      remedy: "film it",
      disposition: "supplied",
    },
  ],
  families: [
    {
      id: "tile-face",
      coverageArgument: {
        rule: "uncovered to be tapped",
        dischargingEvent: "cleared level",
        citation: cite,
      },
    },
  ],
};
// The ui-element record is here and not in the materiality block because THE UI-FIDELITY RULE reads
// this same ledger: a fixture whose ledger holds no element box would leave every screen unmeasured,
// and these tests are statements about the route result, not about UI fidelity.
const GOOD_MEASUREMENTS = {
  measurements: [
    {
      id: "M-001",
      what: "tray slots",
      value: 4,
      kind: "count",
      citation: cite,
      evidenceImage: "e.png",
    },
    {
      id: "M-002",
      what: "Play button box on Home",
      kind: "ui-element",
      screen: "S1",
      element: "Play button",
      role: "button",
      box: { x: 10, y: 20, w: 300, h: 100 },
      resolution: "720x1558",
      citation: cite,
      evidenceImage: "e.png",
    },
    // THE VISUAL-REFERENCE RULE's compliant minimum (reference-provenance.mjs), laid down for the
    // same reason the ui-element record above is: without a state for the screen the flowchart
    // names and for the animation its inventory names, every fixture here would carry provenance
    // work and the tests would stop being statements about the route result. The violating cases
    // live in reference-provenance.test.mjs, where they are the subject.
    {
      id: "M-003",
      what: "Home composition provenance",
      value: 1,
      kind: "count",
      confidence: "medium",
      citation: cite,
      evidenceImage: "e.png",
      visualReference: { subject: "Home", state: "no-reference-in-footage", gapKind: "coverage" },
    },
    {
      id: "M-004",
      what: "Home fade-in duration",
      value: 200,
      kind: "timing",
      confidence: "medium",
      sourceRegion: { x: 0, y: 0, w: 720, h: 1558, of: "the Home screen" },
      eventEdges: {
        start: "the first pixel of Home appears",
        end: "the fade reaches full opacity",
      },
      citation: cite,
      evidenceImage: "e.png",
      visualReference: {
        subject: "Home fade-in",
        state: "no-reference-in-footage",
        gapKind: "coverage",
      },
      animation: {
        name: "Home fade-in",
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
        claim: "the Home screen fades in rather than cutting",
        samplingModel: "continuous",
        eventTimescaleMs: 100,
        cycleTimescaleMs: 200,
        timescaleBasis: "assumed",
        sampleFrames: Array.from(
          { length: 13 },
          (_, i) => `clip1__native30__f_${String(40 + i).padStart(5, "0")}.png`,
        ),
        spanMs: 400,
        intervalMs: 33.333,
      },
    },
  ],
};
// The rendered rect is READ from the capture-time node-rect dump, never typed.
const GOOD_UI_COMPARISONS = {
  comparisons: [
    {
      measurement: "M-002",
      capture: "screenshots/x.png",
      captureResolution: "720x1558",
      renderedFrom: "screenshots/x.rects.json",
      node: "PlayButton",
    },
  ],
};
const GOOD_UI_RECTS = {
  schemaVersion: 1,
  space: "image",
  image: { w: 720, h: 1558 },
  viewport: { w: 720, h: 1558 },
  nodes: [
    {
      name: "PlayButton",
      path: "Root/PlayButton",
      class: "Button",
      visible: true,
      rect: { x: 10, y: 20, w: 300, h: 100 },
    },
  ],
};

// A manifest whose one mechanic is satisfied — the "nothing outstanding" baseline, so a
// test about the route result is testing the route result and not the absence of a file.
const DONE_MANIFEST = {
  mechanics: [
    {
      id: "fire",
      mechanic: "a tap fires one ball",
      satisfiedBy: [{ file: "scripts/main.gd", contains: "func _fire" }],
    },
  ],
};
const FIRE_GD = "func _fire():\n\tpass\n";

/** A byte-correct PNG header — the capture the comparison ledger opens. */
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
  absence = GOOD_ABSENCE,
  measurements = GOOD_MEASUREMENTS,
  result = null,
  manifest = DONE_MANIFEST,
  gameFiles = { "scripts/main.gd": FIRE_GD },
  // `workRemaining` also carries THE MATERIALITY RULE, derived from the design documents and the
  // engine project rather than from the manifest. Every fixture therefore lays a compliant
  // minimum, so the tests below stay statements about the route result and the mechanics manifest.
  materiality = true,
} = {}) {
  const root = makeTempDir("stages-");
  mkdirSync(join(root, ".playdreams/var/reference"), { recursive: true });
  mkdirSync(join(root, "results"), { recursive: true });
  mkdirSync(join(root, "Game/scripts"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ gameDir: "Game", engine: "godot" }),
  );
  if (materiality) {
    const put = (rel, body) => {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), body);
    };
    put("Game/project.godot", "config_version=5\n");
    put(
      "docs/screens-flowchart.md",
      [
        "| # | Screen / popup | Kind | Status |",
        "|---|---|---|---|",
        "| S1 | **Home** | full screen | `[observed]` |",
        "",
        "### S1 — Home `[observed]`",
        "",
        "| Element | Position |",
        "|---|---|",
        "| Play button | centre |",
        "",
        "## Animation inventory",
        "",
        "| # | Animation | Kind | Surface |",
        "|---|---|---|---|",
        "| A1 | **Home fade-in** | screen transition | S1 Home |",
      ].join("\n"),
    );
    put("docs/GDD.md", "The gameplay HUD.\n\n| Piece | Shape |\n|---|---|\n| tile | box |\n");
    // Every `[node …]` line declares a type or a parent — text that merely reads like a node
    // declaration is not one, which is how a "screen" whose nodes were comments read as decomposed.
    put(
      "Game/screens/home.tscn",
      '[gd_scene]\n[node name="Home" type="Control"]\n[node name="Background" type="TextureRect" parent="."]\n[node name="PlayButton" type="Button" parent="."]\n',
    );
    put(".playdreams/var/reference/ui-comparisons.json", JSON.stringify(GOOD_UI_COMPARISONS));
    // The comparison ledger OPENS its captures and requires the file's own pixel dimensions to
    // equal the declared captureResolution, so the capture has to actually be there.
    put("screenshots/x.png", pngBytes(720, 1558));
    put("screenshots/x.rects.json", JSON.stringify(GOOD_UI_RECTS));
    put("Game/ui/hud.tscn", "[gd_scene]\n");
    put("Game/objects/tile.tscn", "[gd_scene]\n");
    put("Game/art/textures/tile.png", "png");
    put("Game/levels/levels.json", "[]");
  }
  if (absence)
    writeFileSync(
      join(root, ".playdreams/var/reference/absence-list.json"),
      JSON.stringify(absence),
    );
  if (measurements)
    writeFileSync(
      join(root, ".playdreams/var/reference/measurements.json"),
      JSON.stringify(measurements),
    );
  if (manifest)
    writeFileSync(
      join(root, ".playdreams/var/reference/mechanics-manifest.json"),
      JSON.stringify(manifest),
    );
  if (result) writeFileSync(join(root, "results/reference-route.json"), JSON.stringify(result));
  for (const [rel, body] of Object.entries(gameFiles)) writeFileSync(join(root, "Game", rel), body);
  return root;
}

// A stage happened if its artifact exists and validates. That is the whole rule.
test("PASSES: both artifacts present and valid", () => {
  const s = stageState({ root: project() });
  assert.equal(s.productionMayStart, true);
  assert.deepEqual(s.blockers, []);
  assert.equal(s.artifacts.absenceList.valid, true);
  assert.equal(s.artifacts.measurements.valid, true);
});

test("FIRES: no absence list at all", () => {
  const s = stageState({ root: project({ absence: null }) });
  assert.equal(s.productionMayStart, false);
  assert.match(s.blockers.join("\n"), /no absence list at .* production may not start without one/);
  assert.equal(s.artifacts.absenceList.present, false);
});

test("FIRES: an absence list that does not permit production", () => {
  const open = structuredClone(GOOD_ABSENCE);
  open.gaps[0].disposition = "requested"; // asking is not answering
  const s = stageState({ root: project({ absence: open }) });
  assert.equal(s.productionMayStart, false);
  assert.match(s.blockers.join("\n"), /does not permit production/);
});

test("FIRES: a measurement ledger that does not validate", () => {
  const bad = { measurements: [{ id: "M-001" }] };
  const s = stageState({ root: project({ measurements: bad }) });
  assert.equal(s.productionMayStart, false);
  assert.match(s.blockers.join("\n"), /the measurement ledger does not validate/);
  assert.match(s.blockers.join("\n"), /the brief rests on these numbers/);
});

test("FIRES: an absent measurement ledger is not an empty one", () => {
  const s = stageState({ root: project({ measurements: null }) });
  assert.equal(s.productionMayStart, false);
  assert.equal(s.artifacts.measurements.present, false);
});

// mayFinish and the terminal status come from the route result, not from a stamp.
test("mayFinish and terminal are read from the route result", () => {
  assert.equal(stageState({ root: project() }).mayFinish, false, "no result yet");
  assert.equal(stageState({ root: project() }).terminal, "not-run");

  const verified = project({ result: { ok: true, mayClaimVerified: true } });
  assert.equal(stageState({ root: verified }).mayFinish, true);
  assert.equal(stageState({ root: verified }).terminal, "done");

  const unvalidated = project({ result: { ok: true, mayClaimVerified: false } });
  assert.equal(stageState({ root: unvalidated }).mayFinish, true);
  assert.equal(
    stageState({ root: unvalidated }).terminal,
    "done-unvalidated",
    "completing is not being verified",
  );

  const failed = project({ result: { ok: false, mayClaimVerified: false } });
  assert.equal(stageState({ root: failed }).mayFinish, false);
});

// ── the third derivation: what the design says the build does not have ──────
// The route stopped at every phase boundary and `mayFinish` went true over a written,
// agreed, unimplemented spec. A finished route is not "the last step ran".
test("FIRES: work remaining forces mayFinish false even on a passing route result", () => {
  const root = project({
    result: { ok: true, mayClaimVerified: true },
    manifest: {
      mechanics: [
        {
          id: "aiming",
          mechanic: "the cannon aims",
          satisfiedBy: [{ file: "scripts/main.gd", contains: "aim_at(" }],
        },
      ],
    },
  });
  const s = stageState({ root });
  assert.equal(s.workRemaining.length, 1);
  assert.equal(s.workRemaining[0].status, "missing");
  assert.equal(
    s.mayFinish,
    false,
    "the loop ends when nothing is outstanding, not when the last step ran",
  );
  assert.equal(
    s.terminal,
    "done",
    "the route result still says what IT says — the two are not the same claim",
  );
  assert.equal(
    s.productionMayStart,
    true,
    "outstanding work is the normal state of a build; it blocks finishing, not starting",
  );
});

test("mayFinish returns once the outstanding mechanic is in the code", () => {
  const root = project({
    result: { ok: true, mayClaimVerified: true },
    manifest: {
      mechanics: [
        {
          id: "aiming",
          mechanic: "the cannon aims",
          satisfiedBy: [{ file: "scripts/main.gd", contains: "aim_at(" }],
        },
      ],
    },
    gameFiles: { "scripts/main.gd": "func _fire():\n\tcannon.aim_at(x, y)\n" },
  });
  const s = stageState({ root });
  assert.deepEqual(s.workRemaining, []);
  assert.equal(s.mayFinish, true);
});

// THE MATERIALITY RULE holds mayFinish open on its own. The G38 state — a passing route result,
// every named mechanic implemented, and not one screen, object or texture on disk — must not be
// able to reach "finished". This is the assertion that makes the rule enforcement and not prose.
test("FIRES: a materiality violation alone forces mayFinish false on an otherwise done route", () => {
  const root = project({ result: { ok: true, mayClaimVerified: true }, materiality: false });
  const s = stageState({ root });
  assert.equal(s.work.materiality.ok, false);
  const mat = s.workRemaining.filter((w) => w.id.startsWith("materiality:"));
  assert.ok(
    mat.length >= 4,
    `expected the whole rule outstanding, got ${mat.map((m) => m.id).join(", ")}`,
  );
  // Only the derived rules are outstanding — no mechanic is. Dropping the design documents takes UI
  // fidelity AND the visual-reference state down with materiality (all three read the screens
  // flowchart), which is correct and is why the assertion names the set rather than materiality
  // alone. With no flowchart there is no screen inventory and no animation inventory, so the
  // provenance check reports that it knows nothing — which is the intended answer, not a bug.
  assert.equal(
    s.workRemaining.filter((w) => !/^(materiality|ui-fidelity|visual-reference):/.test(w.id))
      .length,
    0,
    "no MECHANIC is outstanding here — the derived rules are doing all the work",
  );
  assert.equal(
    s.mayFinish,
    false,
    "a game that exists only at runtime may not reach a finished state",
  );
  assert.equal(
    s.productionMayStart,
    true,
    "and it blocks FINISHING, never starting — scaffolding must stay unblocked",
  );
});

// THE UI-FIDELITY RULE holds mayFinish open ON ITS OWN, and this is the case a pixel comparison
// could never catch: every artifact materiality asks for exists, the route result says PASS, and the
// Home screen is one node — a pasted screenshot that would match the reference perfectly.
test("FIRES: a UI-fidelity violation alone forces mayFinish false on an otherwise done route", () => {
  const root = project({
    result: { ok: true, mayClaimVerified: true },
    gameFiles: {
      "scripts/main.gd": FIRE_GD,
      "screens/home.tscn": '[gd_scene]\n[node name="Home" type="TextureRect"]\n',
    },
  });
  const s = stageState({ root });
  assert.equal(s.work.materiality.ok, true, "materiality is satisfied — the scene exists");
  assert.equal(s.work.uiFidelity.ok, false);
  const ui = s.workRemaining.filter((w) => w.id.startsWith("ui-fidelity:"));
  assert.equal(s.workRemaining.length, ui.length, "UI fidelity is doing all the work here");
  assert.match(ui.map((w) => w.why).join("\n"), /one picture, not a screen/);
  assert.equal(s.mayFinish, false);
});

test("FIRES: no mechanics manifest at all — an unasked question is not an empty answer", () => {
  const s = stageState({
    root: project({ result: { ok: true, mayClaimVerified: true }, manifest: null }),
  });
  assert.equal(s.artifacts.mechanicsManifest.present, false);
  assert.equal(s.workRemaining[0].status, "unknown");
  assert.equal(s.mayFinish, false);
});

test("a de-scoped feature does not hold mayFinish open", () => {
  const absence = structuredClone(GOOD_ABSENCE);
  absence.gaps.push({
    id: "booster-effects",
    question: "what do boosters do?",
    limitKind: "coverage",
    remedy: "film a booster being used",
    disposition: "declined-by-user",
    loadBearing: false,
    notLoadBearingBecause: "v1 ships no boosters",
    scopeReduction: "DROPPED FROM v1: all boosters and power-ups.",
  });
  const s = stageState({
    root: project({
      absence,
      result: { ok: true, mayClaimVerified: true },
      manifest: {
        mechanics: [
          {
            id: "boosters",
            mechanic: "booster selection and effects",
            descopedBy: "booster-effects",
          },
        ],
      },
    }),
  });
  assert.deepEqual(s.workRemaining, []);
  assert.equal(s.mayFinish, true);
  assert.equal(s.work.counts.descoped, 1);
});

test("every blocker says WHY — a bare false is the kind of answer people work around", () => {
  const s = stageState({ root: project({ absence: null, measurements: null }) });
  assert.equal(s.blockers.length, 2);
  for (const b of s.blockers) assert.ok(b.length > 40, b);
});
