#!/usr/bin/env node
// ui-fidelity — THE UI-FIDELITY RULE, made decidable. A SCREEN THAT EXISTS BUT DOES NOT MATCH IS
// NOT DONE — AND A SCREEN THAT MATCHES BUT IS ONE FLAT IMAGE IS WORSE.
//
//   node .playdreams/scripts/ui-fidelity.mjs [--root <dir>] [--docs <dir>]
//        [--measurements <file>] [--comparisons <file>] [--tolerance <px>] [--json <out>]
//   node .playdreams/scripts/ui-fidelity.mjs --template     # a comparison-record skeleton
//
// THE RULE (director, 2026-08-15): "I want the screens and popups to look as close as possible to
// the ones in the reference game. location of UI elements, fonts face, size, and color, background
// art, buttons etc." — and, on what the route is for: "It DOES need to break and understand the
// elements correctly so they could be reskinned easily later (priority 1) but also have the
// generated initial skin be as close as possible to the game in the video (priority 2)."
//
// THE TWO PRIORITIES, AND THE TRAP BETWEEN THEM. A flat screenshot pasted as a background scores
// 100% on visual fidelity and ZERO on the capability: it would look identical to the reference and
// be completely worthless — nothing reskinnable, nothing understood. A naive pixel comparison
// PASSES it. So this check asserts DECOMPOSITION FIRST and never reaches the pixel comparison until
// the screen is made of individually addressable parts.
//
// EXPECTATIONS ARE DERIVED, NEVER LISTED HERE. The screens and popups come from the screens
// flowchart's inventory table (the same one materiality.mjs reads); the ELEMENTS of each come from
// that screen's own `| Element | … |` table in the flowchart's detail section.
//
// IT ENFORCES RECALL, NOT ONLY PRECISION — and the recall is now ONE-TO-ONE. The first version of
// this file matched with a bidirectional substring and consumed nothing, so ONE measurement
// `element: "badge"` and ONE node `Badge` satisfied BOTH `Coin badge` and `Lives badge`, and the
// report read "decomposed into 2 individually addressable element(s)" — a false statement of fact,
// exit 0. Nobody had to lie: generic naming was enough. Assignment is in `name-match.mjs` now, and
// every artifact satisfies AT MOST ONE element.
//
// FAIL CLOSED, AND THIS IS THE WHOLE POINT. No element table, no measurements, no comparison, an
// unknown engine, NO ENGINE PROJECT, an unreadable flowchart — every one is a VIOLATION carrying
// `epistemic: "unknown"`, because a status a downstream consumer might one day treat as benign is
// a prose guarantee, and this project's gap log is a catalogue of prose guarantees failing.
// `tree-convention-gate.mjs` did `if (!isEngineProject) return {block:false}` and was inert for
// this project's entire life (G36). "NOTHING WAS CHECKED" MUST NEVER LOOK LIKE "EVERYTHING PASSED".
//
// THE CEILING, STATED. This check derives its expectations from the flowchart's element tables. A
// screen whose table lists 3 of its 9 real elements passes cleanly at 3/3. NOTHING HERE FIXES THAT
// — it is the honest ceiling of deriving expectations from a document, and it needs no defect and
// no bad intent. The element tables are an input, and the report says how many screens have one.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gameDirRel, projectEngine, readConfig, readScopeState } from "./game-dir.mjs";
import { ENGINE_ARTIFACTS, findDocs, screenInventory, walkFiles } from "./materiality.mjs";
import { matchScenes } from "./name-match.mjs";
import { loadMeasurements, measurementsVerdict } from "./reference-measurements.mjs";
import { comparisonIndex, TEMPLATE } from "./ui-comparison.mjs";
import { NODE_PATTERNS } from "./ui-scene.mjs";
import {
  concept,
  elementInventory,
  isUnknown,
  STAGES,
  screenVerdict,
} from "./ui-screen-verdict.mjs";

export const SCHEMA_VERSION = 1;
export const MEASUREMENTS = ".playdreams/var/reference/measurements.json";
export const COMPARISONS = ".playdreams/var/reference/ui-comparisons.json";
export {
  comparisonIndex,
  comparisonProblems,
  declaredUncertainty,
  derivedDelta,
  effectiveBoxTolerance,
  TEMPLATE,
  UNCERTAINTY_FIELDS,
} from "./ui-comparison.mjs";
export { NODE_PATTERNS, parseResolution, sceneNodes } from "./ui-scene.mjs";
export {
  elementInventory,
  FULL_BLEED_COVERAGE,
  MIN_SEPARABLE_NODES,
  screenVerdict,
} from "./ui-screen-verdict.mjs";

