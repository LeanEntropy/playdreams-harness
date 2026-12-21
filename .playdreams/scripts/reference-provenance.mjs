#!/usr/bin/env node
// reference-provenance — THE RECALL HALF OF THE VISUAL-REFERENCE STATE. Every screen and every
// animation a footage-derived build copies must SAY whether it was built from frames — and this is
// the file that knows what "every" is.
//
//   node .playdreams/scripts/reference-provenance.mjs [--root <dir>] [--docs <dir>]
//        [--measurements <file>] [--json <out>]
//   node .playdreams/scripts/reference-provenance.mjs --template   # an animation-inventory table
//
// THE DIVISION OF LABOUR, and it is the whole reason this file exists separately from
// reference-measurements.mjs. That file validates a DECLARED claim: a `visualReference` state must
// carry resolvable frames, an `animation` must partition every facet. It is structurally incapable
// of noticing a screen or an animation that carries NO RECORD AT ALL — which is the failure that
// actually happened. The win screen's confetti was never measured, never recorded, and therefore
// never wrong about anything; it was absent, and absent reads as clean.
//
// So the check has to run off an ENUMERATION the build does not control. ui-fidelity.mjs solved
// exactly this for screens by deriving its expectations from the screens flowchart's own inventory
// table, and the ten screens with no element table are what taught it to print its recall source as
// a first-class number rather than leave it silent. Animations get the same treatment and inherit
// the same honest ceiling.
//
// WHAT MAKES AN UNMEASURED ANIMATION VISIBLE RATHER THAN SILENT — three things, in order:
//   1. The ANIMATION INVENTORY is a required input, and its ABSENCE is a violation carrying
//      `epistemic: "unknown"`. A route with no animation table does not score 0 of 0; it reports
//      that nothing could be checked, loudly, on the `tree-convention-gate.mjs` lesson (G36):
//      "nothing was checked" must never look like "everything passed".
//   2. Every inventory row that no record claims is its OWN violation, named, with the row's own
//      spelling in it. `unknown` here means "nobody has said anything about this animation", which
//      is a different fact from "this animation was checked and is fine" and prints differently.
//   3. The counts line states the recall source itself — how many rows the inventory held — so a
//      clean report over a two-row table is visibly a clean report over a two-row table.
//
// ── KNOWN UNFIXED, AND THE FIRST ONE IS THE CENTRAL ONE (2026-08-16) ─────────────────────────
//
// 1. A RESOLVABLE CITATION PROVES THE FRAMES WERE NAMED, NOT THAT ANYONE LOOKED AT THEM. Seventeen
//    correct frame filenames are typeable straight out of the extractor's directory listing without
//    opening one image, and downward-falling confetti can be built beside them. What the state buys
//    is FALSIFIABILITY — a human opening the cited frame settles it in one look, and the record now
//    says WHICH frame to open. It does not buy that the look happened, and no report of this work
//    should say otherwise. `evidenceImage` has carried exactly this ceiling since it was added: the
//    looking is not automatable; making it one click is.
//
// 2. THE RECALL SOURCE IS A DOCUMENT. An inventory that lists 3 of a game's 9 animations passes
//    cleanly at 3/3, and nothing in this file can know about the other six. It needs no defect and
//    no bad intent, and it is the same ceiling ui-fidelity.mjs ships for element tables. What the
//    enumeration buys is not completeness — it is that the six missing rows become a DOCUMENT
//    problem somebody can see instead of a silence nobody can. The counts line states the size of
//    the table for that reason.
//
// 3. `facets.established` IS AUTHOR-DECLARED. Nothing recomputes a direction of travel, an easing
//    curve or a stagger from pixels; there is no estimator behind any facet. The sampling rules make
//    the look POSSIBLE (a wide enough window, a frame rate that can resolve it) and cannot make it
//    ACTUAL. Same shape as `shading.provenance: "author-reported"` — and it should probably acquire
//    that field's confidence cap, which is a follow-up rather than something already true.
//
// 4. THE BEHAVIOURAL TIMESCALES REMAIN AUTHOR-DECLARED. Inherited whole from reference-measurements
//    .mjs's own KNOWN UNFIXED block: deflating `cycleTimescaleMs` makes a narrow window read as two
//    periods, so an animation record can satisfy span coverage on frames that all sit inside one
//    burst. This field was deliberately NOT built to depend on that hole being closed and does not
//    paper over it. `__fixtures__/visual-reference/still-passes.json` freezes all four, and the
//    tests named "KNOWN UNFIXED: …" assert they keep passing, so the day one starts failing
//    somebody has closed a hole and the fixture says which.
//
// 5. AND THE ORIGINAL CEILING IS UNMOVED: an UNDECLARED claim is invisible to the record validator.
//    This file answers that for screens and animations the design ENUMERATES. A build that animates
//    something nobody wrote a row for is outside both.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cellName, findDocs, markdownTables, screenInventory } from "./materiality.mjs";
import { assignOneToOne, norm } from "./name-match.mjs";
import { loadMeasurements, measurementsVerdict } from "./reference-measurements.mjs";
import { ANIMATION_FACETS, VISUAL_REFERENCE_STATES } from "./reference-vocabulary.mjs";
import { concept, isUnknown } from "./ui-screen-verdict.mjs";

export const SCHEMA_VERSION = 1;
export const MEASUREMENTS = ".playdreams/var/reference/measurements.json";

const arr = (v) => (Array.isArray(v) ? v : []);
const readText = (p) => {
  try {
    return p && existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
};

// ── the recall source: the animations the design names ───────────────────────
// ONE GLOBAL TABLE, NOT A PER-SCREEN ONE, and the difference is load-bearing rather than stylistic.
// `elementInventory` mines a table under each screen's own section because an element BELONGS to a
// screen. Animations do not: the defect that prompted this whole field is a coin reward that
// materialises on HOME after a win on the win screen — it belongs to the seam between two screens,
// and a per-screen table would have forced it to be filed under one of them or, far more likely,
// under neither. A `Surface` column carries where it plays; the row itself is global.
//
// The shape deliberately mirrors `screenInventory`: a name column, a `Kind` column, an optional
// `Status`, and `[unknown]` rows EXCLUDED rather than dropped. An animation the footage never
// showed is not a missing measurement — demanding one would be inventing a requirement — but it
// must still be visible, because a `from-visual-reference` claim against one of these rows is a
// claim to have copied something nobody has established exists.
export function animationInventory(md) {
  if (md == null)
    return {
      ok: false,
      why: "the screens flowchart was not found — the animation inventory cannot be derived",
      entries: [],
      excluded: [],
    };
  for (const t of markdownTables(md)) {
    const iName = t.header.findIndex((h) => /animation|transition|effect/i.test(h));
    if (iName < 0) continue;
    const iKind = t.header.findIndex((h) => /^kind$/i.test(h));
    // An inventory declares what KIND each entry is. A table that merely MENTIONS animations in a
    // column heading — a per-screen element table with an "Animation" note column, say — is not an
    // enumeration of them, and mining one would put this check's recall in the wrong document.
    if (iKind < 0) continue;
    const iStatus = t.header.findIndex((h) => /status|provenance/i.test(h));
    const iSurface = t.header.findIndex((h) => /surface|screen|where|plays/i.test(h));
    const entries = [];
    const excluded = [];
    for (const r of t.rows) {
      const name = cellName(r[iName]);
      const status = iStatus >= 0 ? (r[iStatus] ?? "") : "";
      const id = /^[a-z]\d+$/i.test(cellName(r[0])) ? cellName(r[0]) : name;
      if (!name || !norm(name)) continue;
      const surface = iSurface >= 0 ? cellName(r[iSurface]) : null;
      if (/\[unknown\]/i.test(status) || /\[unknown\]/i.test(r[iKind] ?? "")) {
        excluded.push({
          id,
          name,
          surface,
          why: "the design records this animation's existence as [unknown] — the footage never showed it, so demanding a measurement would be inventing a requirement. A `from-visual-reference` claim against it is refused instead.",
        });
        continue;
      }
      entries.push({ id, name, surface, kind: cellName(r[iKind]) || "animation" });
    }
    if (!entries.length && !excluded.length) continue;
    return { ok: true, entries, excluded };
  }
  return {
    ok: false,
    entries: [],
    excluded: [],
    why: "no animation-inventory table found — the flowchart must carry a table with an Animation column and a Kind column. WITHOUT IT THIS CHECK HAS NOTHING TO CHECK AGAINST, and a check over an empty expectation set passes vacuously: that is how the win screen's confetti was built from a feature checklist, shipped falling the wrong way, and reported clean. `--template` prints the table.",
  };
}

// ── the verdict ──────────────────────────────────────────────────────────────
// Every concept below is `concept()` from ui-screen-verdict.mjs, so `unknown` becomes a
// `violated` STATUS with the epistemics carried beside it in `epistemic`. That is deliberate and
// not a detail: `unknown` as a public verdict is a prose guarantee whose safety rests on every
// present and future consumer remembering to treat it as blocking, and this project's gap log is a
// catalogue of prose guarantees failing.
export function provenanceVerdict({
  root = ".",
  docsDir = "docs",
  measurementsPath = MEASUREMENTS,
  doc,
} = {}) {
  const docs = findDocs(root, docsDir);
  const md = readText(docs.screens);
  const inv = screenInventory(md);
  const anim = animationInventory(md);
  // `doc` is the in-memory override the tests use, on the same terms `reference-work.mjs` takes
  // one: it must be possible to put a specific ledger in front of this function without writing a
  // file, or the collision and laundering cases can only be exercised through the filesystem.
  // `.doc` — `loadMeasurements` returns `{state, doc}` so an ABSENT ledger and a MALFORMED one stay
  // distinguishable at the CLI. Here both correctly collapse to "no document", which is what the
  // `measurementLedger` concept already reports as violated/unknown.
  const mdoc = doc !== undefined ? doc : loadMeasurements(resolve(root, measurementsPath)).doc;
  const mv = measurementsVerdict(mdoc);
  const base = {
    schemaVersion: SCHEMA_VERSION,
    docs: { screens: docs.screens },
    states: VISUAL_REFERENCE_STATES,
    facets: ANIMATION_FACETS,
  };
  const concepts = [];

  // 0. THE LEDGER. An invalid ledger backs no state — the same posture ui-fidelity takes, for the
  //    same reason: a record that does not validate is not evidence of anything, and reading states
  //    out of one would let a malformed file report as a decomposed, provenanced build.
  const ledgerOk = Boolean(mdoc) && mv.ok;
  const records = ledgerOk ? arr(mdoc.measurements) : [];
  concepts.push(
    concept("measurementLedger", {
      status: ledgerOk ? "satisfied" : "unknown",
      priority: 1,
      stage: "provenance",
      why: !mdoc
        ? `no measurement ledger at ${measurementsPath} — no screen or animation states any provenance, so nothing can be shown to have been built from the reference`
        : !mv.ok
          ? `${measurementsPath} does not validate (${mv.problems.length} problem(s)) — an invalid ledger backs no state: ${mv.problems.slice(0, 2).join(" · ")}`
          : `${mv.counts.total} record(s): ${mv.counts.visualReference} carry a visualReference state, ${mv.counts.animation} are animation claims`,
    }),
  );

  // 1. RECALL SOURCE A — the screens. Already the flowchart's own inventory; reused rather than
  //    re-derived, so the two checks cannot disagree about what the screens are.
  concepts.push(
    concept("screenInventory", {
      status: docs.ambiguous?.screens || !inv.ok || !inv.entries.length ? "unknown" : "satisfied",
      priority: 1,
      stage: "recall",
      expected: inv.entries.map((e) => `${e.id} ${e.name}`),
      why: docs.ambiguous?.screens
        ? `${docs.ambiguous.screens.length} files match the screens-flowchart pattern (${docs.ambiguous.screens.join(", ")}) — with two candidate sources of truth this check silently reads whichever the directory listed first. Keep one.`
        : inv.ok && inv.entries.length
          ? `${inv.entries.length} screen(s)/popup(s) named by ${docs.screens}`
          : `${inv.why ?? "the inventory parsed but yielded 0 entries"} — with no screen enumeration, "every screen carries a state" is a check over an empty set, and an empty set passes vacuously`,
    }),
  );

  // 2. RECALL SOURCE B — the animations, and this is the one that did not exist. Its ABSENCE is the
  //    violation: a route that never enumerated its animations cannot report an unmeasured one,
  //    which is exactly the silent hole the ten missing element tables were.
  concepts.push(
    concept("animationInventory", {
      status: anim.ok && anim.entries.length ? "satisfied" : "unknown",
      priority: 1,
      stage: "recall",
      expected: anim.entries.map((e) => `${e.id} ${e.name}${e.surface ? ` (${e.surface})` : ""}`),
      why:
        anim.ok && anim.entries.length
          ? `${anim.entries.length} animation(s) named by ${docs.screens}${anim.excluded.length ? `, ${anim.excluded.length} excluded as [unknown]` : ""}`
          : `${anim.why ?? "the animation inventory parsed but yielded 0 entries"} — ANIMATION IS NOT AN ASKABLE DIMENSION UNTIL SOMETHING ENUMERATES IT. This is the G42 shape: a question absent from the table cannot even generate an "unknown", so an animation nobody measured looks exactly like an animation nobody has.`,
    }),
  );

  // 3. THE CLAIMS, split by what they are about. A record carrying `animation` is an animation
  //    claim; a record carrying only `visualReference` is a screen-composition claim. Splitting the
  //    pools is what stops one animation record from also being counted as a screen's state.
  const animRecords = records.filter((m) => m?.animation !== undefined);
  const screenRecords = records.filter(
    (m) => m?.visualReference !== undefined && m?.animation === undefined,
  );

  // ONE-TO-ONE, on the ui-fidelity lesson. Its first version matched with a bidirectional substring
  // and consumed nothing, so ONE record named `badge` satisfied BOTH `Coin badge` and `Lives badge`
  // and the report stated a false fact with nobody lying. Generic naming was enough. Here the same
  // shortcut would let one "win screen" state cover every screen in the inventory.
  const screenAssign = assignOneToOne(
    inv.entries.map((e) => ({ key: `${e.id} ${e.name}`, token: norm(e.name), entry: e })),
    screenRecords.map((m) => ({
      key: m.id,
      token: norm(m.visualReference?.subject ?? ""),
      item: m,
    })),
  );
  const animAssign = assignOneToOne(
    anim.entries.map((e) => ({ key: `${e.id} ${e.name}`, token: norm(e.name), entry: e })),
    animRecords.map((m) => ({ key: m.id, token: norm(m.animation?.name ?? ""), item: m })),
  );

  const stateOf = (m) => m?.visualReference?.state ?? null;

  for (const e of inv.entries) {
    const hit = screenAssign.byKey.get(`${e.id} ${e.name}`);
    concepts.push(
      concept(`screen:${e.id} ${e.name}`, {
        kind: e.kind,
        priority: 1,
        stage: "state",
        status: hit ? "satisfied" : "unknown",
        found: hit ? [`${hit.item.id} → ${stateOf(hit.item)}`] : [],
        why: hit
          ? `${hit.item.id} declares this screen ${stateOf(hit.item)}`
          : `no measurement declares a \`visualReference\` state for this screen — its composition is neither claimed as copied from frames nor admitted as ours. An animation invented at a desk and one traced from footage are indistinguishable downstream, and so is a screen: this is the state that makes them different, and nothing has set it.`,
      }),
    );
  }

  for (const e of anim.entries) {
    const hit = animAssign.byKey.get(`${e.id} ${e.name}`);
    concepts.push(
      concept(`animation:${e.id} ${e.name}`, {
        kind: "animation",
        priority: 1,
        stage: "state",
        status: hit ? "satisfied" : "unknown",
        found: hit ? [`${hit.item.id} → ${stateOf(hit.item)}`] : [],
        why: hit
          ? `${hit.item.id} declares this animation ${stateOf(hit.item)}${
              hit.item.animation?.facets?.established?.length
                ? ` · established: ${hit.item.animation.facets.established.join(", ")}`
                : " · every facet undetermined"
            }`
          : `NO MEASUREMENT MEASURES THIS ANIMATION. Nothing states which way it travels, how long it takes, where it spawns or how big its parts are — so whatever the build does is unfalsifiable. This is the exact state the win-screen confetti was in when it shipped falling the wrong way: not wrong, absent.`,
      }),
    );
  }

  // 4. THE PHANTOM CLAIM. A `from-visual-reference` state naming an entry the design itself records
  //    as `[unknown]` — a screen never opened on camera, an animation nobody ever filmed — is a
  //    claim to have copied something no frame shows. It is the one refusal here that catches a
  //    record which is internally perfect: its citation resolves, its frames are readable, and it
  //    is describing a thing the footage does not contain.
  const phantoms = [];
  const excludedTokens = new Map(
    [...arr(inv.excluded), ...arr(anim.excluded)].map((e) => [norm(e.name), e]),
  );
  for (const m of records) {
    if (stateOf(m) !== "from-visual-reference") continue;
    const subject = m.animation?.name ?? m.visualReference?.subject ?? "";
    const hit = excludedTokens.get(norm(subject));
    if (hit)
      phantoms.push(
        `${m.id} claims "from-visual-reference" for "${subject}", which ${docs.screens} records as [unknown] — ${hit.why}`,
      );
  }
  concepts.push(
    concept("citedSubjectsExist", {
      status: phantoms.length ? "violated" : "satisfied",
      priority: 1,
      stage: "state",
      missing: phantoms,
      why: phantoms.length
        ? `${phantoms.length} record(s) claim to have been built from frames of something the design says was never on camera — a citation can be perfectly formed and still be of a screen the footage does not contain`
        : `no record claims visual reference for a subject the design records as [unknown]`,
    }),
  );

  const violations = concepts.filter((c) => c.status !== "satisfied");
  return {
    ...base,
    ok: violations.length === 0,
    counts: {
      // THE RECALL SOURCES AS FIRST-CLASS NUMBERS. A silent input is how "3 of 3 elements" read as
      // a whole screen. Stated, a clean report over a two-row table is visibly that.
      screens: inv.entries?.length ?? 0,
      animations: anim.entries?.length ?? 0,
      animationsExcluded: anim.excluded?.length ?? 0,
      visualReferenceRecords: screenRecords.length,
      animationRecords: animRecords.length,
      byState: Object.fromEntries(
        VISUAL_REFERENCE_STATES.map((s) => [s, records.filter((m) => stateOf(m) === s).length]),
      ),
      unknown: violations.filter(isUnknown).length,
    },
    concepts,
    violations,
    excluded: [...arr(inv.excluded), ...arr(anim.excluded)],
  };
}

// The bridge into reference-work's `workRemaining`. A screen or animation with no declared state is
// OUTSTANDING WORK on the same terms a missing scene is: it is what the design says that the build
// has not accounted for.
export function visualReferenceWork(v) {
  return v.violations.map((c) => ({
    id: `visual-reference:${c.concept}`,
    mechanic: `THE VISUAL-REFERENCE RULE — ${c.concept} must declare whether it was built from cited frames (${VISUAL_REFERENCE_STATES.join(" | ")})`,
    source: "reference-provenance.mjs",
    status: isUnknown(c) ? "unknown" : "missing",
    why: c.missing.length ? `${c.why} · ${c.missing.slice(0, 4).join(" · ")}` : c.why,
  }));
}

// The table an author fills in. Printed rather than written: this file does not own `docs/`.
export const TEMPLATE = `## Animation inventory

| # | Animation | Kind | Surface | Status | Anchor citation |
|---|-----------|------|---------|--------|-----------------|
| A1 | **Win confetti** | particle burst | S7 Win celebration | \`[observed]\` HIGH | clip-04 \`f_03700\` @ \`clip-04@native/117fps/720x1558\` |
| A2 | **Coin reward flight** | tweened sprites | S2 Home | \`[observed]\` HIGH | clip-05 \`f_00120\` @ \`clip-05@native/117fps/720x1558\` |
| A3 | **Level card entry** | popup transition | P2 Level card | \`[unknown]\` | never seen opening on camera |

Every row needs a measurement whose \`animation.name\` matches its Animation cell and whose
\`visualReference.state\` is one of ${VISUAL_REFERENCE_STATES.join(" | ")}. Rows marked
\`[unknown]\` are EXCLUDED — the footage never showed them, so no measurement is demanded, and a
\`from-visual-reference\` claim against one is refused.
`;

const USAGE = `reference-provenance — every screen and animation you copy says whether it was built
from frames, and something enumerates them so an unmeasured one is visible rather than absent.

  node .playdreams/scripts/reference-provenance.mjs [--root <dir>] [--docs <dir>]
       [--measurements <file>] [--json <out>]
  node .playdreams/scripts/reference-provenance.mjs --template

States: ${VISUAL_REFERENCE_STATES.join(" | ")}. "from-visual-reference" is REFUSED
without resolvable cited frames (reference-measurements.mjs); "no-reference-in-footage"
costs one gapKind and caps confidence, and is meant to be cheap and common.

RECALL: screens come from the flowchart's screen-inventory table, animations from its
animation-inventory table. NO ANIMATION TABLE IS A VIOLATION, not a clean 0 of 0 —
nothing-enumerated must never look like everything-passed.

CEILING: an inventory listing 3 of 9 animations passes at 3/3. Deriving recall from a
document cannot exceed the document; what it buys is that the six missing rows are a
visible document problem instead of a silence.

Exits 0 only when every concept is satisfied. Unrecognised flags exit 2.`;

const FLAGS = new Set(["root", "docs", "measurements", "json", "template", "help", "h"]);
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
    console.log(TEMPLATE);
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, FLAGS, BOOLEANS);
  if (stray.length) {
    console.error(`[X] unrecognised flag(s): ${stray.join(" ")}\n\n${USAGE}`);
    process.exit(2);
  }

  const v = provenanceVerdict({
    root: flag("root") ?? ".",
    docsDir: flag("docs") ?? "docs",
    measurementsPath: flag("measurements") ?? MEASUREMENTS,
  });

  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(v, null, 2)}\n`);
  }

  for (const c of v.concepts) {
    const mark = c.status === "satisfied" ? "[V]" : isUnknown(c) ? "[?]" : "[X]";
    console.log(`  ${mark} ${String(c.stage).padEnd(10)} ${c.concept} — ${c.why}`);
    for (const m of c.missing.slice(0, 12)) console.log(`        - ${m}`);
    if (c.missing.length > 12) console.log(`        … and ${c.missing.length - 12} more`);
  }
  for (const e of v.excluded) console.log(`  [-] excluded   ${e.id} ${e.name} — ${e.why}`);
  const st = v.counts.byState;
  console.log(
    `[provenance] ${v.violations.length} violation(s) of ${v.concepts.length} concept(s) (${v.counts.unknown} undetermined) · ` +
      `RECALL: ${v.counts.screens} screen(s), ${v.counts.animations} animation(s)${v.counts.animationsExcluded ? ` (+${v.counts.animationsExcluded} excluded)` : ""} · ` +
      `states: ${VISUAL_REFERENCE_STATES.map((s) => `${s}=${st[s]}`).join(" ")}`,
  );
  if (!v.counts.animations)
    console.log(
      "[provenance]     THE ANIMATION INVENTORY IS THE RECALL SOURCE and it is empty. Until the flowchart enumerates its animations, this check cannot report an unmeasured one — it can only report that it does not know. `--template` prints the table.",
    );
  else
    console.log(
      `[provenance]     RECALL SOURCE: expectations are the ${v.counts.animations} row(s) in the flowchart's animation table. An inventory listing 3 of a game's 9 animations passes at 3/3 — read a clean report as clean over THAT table.`,
    );
  process.exit(v.ok ? 0 : 1);
}