// THE LEVEL-855 PRECEDENT: 13 landmarks, <=6 px worst case. A measured precedent on one 2D corpus,
// not a law of nature. THE PIXEL SPACE IS THE MEASUREMENT'S OWN SOURCE FRAME — the capture is
// scaled into it by ui-comparison.mjs, so six pixels here is six pixels of the frame the box was
// read out of, whatever resolution the capture was taken at.
export const DEFAULT_TOLERANCE_PX = 6;
// A font-size delta is a scalar on a small quantity: 6 px of slack on a 34-px glyph is 18%, which
// is a different typeface's worth of wrong. It gets its own, tighter number.
export const DEFAULT_FONT_TOLERANCE_PX = 2;
// Per-channel, 0-255. Wider than a display's quantisation, narrower than a hue anyone would call
// "the same colour".
export const DEFAULT_COLOUR_TOLERANCE = 8;

const readText = (p) => {
  try {
    return p && existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
};

const readJson = (p) => {
  const t = readText(p);
  try {
    return t === null ? null : JSON.parse(t);
  } catch {
    return null;
  }
};

const arr = (v) => (Array.isArray(v) ? v : []);

// ── the ledger-level concepts, and the screen loop ───────────────────────────
// Per-screen staging (`screenVerdict`) and the element-table mining (`elementInventory`) live in
// `ui-screen-verdict.mjs`; the four stages and the one-to-one assignment are documented there.
export function uiFidelityVerdict({
  root = ".",
  docsDir = "docs",
  measurementsPath = MEASUREMENTS,
  comparisonsPath = COMPARISONS,
  tolerancePx = DEFAULT_TOLERANCE_PX,
  fontTolerancePx = DEFAULT_FONT_TOLERANCE_PX,
  colourTolerance = DEFAULT_COLOUR_TOLERANCE,
} = {}) {
  const cfg = readConfig(root);
  const engine = projectEngine(cfg, readScopeState(root));
  const gameDir = gameDirRel(cfg);
  const gameRoot = join(root, gameDir);
  const spec = ENGINE_ARTIFACTS[engine ?? ""];
  const docs = findDocs(root, docsDir);
  const tol = { box: tolerancePx, font: fontTolerancePx, colour: colourTolerance };
  const base = {
    schemaVersion: SCHEMA_VERSION,
    engine: engine ?? "unknown",
    gameDir,
    tolerance: tol,
    docs: { screens: docs.screens },
    excluded: [],
  };

  // UNKNOWN ENGINE FAILS CLOSED: no scene mapping and no node pattern, so nothing could be checked.
  if (!spec || !NODE_PATTERNS[engine ?? ""]) {
    const c = concept("engine", {
      status: "unknown",
      priority: 1,
      stage: "scene",
      why: `the project engine is ${engine ? `"${engine}"` : "unset/unreadable"} — there is no scene mapping or node pattern for it, so no screen could be checked. Nothing-checked is a violation. Resolve it with /select-engine (godot | unity | web).`,
    });
    return { ...base, ok: false, concepts: [c], violations: [c] };
  }

  const md = readText(docs.screens);
  const inv = screenInventory(md);
  const els = elementInventory(md);
  // `resolve`, not `join`: an ABSOLUTE --measurements/--comparisons path fed through join lands at
  // `.\C:\…` and reads as "no ledger" — which fails closed, but reports the wrong reason.
  const mdoc = loadMeasurements(resolve(root, measurementsPath)).doc;
  const mv = measurementsVerdict(mdoc);

  const concepts = [];

  // 0. THE ENGINE PROJECT ITSELF — the G36 inversion, which this file claimed in its header and did
  //    not check. `spec.markers` was never read, so the whole check ran, and PASSED, against a tree
  //    with no `project.godot` in it at all: an absent engine project was the off-switch for the
  //    scene stage rather than its violation.
  const engineOk = spec.markers.some((m) => existsSync(join(gameRoot, m)));
  concepts.push(
    concept("engineProject", {
      status: engineOk ? "satisfied" : "violated",
      priority: 1,
      stage: "scene",
      expected: [`${gameDir}/${spec.markers[0]}`],
      found: engineOk ? [`${gameDir}/${spec.markers[0]}`] : [],
      missing: engineOk ? [] : [`${gameDir}/${spec.markers[0]}`],
      why: engineOk
        ? `the ${engine} project is at ${gameDir}/`
        : `no ${engine} project under config.gameDir="${gameDir}" (looked for ${spec.markers.join(", ")}) — every scene read below therefore enumerated NOTHING, and nothing-enumerated is a violation, never a pass. This file's own header claimed "no engine project" was already fail-closed; it was not.`,
    }),
  );

  // 1. The enumeration itself, asserted before any property (C3).
  concepts.push(
    concept("screenInventory", {
      status: docs.ambiguous?.screens || !inv.ok || !inv.entries.length ? "unknown" : "satisfied",
      priority: 1,
      stage: "scene",
      expected: inv.entries.map((e) => `${e.id} ${e.name}`),
      missing: arr(docs.ambiguous?.screens).map((f) => `screens flowchart candidate: ${f}`),
      why: docs.ambiguous?.screens
        ? `${docs.ambiguous.screens.length} files match the screens-flowchart pattern (${docs.ambiguous.screens.join(", ")}) — with two candidate sources of truth the check silently reads whichever the directory listed first, and the other is unchecked. Keep one.`
        : inv.ok
          ? inv.entries.length
            ? `${inv.entries.length} screen(s)/popup(s) named by ${docs.screens}`
            : `the inventory in ${docs.screens} parsed but yielded 0 entries — an enumeration that came out empty is undetermined, not clean`
          : `${inv.why} — an unreadable design document is the state in which this check knows nothing, and knowing nothing is a violation`,
    }),
  );

  // 2. The measurement ledger. An INVALID ledger cannot back anything.
  const ledgerOk = Boolean(mdoc) && mv.ok;
  const uiRecords = ledgerOk ? arr(mdoc.measurements).filter((m) => m?.kind === "ui-element") : [];
  const namedScreens = inv.ok ? inv.entries.length : 0;
  concepts.push(
    concept("measurementLedger", {
      status: !ledgerOk ? "unknown" : namedScreens && !uiRecords.length ? "violated" : "satisfied",
      priority: 1,
      stage: "decomposition",
      why: !mdoc
        ? `no measurement ledger at ${measurementsPath} — nothing states any element's box, so no screen can be shown to match anything`
        : !mv.ok
          ? `${measurementsPath} does not validate (${mv.problems.length} problem(s)) — an invalid ledger backs no box: ${mv.problems.slice(0, 2).join(" · ")}`
          : namedScreens && !uiRecords.length
            ? `${measurementsPath} validates but holds 0 ui-element record(s) of ${mv.counts.total} while the design names ${namedScreens} screen(s)/popup(s) — NO SCREEN IS MEASURED, and unmeasured is a violation`
            : `${uiRecords.length} ui-element record(s) of ${mv.counts.total}`,
    }),
  );
  const byId = new Map(uiRecords.map((m) => [m.id, m]));
  const cdoc = readJson(resolve(root, comparisonsPath));
  const cIdx = comparisonIndex(cdoc, byId, { root });

  concepts.push(
    concept("comparisonLedger", {
      status:
        cdoc && !cIdx.problems.length && cIdx.total ? "satisfied" : cdoc ? "violated" : "unknown",
      priority: 2,
      stage: "skin",
      missing: cIdx.problems,
      why: !cdoc
        ? `no comparison ledger at ${comparisonsPath} — fidelity is verified by comparison and never asserted, so with no comparisons nothing is verified (\`ui-fidelity.mjs --template\` prints one)`
        : cIdx.problems.length
          ? `${cIdx.problems.length} malformed comparison record(s) — a malformed record is not indexed and backs nothing`
          : cIdx.total
            ? `${cIdx.total} comparison record(s), each bound to a valid ui-element measurement and each with its capture opened`
            : `${comparisonsPath} declares 0 comparisons — a check over an empty set passes vacuously`,
    }),
  );

  // 3. Every screen and popup the inventory names.
  let tables = { with: 0, of: 0 };
  if (inv.ok && inv.entries.length) {
    // NOTHING IS ENUMERATED WITHOUT AN ENGINE PROJECT — the same guard materiality.mjs applies. A
    // tree with scene files and no `project.godot` is not an engine project, and reading scenes out
    // of it would let "there is no project" report as "every screen is fine".
    const sceneFiles = engineOk
      ? walkFiles(gameRoot).filter((f) => spec.scene.some((e) => f.toLowerCase().endsWith(e)))
      : [];
    // ONE SCENE FILE PER ENTRY, matched on the file's OWN name (`name-match.mjs`).
    const sm = matchScenes(inv.entries, sceneFiles);
    const collisionFor = new Map(sm.collisions.map((c) => [c.entry.id, c]));
    tables = {
      with: inv.entries.filter((e) => els.screens[e.id]?.elements?.length).length,
      of: inv.entries.length,
    };
    for (const e of inv.entries) {
      if (!els.ok && !els.screens[e.id]) {
        concepts.push(
          concept(`${e.kind}:${e.id} ${e.name}`, {
            kind: e.kind,
            stage: "decomposition",
            priority: 1,
            status: "unknown",
            why: `${els.why} — with no element inventory this screen cannot be shown to be decomposed, and undetermined is a violation, never an exemption`,
          }),
        );
        continue;
      }
      const file = sm.byId.get(e.id);
      concepts.push(
        screenVerdict(e, {
          engine,
          engineOk,
          gameDir,
          spec,
          scene: file ?? null,
          sceneCollision: collisionFor.get(e.id) ?? null,
          sceneText: file ? readText(join(gameRoot, file)) : null,
          elements: els.screens,
          measurements: uiRecords,
          comparisons: cIdx.byMeasurement,
          tol,
        }),
      );
    }
  }

  const violations = concepts.filter((c) => c.status !== "satisfied");
  return {
    ...base,
    ok: violations.length === 0,
    counts: {
      screens: inv.entries?.length ?? 0,
      // THE RECALL SOURCE, AS ONE FIRST-CLASS NUMBER. The element tables are an INPUT to this
      // check, and a silent input is how "3 of 3 elements" reads as a whole screen. Stated, it is
      // visible that the check saw 2 of 12 screens' worth of expectations.
      elementTables: tables,
      uiMeasurements: uiRecords.length,
      comparisons: cIdx.byMeasurement.size,
      unknown: violations.filter(isUnknown).length,
      // How many elements were judged at a WIDER tolerance than the default because the reference
      // itself declares that much uncertainty. A pass at 30 px and a pass at 6 px are not the same
      // fact, so the count sits beside the others rather than being discoverable only per screen.
      loosenedTolerances: concepts.reduce((n, c) => n + (c.tolerances?.length ?? 0), 0),
      byStage: Object.fromEntries(
        STAGES.map((s) => [s, violations.filter((c) => c.stage === s).length]),
      ),
    },
    concepts,
    violations,
    excluded: [
      ...(inv.excluded ?? []),
      ...Object.values(els.screens ?? {}).flatMap((s) => s.excluded ?? []),
    ],
  };
}

// The bridge into reference-work's `workRemaining`. A UI-fidelity violation is OUTSTANDING WORK.
export function uiFidelityWork(v) {
  return v.violations.map((c) => ({
    id: `ui-fidelity:${c.concept}`,
    mechanic:
      c.priority === 1
        ? `THE UI-FIDELITY RULE (priority 1, DECOMPOSITION) — ${c.concept} must be broken into individually replaceable elements`
        : `THE UI-FIDELITY RULE (priority 2, SKIN) — ${c.concept} must match the reference within tolerance`,
    source: "agent-extensions/_ui-fidelity.md",
    status: isUnknown(c) ? "unknown" : "missing",
    why: c.missing.length
      ? `${c.why} · ${c.missing.slice(0, 6).join(" · ")}${c.missing.length > 6 ? ` … +${c.missing.length - 6}` : ""}`
      : c.why,
  }));
}

const USAGE = `ui-fidelity — a screen that exists but does not match is not done, and a screen that
matches but is one flat image is worse.

  node .playdreams/scripts/ui-fidelity.mjs [--root <dir>] [--docs <dir>]
       [--measurements <file>] [--comparisons <file>] [--tolerance <px>] [--json <out>]
  node .playdreams/scripts/ui-fidelity.mjs --template

PRIORITY 1 is DECOMPOSITION: every screen and popup the flowchart names is broken
into the elements its own element table names, each with ITS OWN ui-element
measurement and ITS OWN addressable node — one artifact never satisfies two
elements. PRIORITY 2 is the SKIN: rendered-vs-measured deltas within tolerance
(default ${DEFAULT_TOLERANCE_PX}px box / ${DEFAULT_COLOUR_TOLERANCE} per colour channel / ${DEFAULT_FONT_TOLERANCE_PX}px font, the level-855
precedent), DERIVED from each record's rendered rect and an on-disk capture whose
own pixel dimensions must equal its declared captureResolution. Every delta and
every tolerance is in the MEASUREMENT's SOURCE pixels.

A flat screenshot pasted as a background matches perfectly and fails priority 1.
No element table, no measurements, no comparison, an unknown engine, NO ENGINE
PROJECT, an unreadable flowchart → violated with epistemic "unknown", printed
[?]. Exits 0 only when every concept is satisfied. Unrecognised flags exit nonzero.

CEILING: expectations come from the flowchart's element tables. A screen whose
table lists 3 of its 9 real elements passes at 3/3. The summary line reports how
many screens have a table so that input is stated rather than silent.`;

const FLAGS = new Set([
  "root",
  "docs",
  "measurements",
  "comparisons",
  "tolerance",
  "json",
  "template",
  "help",
  "h",
]);
const BOOLEANS = new Set(["template", "help", "h"]);

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(`usage:\n${USAGE}`);
    process.exit(0);
  }
  if (argv.includes("--template")) {
    console.log(JSON.stringify(TEMPLATE, null, 2));
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, FLAGS, BOOLEANS);
  if (stray.length) {
    console.error(`[X] unrecognised flag(s): ${stray.join(" ")}\n\n${USAGE}`);
    process.exit(2);
  }

  const tolRaw = flag("tolerance");
  const tolerancePx = tolRaw === undefined ? DEFAULT_TOLERANCE_PX : Number(tolRaw);
  if (!Number.isFinite(tolerancePx) || tolerancePx < 0) {
    console.error(`[X] --tolerance must be a non-negative number of pixels\n\n${USAGE}`);
    process.exit(2);
  }

  const root = flag("root") ?? ".";
  const v = uiFidelityVerdict({
    root,
    docsDir: flag("docs") ?? "docs",
    measurementsPath: flag("measurements") ?? MEASUREMENTS,
    comparisonsPath: flag("comparisons") ?? COMPARISONS,
    tolerancePx,
  });

  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(v, null, 2)}\n`);
  }

  for (const c of v.concepts) {
    const mark = c.status === "satisfied" ? "[V]" : isUnknown(c) ? "[?]" : "[X]";
    console.log(`  ${mark} P${c.priority} ${String(c.stage).padEnd(13)} ${c.concept} — ${c.why}`);
    for (const m of c.missing.slice(0, 12)) console.log(`        - ${m}`);
    if (c.missing.length > 12) console.log(`        … and ${c.missing.length - 12} more`);
    // Printed under SATISFIED verdicts too — that is the case where a reader most needs to see
    // that a pass was cheap. `~` rather than `-`: it is not outstanding work, it is the width of
    // the ruler this element was measured with.
    for (const t of c.tolerances ?? []) console.log(`        ~ ${t}`);
  }
  for (const e of v.excluded) console.log(`  [-] excluded      ${e.id} ${e.name} — ${e.why}`);
  const t = v.counts?.elementTables ?? { with: 0, of: 0 };
  console.log(
    `[ui-fidelity] ${v.violations.length} violation(s) of ${v.concepts.length} concept(s) (${v.counts?.unknown ?? 0} undetermined) · engine=${v.engine} gameDir=${v.gameDir} · ` +
      `${v.counts?.screens ?? 0} screen(s), ELEMENT TABLE ON ${t.with} OF ${t.of}, ${v.counts?.uiMeasurements ?? 0} ui-element measurement(s), ${v.counts?.comparisons ?? 0} comparison(s)`,
  );
  if (v.counts?.loosenedTolerances)
    console.log(
      `[ui-fidelity]     PER-ELEMENT TOLERANCE: ${v.counts.loosenedTolerances} element(s) are judged at their OWN declared uncertainty, WIDER than the ${v.tolerance.box}px default — ` +
        "a comparison tolerance is never tighter than the uncertainty of the thing being compared, because a reference that moves 5x the tolerance cannot be checked to it. Read those passes as cheap.",
    );
  if (t.of && t.with < t.of)
    console.log(
      `[ui-fidelity]     RECALL SOURCE: ${t.of - t.with} screen(s) have no element table, so this check derived NO expectation for them. Its recall is bounded by the tables — a screen whose table lists 3 of its 9 elements passes at 3/3.`,
    );
  if (!v.ok)
    console.log(
      "[ui-fidelity]     PRIORITY 1 IS DECOMPOSITION — a flat screenshot pasted as a background would match the reference perfectly and be worthless. Fix the decomposition stages before the skin ones.",
    );
  process.exit(v.ok ? 0 : 1);
}
