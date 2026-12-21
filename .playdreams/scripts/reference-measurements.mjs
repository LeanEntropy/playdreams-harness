#!/usr/bin/env node
// reference-measurements — the MEASUREMENT RECORD. One id per footage-derived number,
// so a constant in a design document or a game script can be traced to the frame it
// came from, and so "the right property on the wrong frame" becomes a refusal rather
// than a habit.
//
//   node .playdreams/scripts/reference-measurements.mjs --file <measurements.json> [--json <out>]
//   node .playdreams/scripts/reference-measurements.mjs --template
//
// WHAT THIS IS, NARROWLY. It is the record every footage-derived number goes in, and the
// thing a GDD `[observed]` claim must cite. It is NOT "the enforcement" of measurement
// anchoring in general: source code, art specs, reports, comments and fixtures are out of
// scope and no scanner reads them. The fields below are the ones the mahjong run actually
// exercised — there is deliberately no reprojection-error field, because nothing measured
// one and a field nobody fills is a column of nulls that reads as rigour.
//
// "The right property on the wrong frame" was the single most repeated failure of the
// exercise, and every instance was cheap to prevent and expensive to find:
//   - a level's tile count measured on a frame with no evidence a level had just started
//   - two extractions of one clip both named `f_0040`, putting a supervisor and a
//     builder on different images while BOTH citations read as correct
//   - a tray and a backdrop cut from a frame whose own HUD read `Level 2`, shipping a
//     cyan rim onto a green level-1 screen
//   - an ink mask that returned the disc's own face instead of the glyph on it, and the
//     icons shipped ~24% oversized
//
// Each is a different field below. None of them is a reminder to be careful, because
// the failure mode produces PLAUSIBLE CAUSAL STORIES, not obvious errors — the builder's
// first published explanation of the `f_0040` disagreement was wrong, confidently
// stated, and survived a round of review.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

// ── THE SCHEMA VERSION IS THE ENFORCEMENT SWITCH ─────────────────────────────
// Bumped 1 → 2 when the temporal-enumeration, completeness-ratio and bound rules landed. The bump
// is not bookkeeping: it is HOW a rule that will meet records written before it becomes enforceable
// without retro-blocking the project that wrote them.
//
// The principle, stated once: a new refusal ships `on` when it can only meet records written after
// it, and `audit` when it will meet records written before it. The discriminator is RETROACTIVITY,
// not confidence. And retroactivity is a per-PROJECT fact — the harness ships to projects that may
// already hold a ledger — so it is decided per DOCUMENT, off the document's own `schemaVersion`,
// rather than by a global constant that is wrong in one direction for half the installed base.
//
// A document at ENFORCING_SCHEMA is ENFORCED. A document written under the old one is AUDITED: the
// rules run, report their hits WITH A DENOMINATOR, and refuse nothing. A project migrates on its own
// schedule by fixing the reported records and bumping its own `schemaVersion` — and that bump is the
// act that engages enforcement. A fresh project starts at 2 from `TEMPLATE` and is enforced from
// record one, which is the point: the anchoring contract the skill states is backed by code
// immediately, on every project that has no legacy to migrate.
export const SCHEMA_VERSION = 2;
export const ENFORCING_SCHEMA = 2;

// The rules that can meet records written before them. Everything not listed is `on` unconditionally.
//
// `instrument` is here for the same reason as the other three and with one honest gap, stated where
// it is decided: the ramp is keyed to the ledger's own version, and `instrument` shipped one release
// AFTER the version that engages enforcement. So a v1 ledger gets the ramp it is owed, and a ledger
// already at ENFORCING_SCHEMA — which can only have been written in the window between that release
// and this rule — is enforced from the moment it updates. Bumping ENFORCING_SCHEMA to close that
// window is the wrong trade: it would drop the temporal, ratio and bound rules back to `audit` on
// every ledger that has already migrated to them, weakening three landed rules to ramp a fourth. The
// documented remedy for a ledger caught in that window is the override this file already has —
// `PLAYDREAMS_INSTRUMENT_ENFORCEMENT=audit` — which is precisely what a both-directions override is
// for, and it is one line rather than a schema migration.
// `behavioural`, `shading`, `visualReference` and `animation` join for exactly the same reason and
// with the same mechanism — NO SECOND ENFORCEMENT CONSTANT. Each of the four is declaration-gated, so
// a ledger written before them contains none of the fields and the ramp costs that project nothing;
// what the ramp buys is the project that HAS started declaring one of them under the old, unchecked
// schema, whose records would otherwise be retro-blocked by an upgrade it did not ask for. The window
// `instrument` documents below applies to these four identically and has the same one-line remedy.
export const RETROACTIVE_RULES = new Set([
  "temporal",
  "ratio",
  "bound",
  "instrument",
  "behavioural",
  "shading",
  "visualReference",
  "animation",
]);

/**
 * `"on" | "audit" | "off"` for one rule against one document.
 *
 * The environment override exists so a project can force a rule DOWN while migrating, or UP to test
 * a migration before committing to the bump, and it moves in both directions on purpose: an
 * override that could only weaken would be the only lever anyone ever reached for.
 *
 * `off` IS ACCEPTED AND IS NO LONGER A THIRD BEHAVIOUR — it is an alias of `audit` (see `emit` in
 * `recordProblems`, and the decision recorded there).
 */
export function ruleState(doc, rule) {
  const env = String(process.env[`PLAYDREAMS_${String(rule).toUpperCase()}_ENFORCEMENT`] ?? "")
    .trim()
    .toLowerCase();
  if (env === "off" || env === "audit" || env === "on") return env;
  if (RETROACTIVE_RULES.has(rule)) return (doc?.schemaVersion ?? 1) >= ENFORCING_SCHEMA ? "on" : "audit";
  return "on";
}

/**
 * WHY a rule is not `on`. The banner used to state ONE cause for every non-enforced rule — "schema
 * version N < M, bump it" — which is false whenever the cause was an environment override, and it
 * offered a remedy that would change nothing: bumping a v2 ledger to 2 does not clear
 * `PLAYDREAMS_BOUND_ENFORCEMENT=audit`. A refusal-adjacent message stating a false reason is the
 * same defect as a check that cannot fail, one layer over: it reads as a diagnosis and is not one.
 *
 * @returns `"env-override" | "schema-ramp" | "default"`
 */
export function ruleStateCause(doc, rule) {
  const env = String(process.env[`PLAYDREAMS_${String(rule).toUpperCase()}_ENFORCEMENT`] ?? "")
    .trim()
    .toLowerCase();
  if (env === "off" || env === "audit" || env === "on") return "env-override";
  if (RETROACTIVE_RULES.has(rule) && (doc?.schemaVersion ?? 1) < ENFORCING_SCHEMA) return "schema-ramp";
  return "default";
}

/** Every rule's state for one document, resolved once so a verdict cannot use two answers. */
export function ruleStates(doc) {
  return Object.fromEntries(Object.keys(RULE_REACH).map((r) => [r, ruleState(doc, r)]));
}

// ── THE EXIT CODES, AND WHY THERE ARE FOUR RATHER THAN THREE ─────────────────
// `unverifiable` (2) and `absent` (3) were ONE code, and they are different states with opposite
// remedies. 2 means the ledger is HERE and its non-enforcing rules reported findings — fix the
// findings, then engage enforcement. 3 means the ledger the caller asked for IS NOT THERE — take
// measurements, or stop declaring one.
//
// Collapsing them cost a refusal. `reference-route.mjs` renders one declared exit code as
// UNVERIFIED, which does NOT halt the route; a declared-but-absent ledger therefore stopped being a
// blocking failure and became a non-blocking note carrying an audit-findings explanation for a
// missing file, while every downstream row ran on ids that do not exist.
//
// THE DISCRIMINATOR IS THE EXIT CODE AND NOT A LINE OF STDOUT, deliberately. The caller keeps a
// fixed tail of the child's output, so a discriminator printed there is one that can fall off the
// end — the same defect as the reach line (see `REACH_MARKER`). And the route cannot decide this
// for itself by stat-ing the path: `needs` tests DECLARATION on purpose ("the route decides what is
// required, never the presence of a verifier's own manifest file"), and teaching it which declared
// fields are files would put a second, drifting copy of that knowledge in the caller. The process
// that opens the file is the one that knows; it says so in the one channel that cannot be truncated.
// Neither 2 nor 3 is a pass.
export const EXIT = { pass: 0, fail: 1, unverifiable: 2, absent: 3 };

// `M-<n>` — short enough to sit inside a GDD bullet or a code comment without ceremony.
export const ID_RE = /^M-\d{3,}$/;
export const ID_IN_TEXT = /\bM-\d{3,}\b/g;

// What KIND of quantity this is. The distinction decides which fields are required:
// a layout constant is meaningless without the aspect it was measured at; a structure
// claim is meaningless without a start-anchored frame.
// Canonical, from reference-vocabulary.mjs.
export {
  ANIMATION_FACETS,
  BOUND_KINDS,
  CLOSURE_BASES,
  frameIndex,
  INSTRUMENT_FIELDS,
  INSTRUMENT_UNBOUNDED,
  LIMIT_KINDS,
  MEASUREMENT_KINDS as KINDS,
  REVEAL_CHANNELS,
  TEMPORAL_PROPERTIES,
  TEMPORAL_PROPERTY_ANCHOR,
  VISUAL_REFERENCE_STATES,
} from "./reference-vocabulary.mjs";

import {
  ANIMATION_FACETS,
  BOUND_KINDS,
  CITATION_PARTS,
  CLOSURE_BASES,
  EARLY_ANCHORED_PROPERTIES,
  frameIndex,
  INSTRUMENT_FIELDS,
  INSTRUMENT_UNBOUNDED,
  LATE_ANCHORED_PROPERTIES,
  LIMIT_KINDS,
  MEASUREMENT_KINDS as KINDS,
  REACH_MARKER,
  REVEAL_CHANNELS,
  TEMPORAL_PROPERTIES,
  TEMPORAL_PROPERTY_ANCHOR,
  UI_ELEMENT_ROLES,
  VISUAL_REFERENCE_STATES,
} from "./reference-vocabulary.mjs";
import { emptyContainer, emptyRequiredProblems } from "./lib/required-fields.mjs";
import { norm } from "./name-match.mjs";
import { loadSpans, spanFitProblems, SPAN_ID_RE, spanIndex } from "./reference-spans.mjs";
import { boxOutsideFrame } from "./ui-scene.mjs";

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const positive = (n) => finite(n) && n > 0;

// THE CONFIDENCE CAP COMPARES THE MEANING, NOT THE SPELLING. An exact `=== "high"` comparison lets
// `"HIGH"` preserve the human meaning — and every reader's reading of it — while stepping around the
// restriction entirely. A cap a shift key defeats is a cap in name. `"medium-high"` is not high.
//
// THREE CAPS NOW SHARE IT — `timescaleBasis:"assumed"`, `shading.provenance:"author-reported"` and
// `visualReference.state:"no-reference-in-footage"` — which is why it is one helper and not three
// comparisons: the failure being guarded is identical in all three (a number or a state nobody
// established carried at HIGH confidence into a design document) and a cap that drifts between
// three spellings is two caps and a hole.
const isHigh = (c) => String(c ?? "").trim().toLowerCase() === "high";

// Declared-vs-derived agreement. Rounding a frame interval to 1 decimal place is fine; a span that
// disagrees with interval x (count-1) by more than this is a number that was typed, not computed,
// and the arithmetic is what makes that visible.
export const ARITHMETIC_TOLERANCE = 0.05;

// DISAGREEMENT IS THE DEFAULT WHEN THE ARITHMETIC CANNOT BE DONE. `intervalMs: 1e308` times nine
// samples overflows to Infinity, `Infinity / Infinity` is NaN, and `NaN > 0.05` is FALSE — so the
// grossest possible interval error made the objection disappear rather than fire. A comparison that
// cannot be evaluated has not been passed; it has not been run, and that is a refusal.
const disagrees = (a, b) => {
  if (!finite(a) || !finite(b)) return true;
  const ratio = Math.abs(a - b) / Math.max(Math.abs(b), 1e-9);
  return !Number.isFinite(ratio) || ratio > ARITHMETIC_TOLERANCE;
};

// `WxH` — the capture a box was read out of. A box with no resolution is a set of numbers with no
// frame to be in, and two boxes from two resolutions differ by the scale rather than by the game.
export const RESOLUTION_RE = /^\d{2,5}\s*[x×]\s*\d{2,5}$/i;

export function citationProblems(c, where) {
  const p = [];
  if (!c || typeof c !== "object") return [`${where}: no citation`];
  for (const k of CITATION_PARTS)
    if (c[k] === undefined || c[k] === null || c[k] === "" || emptyContainer(c[k]))
      p.push(
        `${where}: citation is missing "${k}" — a frame reference is (clip, frame, extraction, fps) and is ambiguous without all four. Two extractions of one clip using the same f_#### names already put two agents on different images.`,
      );
  // PRESENT IS NOT THE SAME AS USABLE, and fps is the field where the difference is load-bearing.
  // The string `"29.629"` satisfies the presence check above and then fails every `positive(fps)`
  // guard downstream — which SILENTLY DISABLES the whole frame-derived arithmetic block and the
  // source-resolution floor with it. The record still reads as fully cited while its declared span
  // has stopped being checked against anything. A type error must not buy an exemption.
  //
  // UNCONDITIONAL, AND NOT IN `RETROACTIVE_RULES`, DELIBERATELY. The ramp exists for rules that
  // impose a NEW OBLIGATION on records written before them — a field to declare, an argument to
  // make. This imposes none: `fps` was already mandatory, and this only says the mandatory field
  // must be the type every consumer of it already assumes. A record that "passes" today with a
  // quoted frame rate has had its frame arithmetic silently switched off, which is the vacuous pass
  // this module exists against, so ramping it would ramp the reporting of a check that is already
  // not running.
  if (c.fps !== undefined && c.fps !== null && c.fps !== "" && !positive(c.fps))
    p.push(
      `${where}: citation.fps is ${JSON.stringify(c.fps)} — fps must be a positive finite NUMBER, not a string or a non-number. Every check that RECOMPUTES a span from the cited frames is gated on a numeric fps, so a quoted frame rate does not weaken those checks, it turns them off, and the author's declared numbers become the only evidence there is.`,
    );
  return p;
}

// Words that appear in a `what` or a region label without naming the SUBJECT: units, the act of
// measuring, and the shape of the thing being measured. Kept deliberately short — this list only
// has to stop the two phrasings from being trivially disjoint, not to understand English.
const GENERIC_WORDS = new Set(
  `a an and at between by for from in of on over per the to with
   area band box col column duration edge frame frames fps height interval length level
   luminance measurement ms pixel pixels position px rect region row s sec second seconds
   size span time timing transit value width x y zone`.split(/\s+/),
);

const subjectWords = (s) =>
  new Set(
    String(s ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
      .filter((w) => w && !GENERIC_WORDS.has(w)),
  );

// THE BINDING, and the only part of it a machine can check: the region must SAY what is in it,
// and what it says must share a subject word with the claim. `what: "tile flight duration"` +
// `sourceRegion.of: "tray slot"` is the real defect and is now a refusal. Lexical overlap is a
// weak test and it is the RIGHT weak test — the strong version (does this rectangle contain that
// object?) needs the footage, so when the two genuinely diverge the record says so in
// `regionSubjectNote` and the divergence becomes attributable rather than invisible.
export function regionSubjectProblems(m, where) {
  const of = m?.sourceRegion?.of;
  if (typeof of !== "string" || !of.trim())
    return [
      `${where}: sourceRegion must name what is IN it (\`of\`) — an unlabelled rectangle cannot be checked against the claim, and "the right property on the wrong region" is the failure this record exists to catch`,
    ];
  if (String(m.regionSubjectNote ?? "").trim()) return [];
  const subject = subjectWords(m.what);
  const region = subjectWords(of);
  if (subject.size === 0 || region.size === 0) return [];
  for (const w of region) if (subject.has(w)) return [];
  return [
    `${where}: the measured region ("${of}") names nothing in common with the claim ("${m.what}") — this is the shape of the 2x-wrong duration: a tray region timed while the claim named the tile flight. Either measure the subject's own region, or state in \`regionSubjectNote\` why this region measures that subject.`,
  ];
}

// ── the UI-element record ────────────────────────────────────────────────────
// THE KIND THAT CARRIES A BOX. Everything above measures a scalar; a screen's layout is
// rectangles, and until this kind existed "the popup's button sits here at this size" could not be
// written down at all — so UI fidelity was a matter of taste and a flat screenshot pasted as a
// background would have satisfied every check in the route.
//
// `role` is PRIORITY-1 information and is required for that reason. The capability the reference
// route is testing is whether a screen was BROKEN INTO ITS PARTS, each individually replaceable;
// a record that names a box but not what kind of thing occupies it describes a rectangle, not an
// element, and cannot support a reskin.
//
// `resolution` is required for the same reason a `layout` measurement records the aspect: a box is
// meaningless without the frame it was read in, and comparing boxes across resolutions measures
// the scale rather than the game.
//
// `unresolved` is the honest answer where the footage cannot settle a detail — and it is NOT an
// exemption. It demands a `remedy` (what would resolve it) and an `assumed` (the value the build is
// using meanwhile, declared as an assumption), and ui-fidelity.mjs counts it as outstanding work.
// A silent guess is the failure this field exists against.
export function uiElementProblems(m, where) {
  const p = [];
  const named = (v) => typeof v === "string" && v.trim() !== "";
  if (!named(m.screen))
    p.push(
      `${where}: a ui-element measurement must name the \`screen\` it is on — the screens-flowchart inventory id (S2, P1) or its name. Unattributed, it measures a rectangle belonging to no screen and no check can tell which screen it covers.`,
    );
  if (!named(m.element))
    p.push(
      `${where}: a ui-element measurement must name the \`element\` — the flowchart element table's own name for it, so recall is checkable ("is every element the design names measured?")`,
    );
  if (!UI_ELEMENT_ROLES.includes(m.role))
    p.push(
      `${where}: \`role\` must be one of ${UI_ELEMENT_ROLES.join(" | ")} — the role is PRIORITY-1 information: it is how a screen is shown to be broken into individually replaceable parts rather than pasted as one picture`,
    );
  const b = m.box;
  if (!b || typeof b !== "object" || Array.isArray(b))
    p.push(`${where}: a ui-element measurement must carry \`box\` {x,y,w,h} in SOURCE pixels`);
  else {
    for (const k of ["x", "y", "w", "h"])
      if (!finite(b[k])) p.push(`${where}: box.${k} must be a finite number of source pixels`);
    if (finite(b.w) && b.w <= 0) p.push(`${where}: box.w must be positive — a zero-width element is not an element`);
    if (finite(b.h) && b.h <= 0) p.push(`${where}: box.h must be positive — a zero-height element is not an element`);
  }
  if (!named(m.resolution) || !RESOLUTION_RE.test(m.resolution))
    p.push(
      `${where}: a ui-element measurement must record the source \`resolution\` its box was measured at (e.g. "1170x2532") — a box with no frame is a set of numbers, and boxes compared across resolutions measure the scale rather than the game`,
    );
  else {
    // THE BOX MUST BE IN ITS OWN FRAME. `{x:-9000, y:-9000, w:1, h:1}` satisfied every field check
    // above and evaded the full-bleed coverage test by being an impossible rectangle — a box
    // outside the frame it declares measures nothing that is on screen.
    const outside = boxOutsideFrame(m.box, m.resolution);
    if (outside) p.push(`${where}: ${outside}`);
  }
  // THE DECLARED UNCERTAINTY OF THE BOX, WHICH SETS THE TOLERANCE IT IS JUDGED AT. It may only
  // LOOSEN a comparison (ui-fidelity.mjs takes max(default, declared)), so a wrong number here
  // cannot buy a tighter check — but it can buy a looser one, which is why it must be a positive
  // finite quantity with a stated provenance rather than a free-text "+/- 5 px" in `notes`. A ±
  // that lives only in prose is an uncertainty NOTHING can enforce.
  if (m.boxUncertaintyPx !== undefined && m.boxUncertaintyPx !== null && !(finite(m.boxUncertaintyPx) && m.boxUncertaintyPx > 0))
    p.push(`${where}: \`boxUncertaintyPx\` must be a positive finite number of SOURCE pixels — how far this box's own value wanders`);
  if (m.plateau !== undefined && m.plateau !== null) {
    if (typeof m.plateau !== "object" || Array.isArray(m.plateau)) p.push(`${where}: \`plateau\` must be an object {frames, sampledAt, stabilityPx, provenance}`);
    else {
      if (!(finite(m.plateau.stabilityPx) && m.plateau.stabilityPx > 0))
        p.push(
          `${where}: \`plateau.stabilityPx\` must be a positive finite number of source pixels — a plateau with no stated stability says the value holds still without saying how still, and the comparison tolerance is derived from exactly that number`,
        );
      if (!["measured", "assumed"].includes(m.plateau.provenance))
        p.push(`${where}: \`plateau.provenance\` must be "measured" or "assumed" — a tolerance widened on an ASSUMED stability is an undetermined pass, not a clean one, and the two must not blur`);
    }
  }
  // `node` IS OPTIONAL AND, WHEN PRESENT, MUST ADDRESS SOMETHING. An empty string used to match
  // EVERY node in a scene (`norm("")` is `""`, and every string contains ""), so the one field that
  // says which node an element is turned into a wildcard by being left blank.
  if (m.node !== undefined && m.node !== null) {
    if (!named(m.node))
      p.push(
        `${where}: \`node\` is present but empty — an empty node name is a wildcard that matches every node in the scene and therefore addresses none of them. Omit the field to fall back to the element name, or name the node.`,
      );
    else if (norm(m.node).length < 2)
      p.push(`${where}: \`node\` "${m.node}" carries fewer than 2 identifying characters — a token that short addresses the whole scene rather than one node in it`);
  }
  if (m.unresolved === true) {
    if (!named(m.remedy))
      p.push(`${where}: unresolved:true must carry a \`remedy\` — what would resolve it (the shot to film, the frame to re-extract)`);
    if (m.assumed === undefined || m.assumed === null || m.assumed === "")
      p.push(`${where}: unresolved:true must declare the \`assumed\` value the build uses meanwhile — an undeclared fallback is the silent guess this field exists against`);
  }
  // THE SAME BINDING the region rule enforces, one level down: the element name and the claim must
  // share a subject word, so "what: tray slot pitch" + "element: Close button" is a refusal rather
  // than a habit. `regionSubjectNote` is the declared escape when the two genuinely diverge.
  if (named(m.element) && !String(m.regionSubjectNote ?? "").trim()) {
    const subject = subjectWords(m.what);
    const el = subjectWords(m.element);
    if (subject.size && el.size && ![...el].some((w) => subject.has(w)))
      p.push(
        `${where}: the element ("${m.element}") names nothing in common with the claim ("${m.what}") — either measure the element the claim is about, or state in \`regionSubjectNote\` why this box measures that element`,
      );
  }
  return p;
}

// ── the behavioural claim ────────────────────────────────────────────────────
// AN ORTHOGONAL FIELD, NOT A KIND. A claim about how something BEHAVES can sit on any kind —
// layout (does the part move?), colour (does the tint pulse?), count (does the tray refill?) — so a
// `behavioural` KIND would strand each kind's own requirements and invite duplicate record pairs.
// What changes is not what was measured; it is what the number is being asked to support.
//
// PORTED FROM THE REFERENCE-LANE R&D RUN, 2026-08-16/17, and the finding is kept here with its
// numbers because they are why the rule is trusted. One frame measured a moving part at its rest
// position, at 0 +/- 2 px. That measurement is CORRECT. It became "there is no aiming" — at HIGH
// confidence, in a GDD's executive summary — and the part does aim: it holds a pose for 1.5-1.8 s
// and re-aims inside one 16.7 ms frame, sweeping 180 px about its rest centre. So a right
// measurement, one frame, and a behavioural reading produced a wrong rule.
//
// AND "ENOUGH DISTANCE APART" IS THE LOAD-BEARING HALF, NOT "MORE THAN ONE". Ten frames were cited
// for that claim. All ten landed inside a single 1.5 s hold, so they are n = 1 with a bigger number
// written on it — and a check that counted frames would have PASSED them. The refusal therefore
// runs off the sample WINDOW measured against the timescale of the behaviour claimed, not off the
// sample count.
//
// THE TWO TIMESCALES, and the definitions are the whole design:
//   `eventTimescaleMs` — the duration of the SHORTEST state or transition the claim must
//       DISTINGUISH. "It never re-aims" must distinguish the re-aim itself: 16.7 ms, and 29.629 fps
//       cannot resolve it, so that claim is refusable arithmetic at the frame rate alone. "It takes
//       different positions between shots" only has to tell one HOLD from another: ~1500 ms,
//       comfortably resolvable — same footage, different claim, different bar.
//   `cycleTimescaleMs` — the period over which the behaviour is expected to repeat or change state
//       (there, the ~1650 ms firing cadence). The sample window must cover two of these.
//
// Note what the two rules jointly imply for that claim: span >= 2 x 1650 ms at an interval
// <= 16.7 ms is ~198 samples. The re-test that actually refuted it took 220. The floor is not a
// taste; it is the size of the evidence the answer required all along.
//
// ── KNOWN UNFIXED, AND IT IS THE CENTRAL ONE ────────────────────────────────────────────────
// PORTED WITH THE FUNCTION, DELIBERATELY AND VERBATIM IN SUBSTANCE. A validator whose known hole is
// documented is a different artifact from one that looks sound; stripping this paragraph during the
// port would launder a known-partial check into an apparently-complete one, which is the family of
// failure this whole rule exists against.
//
// BOTH TIMESCALES ARE AUTHOR-DECLARED WITH NO INDEPENDENT LOWER BOUND, so every rule below is
// measured against numbers the author chose. The R&D run's own adversarial review demonstrated the
// consequence directly: declare `eventTimescaleMs` and `cycleTimescaleMs` both as 150 and the
// ten-pixel-identical-frames record itself PASSES, because a real 303.756 ms hold then reads as
// 303.76 / 150 = 2.025 cycles. Nothing is malformed in that record; the coverage rule simply has a
// denominator the author supplies. `eventTimescaleMs <= cycleTimescaleMs` is no protection, and
// DEFLATING the cycle is the useful attack.
//
// The fix is not a tighter number, it is a SOURCE: `eventTimescaleFrom` and `cycleTimescaleFrom`
// citing DISTINCT, non-self, scalar `kind:"timing"` records with convertible units, with the
// effective timescales COMPUTED from those records instead of trusted as declared. That is a
// migration, not a tightening, and it is deliberately not required yet: it would break honest
// first-pass work, and `assumed` must stay fillable at low/medium authority. What HAS landed is the
// cheap half — a record may no longer cite itself as its own measured source (see
// `measurementsVerdict`). That refuses the SPELLING, not the evidence: the same record with a prose
// `timescaleFrom` still passes, and `__fixtures__/behavioural-sampling/bad-informed.json` freezes
// exactly that, so the gap is a standing statement rather than something anyone has to rediscover.
//
// AND THE TEMPORAL MIGRATION MADE IT MORE LOAD-BEARING, NOT LESS. Nothing in that pass gave a
// timescale an independent source: the records that carry the corrected depth findings each declare
// `timescaleBasis: "assumed"` with a PROSE `timescaleFrom`, are therefore capped at medium
// confidence, and pass. That is the honest first-pass shape this gap was left open for, and it is
// the shape a corpus's most consequential behavioural claims tend to be written in.
//
// WHAT A LIVE RUN WOULD BE EXPECTED TO SURFACE, stated without inventing a number: this harness
// holds no ledger of its own, so the rules below have been exercised only against the frozen
// corpora. On a project ledger the first migration pass should be expected to surface (a) records
// carrying a behavioural reading with no `behavioural` block at all — INVISIBLE here by
// construction, and the reach line will say so with `behavioural 0 of N`; (b) declared blocks whose
// `spanMs` covers less than two declared cycles; and (c) declared blocks whose timescales are
// `assumed` at high confidence. No count is claimed for any of the three.

// How the two timescales were arrived at. `measured` must point at where; `assumed` is permitted and
// CAPPED — it cannot carry high confidence, because "I picked a plausible number" is exactly the
// input that produced a HIGH-confidence wrong answer.
export const TIMESCALE_BASES = ["measured", "assumed"];

// WHAT THE SAMPLES ARE. `continuous` follows one process through time and must not skip over the
// state it distinguishes; `instances` observes N independent occurrences of a repeating event
// ("6 launches", "7 of 7 flights") where the silence BETWEEN occurrences is not evidence and no gap
// rule applies to it. Declared, never defaulted: a default is a parameter choice made silently, and
// it is the parameter the sampling rules turn on.
//
// This cannot be used to evade the central refusal. The span-coverage rule applies to BOTH models,
// and the span rule is what refuses the clustered-frames shape — declaring `instances` on it changes
// nothing, because ten consecutive frames are not ten instances of a 1650 ms cycle either. What the
// enum buys is only that a correct population claim stops being mis-refused.
export const SAMPLING_MODELS = ["continuous", "instances"];

// A sample window shorter than TWO characteristic periods can lie entirely inside one steady state —
// which is what ten pixel-identical frames were. Any window of length >= 2 x period contains at
// least one full period of a behaviour with that period, so it contains at least one transition if
// there is one to see. Below that, "we saw no change" and "we sampled one state" are the same
// observation, and nothing distinguishes them.
export const SPAN_COVERAGE_MULTIPLE = 2;

export function behaviouralProblems(m, where) {
  const b = m?.behavioural;
  const p = [];
  if (typeof b !== "object" || b === null || Array.isArray(b))
    return [`${where}: \`behavioural\` must be an object — see the field contract in reference-measurements.mjs`];

  const named = (v) => typeof v === "string" && v.trim() !== "";
  if (!named(b.claim))
    p.push(
      `${where}: a behavioural record must state the \`claim\` its value supports — what the game is asserted to DO. This is the subject, not the justification: the refusal below runs off the numbers, never off this sentence.`,
    );
  if (!SAMPLING_MODELS.includes(b.samplingModel))
    p.push(
      `${where}: \`behavioural.samplingModel\` must be one of ${SAMPLING_MODELS.join(" | ")} — "continuous" follows one process through time and owes a gap rule; "instances" observes N independent occurrences of a repeating event, where the silence between them is not evidence. There is no default, because that choice is what the sampling rules turn on.`,
    );
  if (!TIMESCALE_BASES.includes(b.timescaleBasis))
    p.push(
      `${where}: \`behavioural.timescaleBasis\` must be one of ${TIMESCALE_BASES.join(" | ")} — a timescale recomputed from footage and one the author picked are not the same evidence and must not read the same`,
    );
  if (b.timescaleBasis === "measured" && !named(b.timescaleFrom))
    p.push(
      `${where}: timescaleBasis:"measured" must say WHERE in \`timescaleFrom\` — a measurement id (M-###) or the derivation. "Measured" with no pointer is "assumed" wearing the better word.`,
    );
  // THE CONFIDENCE CAP. `assumed` is allowed — a first pass often has no measured cadence — but the
  // failure being guarded is not a missing number, it is a guessed number carried at HIGH confidence
  // into a design document. So the guess is permitted and its authority is not.
  if (b.timescaleBasis === "assumed" && isHigh(m?.confidence))
    p.push(
      `${where}: confidence:"high" on a behavioural claim whose timescales are timescaleBasis:"assumed" — the sampling adequacy rests on numbers nobody measured, so it cannot be established at high confidence. Measure the cadence (and cite it in \`timescaleFrom\`), or drop to medium.`,
    );

  if (!positive(b.eventTimescaleMs))
    p.push(
      `${where}: \`behavioural.eventTimescaleMs\` must be a positive number of milliseconds — the SHORTEST state or transition this claim must distinguish. A claim that something never happens must resolve the happening.`,
    );
  if (!positive(b.cycleTimescaleMs))
    p.push(
      `${where}: \`behavioural.cycleTimescaleMs\` must be a positive number of milliseconds — the period over which the behaviour is expected to repeat or change state`,
    );
  if (positive(b.eventTimescaleMs) && positive(b.cycleTimescaleMs) && b.eventTimescaleMs > b.cycleTimescaleMs)
    p.push(
      `${where}: eventTimescaleMs (${b.eventTimescaleMs}) exceeds cycleTimescaleMs (${b.cycleTimescaleMs}) — a state cannot outlast the cycle that contains it; one of the two is wrong`,
    );

  // THE RECOMPUTABLE ARTIFACT. The frames themselves, so span and interval are derivable by a
  // verifier rather than asserted by the author — and so "ten frames" can be seen to be ten
  // CONSECUTIVE frames.
  //
  // THE SHORT-SAMPLE ERROR IS NOT A REASON TO STOP LOOKING. This used to `return` here, which
  // suppressed the span, interval, arithmetic, frame, gap, coverage and resolution diagnostics for
  // every record that tripped it — so a record with one frame AND a negative span AND a string
  // interval reported exactly one problem and hid the rest. It cannot yield ok:true either way; the
  // only thing the early exit bought was a thinner error report on the worst records.
  const frames = Array.isArray(b.sampleFrames) ? b.sampleFrames : [];
  if (!Array.isArray(b.sampleFrames) || b.sampleFrames.length < 2)
    p.push(
      `${where}: a behavioural claim must list its \`sampleFrames\` — at least two, and in practice many more. One frame is a fact about that frame; it becomes a claim about the game only by a step nothing here can check. This is the shape a CORRECT single-frame measurement takes when it is read as a statement about what the game does.`,
    );

  // EVERY CITED FRAME MUST RESOLVE, AND ONE THAT DOES NOT FAILS ITS OWN RECORD. This used to be an
  // all-or-nothing gate: a SINGLE entry `frameIndex()` could not read — one `frame_00309` where the
  // extractor writes `f_00309` — silently switched off the derived-span comparison, the clustering
  // clause and the source-resolution floor for the WHOLE array, and no problem was reported for the
  // entry that did it. The most consequential thing an unreadable filename can do must not be to
  // disable the checks that would have read it.
  const idx = frames.map(frameIndex);
  const unreadable = frames.filter((_, i) => idx[i] === null);
  if (unreadable.length)
    p.push(
      `${where}: \`behavioural.sampleFrames\` carries ${unreadable.length} entr${unreadable.length === 1 ? "y" : "ies"} with no readable f_#### frame index (${unreadable
        .slice(0, 3)
        .map((f) => JSON.stringify(f))
        .join(", ")}${unreadable.length > 3 ? ", …" : ""}) — the frames are what makes span and interval RECOMPUTABLE instead of asserted, so an entry the extractor's own naming cannot be read out of removes exactly the evidence this field exists to carry. Cite the extractor's filenames.`,
    );

  // DUPLICATES ARE COUNTED ON THE RESOLVED FRAME, NOT THE TYPED STRING. `f_00300.png` and
  // `.\f_00300.png` are two spellings of ONE image, and the raw-string comparison called them two
  // samples — which is literally n = 1 with a bigger number written on it, the exact shape this whole
  // field exists to refuse, reachable with two lines of JSON.
  const readable = idx.filter((n) => n !== null);
  if (new Set(readable).size !== readable.length)
    p.push(
      `${where}: \`behavioural.sampleFrames\` repeats a frame — a duplicate inflates the count without adding an observation. Two entries that resolve to the same f_#### index are one observation however differently they are spelled.`,
    );

  const count = frames.length;
  const span = b.spanMs;
  const interval = b.intervalMs;
  if (!positive(span))
    p.push(`${where}: \`behavioural.spanMs\` must be a positive number — the wall-clock window the samples cover`);
  if (!positive(interval))
    p.push(`${where}: \`behavioural.intervalMs\` must be a positive number — the sampling interval between them`);

  // (1) THE INTERNAL ARITHMETIC. Three declared numbers that must agree with each other. An author
  // who types a plausible span cannot also type a plausible interval and a plausible count.
  if (positive(span) && positive(interval) && count >= 2) {
    const implied = interval * (count - 1);
    if (disagrees(span, implied))
      p.push(
        `${where}: spanMs ${span} disagrees with intervalMs ${interval} x (${count} samples - 1) = ${implied.toFixed(1)} — the declared window, interval and sample count must be the same sampling. A set of individually plausible numbers that do not multiply is a set that was typed.`,
      );
  }

  // (2) THE SAME ARITHMETIC AGAINST THE FRAMES AND THE fps, which is where the author's numbers meet
  // the evidence. Only runs when every cited frame carries an index and the citation an fps — and
  // both of those are now REFUSALS in their own right above, so the gate can no longer be opened by
  // supplying a bad value for either.
  const fps = m?.citation?.fps;
  const framesParse = positive(fps) && count >= 2 && idx.every((n) => n !== null);
  if (framesParse) {
    const derived = ((Math.max(...idx) - Math.min(...idx)) * 1000) / fps;
    // A NON-POSITIVE DERIVED SPAN IS PROOF, NOT AN ABSENCE OF EVIDENCE. `positive(derived)` used to
    // guard this comparison, so frames that all resolve to ONE instant were treated as the benign
    // "nothing to compare" case — when zero derived span is the strongest possible finding: every
    // sample is the same moment, and no declared span can be true of it.
    if (!positive(derived))
      p.push(
        `${where}: the ${count} cited sampleFrames all resolve to ONE source frame (f_${Math.min(...idx)}) — a derived span of ${derived} ms. However many entries are listed and whatever \`spanMs\` says, this is a single instant: n = 1 with a bigger number written on it.`,
      );
    else if (positive(span) && disagrees(span, derived))
      p.push(
        `${where}: spanMs ${span} disagrees with the cited frames — f_${Math.min(...idx)}..f_${Math.max(...idx)} at ${fps} fps is ${derived.toFixed(1)} ms. The frames are the evidence; the declared span is not.`,
      );

    // THE INTERVAL MEETS THE EVIDENCE DIRECTLY, and this closes a gap that opened between two rules
    // that each looked airtight. `intervalMs` was only ever compared to the DECLARED span, and the
    // declared span only to the frames — two independent 5% bands in series, so an interval could sit
    // ~10% away from the truth with both comparisons passing (a declared 110 ms over a real 100 ms
    // mean, which also inflated the maximum cycle the coverage rule would accept by ~2.5%). Chained
    // tolerances multiply; the fix is to compare the interval against the frames too, rather than to
    // argue about the size of either band.
    if (positive(interval) && count >= 2 && positive(derived)) {
      const meanDerived = derived / (count - 1);
      if (disagrees(interval, meanDerived))
        p.push(
          `${where}: intervalMs ${interval} disagrees with the cited frames — f_${Math.min(...idx)}..f_${Math.max(...idx)} at ${fps} fps over ${count} samples is a mean interval of ${meanDerived.toFixed(1)} ms. Checking the interval only against the DECLARED span put two tolerances in series, and an interval this far out is what widens the cycle the coverage rule will accept.`,
        );
    }

    // THE CLUSTERING CLAUSE, and it is the central failure in its purest form. A mean interval over a
    // clustered set — two frames per occurrence, seven occurrences, minutes apart — is a summary
    // statistic hiding the gaps, exactly as "ten frames" hid the fact that all ten sat inside one
    // hold. A wide span plus a flattering mean says nothing about what happened between the bursts,
    // so the LARGEST gap is what has to clear the state being distinguished.
    const sorted = [...idx].sort((a, b) => a - b);
    let maxGap = 0;
    for (let i = 1; i < sorted.length; i++) maxGap = Math.max(maxGap, sorted[i] - sorted[i - 1]);
    const maxGapMs = (maxGap * 1000) / fps;
    if (b.samplingModel === "continuous" && positive(b.eventTimescaleMs) && maxGapMs > b.eventTimescaleMs)
      p.push(
        `${where}: the cited frames leave a ${maxGapMs.toFixed(1)} ms gap between consecutive samples, longer than the ${b.eventTimescaleMs} ms state this claim must distinguish — the samples are CLUSTERED, and a wide span with a flattering mean interval (${(span / (count - 1)).toFixed(1)} ms) says nothing about what happened inside the gaps`,
      );
  }

  // (3) THE COVERAGE REFUSAL. Not "how many frames?" — "how WIDE a window, against the timescale of
  // the behaviour?" Ten consecutive frames span ~304 ms of a 1650 ms cadence: 0.18 of one period,
  // every sample inside one hold, and the conclusion "it never moves" is unreachable from it. This is
  // the clause a count-based check does not have, and it is the reason a count-based check would have
  // passed the original defect.
  if (positive(span) && positive(b.cycleTimescaleMs)) {
    const need = SPAN_COVERAGE_MULTIPLE * b.cycleTimescaleMs;
    if (span < need)
      p.push(
        `${where}: the samples span ${span} ms of a behaviour whose cycle is ${b.cycleTimescaleMs} ms — ${(span / b.cycleTimescaleMs).toFixed(2)} of one period, where ${SPAN_COVERAGE_MULTIPLE} are required. A window this short can lie entirely inside ONE steady state, and then "we saw no change" and "we sampled one state" are the same observation. ${count} samples do not fix it: this is exactly a run of consecutive frames inside one hold being read as "it never happens".`,
      );
  }

  // (4) THE RESOLUTION FLOOR, sampling side. Sampling more slowly than the state you must distinguish
  // steps over it by construction. `continuous` only — for a population of independent instances the
  // spacing between occurrences carries no information and constrains nothing.
  if (
    b.samplingModel === "continuous" &&
    positive(interval) &&
    positive(b.eventTimescaleMs) &&
    interval > b.eventTimescaleMs
  )
    p.push(
      `${where}: sampled every ${interval} ms while the claim must distinguish a ${b.eventTimescaleMs} ms state — the sampling steps over the very thing being claimed about`,
    );

  // (5) THE RESOLUTION FLOOR, source side, and the cheapest check here: the footage itself cannot
  // carry the claim. A 16.7 ms transition is undetectable at 29.629 fps NO MATTER how it is sampled,
  // and half this input (`citation.fps`) is already on every record in the ledger.
  if (positive(fps) && positive(b.eventTimescaleMs)) {
    const framePeriod = 1000 / fps;
    if (framePeriod > b.eventTimescaleMs)
      p.push(
        `${where}: cited at ${fps} fps (one frame every ${framePeriod.toFixed(1)} ms) for a claim that must distinguish a ${b.eventTimescaleMs} ms state — undetectable at this frame rate by construction, whatever the sample count. Re-extract from the highest-rate master available, or state a claim this footage can carry.`,
      );
  }

  return p;
}

// ── the shading claim ────────────────────────────────────────────────────────
// AN ORTHOGONAL FIELD, NOT A KIND — the same conclusion `behavioural` above already reaches, and it
// is forced by the subject matter rather than by consistency: a face-to-face value RATIO is a
// `colour` claim, a specular sweep RATE is a `timing` claim, a penumbra WIDTH is a `layout` claim. A
// `shading` KIND would strand each of those kinds' own required fields (layout's aspect/resolution,
// timing's eventEdges/sourceRegion) and invite duplicate record pairs — one to carry the number, one
// to carry the shading. What changes is not what was measured; it is what it is asked to say.
//
// WHAT THIS IS, AND — STATED FIRST, BECAUSE OVERCLAIMING HERE WOULD BE THE DEFECT THIS WHOLE BODY OF
// WORK EXISTS TO REMOVE — WHAT IT IS NOT. This is an ENABLING SCHEMA. It makes a lighting question
// askable, citable and arithmetically checkable. IT DOES NOT DETECT A SHADING DEFECT. Nothing below
// reads a pixel. On the R&D run that produced it, a gameplay stack rendered 3.94x too dark, and the
// independent verification of that run concluded the defect could not have been caught by anything
// cheap, because the failing quantity had never been extracted at all. The protocol makes the
// question askable; it does not detect the defect. A record that never declares `shading` is
// invisible to every line here, and the reach line says so in every run.
//
// THE ANTI-RITUAL RULE, and it is the reason there is no `shadingNotes` box. A required free-text
// field is satisfied by typing "shading looks correct", which manufactures authority and teaches an
// agent to write a sentence instead of measuring. So the author's choices are deliberately narrow:
// they pick a PROTOCOL and supply a SCOPE (which object, which two regions, which frames). The
// protocol owns the method — how many levels, what they are called, and what arithmetic the declared
// ratio must satisfy. Everything else is recomputed.

// EXPOSURE-INDEPENDENT BY CONSTRUCTION. Every protocol is a RATIO of two named levels, never an
// absolute brightness: a ratio survives the reference's own exposure, the recording's gamma and the
// extractor's colour handling, and an absolute value survives none of them.
//
// `crossFrame` — the method inherently spans frames, so the record MUST carry `behavioural` and MUST
//   state its `dynamics`. A highlight that does not move is a painted one; a still cannot tell the
//   two apart, so a single-frame specular or contact claim is not a weak claim, it is not a claim.
// `motionRequired` — the record must cite a measurement establishing that the SUBJECT ITSELF moved
//   across the same window. This is what "does the dip track the geometry?" reduces to: the shading
//   samples and the motion evidence have to be the same frames of the same clip, and that is
//   recomputable rather than assertable.
export const SHADING_PROTOCOLS = {
  "face-ratio-v1": {
    what: "two faces of ONE object in one frame — is the geometry lit at all",
    levels: ["lit-face", "shadowed-face"],
    crossFrame: false,
    motionRequired: false,
  },
  "key-ambient-v1": {
    what: "the same surface under the key light and in ambient only — how hard the key is",
    levels: ["key-lit", "ambient-only"],
    crossFrame: false,
    motionRequired: false,
  },
  "specular-sweep-v1": {
    what: "a specular peak against the diffuse base it sits on, tracked as the surface turns",
    levels: ["specular-peak", "diffuse-base"],
    crossFrame: true,
    motionRequired: true,
  },
  "contact-occlusion-v1": {
    what: "the ground under a resting object against clean ground — and whether the dip follows it",
    levels: ["unoccluded-ground", "contact-dip"],
    crossFrame: true,
    motionRequired: true,
  },
  "penumbra-v1": {
    what: "a cast shadow's core against full light, at the measured penumbra width",
    levels: ["umbra", "full-light"],
    crossFrame: false,
    motionRequired: false,
  },
  "bevel-rim-v1": {
    what: "an edge bevel's rim against the face behind it, at the measured rim width",
    levels: ["rim", "face"],
    crossFrame: false,
    motionRequired: false,
  },
};
export const SHADING_PROTOCOL_IDS = Object.keys(SHADING_PROTOCOLS);

// THE CLAIM THAT MAKES IT A BEHAVIOUR CLAIM. `undetermined` is a first-class answer and the correct
// one from a single frame — it is what an honest static measurement says about dynamics.
export const SHADING_DYNAMICS = ["real-time", "baked", "undetermined"];

// RECOMPUTED vs AUTHOR-REPORTED, and it is not decoration: `author-reported` is permitted and
// CAPPED, exactly as `timescaleBasis:"assumed"` is. The failure being guarded is not a missing
// verifier, it is a number nobody recomputed carried at HIGH confidence into a design document.
export const SHADING_PROVENANCE = ["recomputed", "author-reported"];

// The declared ratio must be the quotient of the levels the author also declared. An author who
// types a plausible ratio cannot also type two plausible levels that produce it.
export const SHADING_RATIO_TOLERANCE = 0.02;

/**
 * The frame window a record actually covers — its samples, else its citation. `frames` is the SET,
 * not just the extremes: overlap has to be counted, because a window is an interval only if the
 * frames inside it were actually looked at, and `min`/`max` alone cannot tell a 200-frame sweep from
 * its two endpoints.
 */
export function frameWindow(m) {
  const frames =
    Array.isArray(m?.behavioural?.sampleFrames) && m.behavioural.sampleFrames.length
      ? m.behavioural.sampleFrames
      : [m?.citation?.frame];
  const idx = frames.map(frameIndex).filter((n) => n !== null);
  if (!idx.length) return null;
  const set = new Set(idx);
  return { clip: m?.citation?.clip ?? null, min: Math.min(...idx), max: Math.max(...idx), frames: set };
}

export function shadingProblems(m, where) {
  const s = m?.shading;
  const p = [];
  if (typeof s !== "object" || s === null || Array.isArray(s))
    return [`${where}: \`shading\` must be an object — see the protocol table in reference-measurements.mjs`];
  const named = (v) => typeof v === "string" && v.trim() !== "";
  const proto = SHADING_PROTOCOLS[s.protocol];
  if (!proto) {
    p.push(
      `${where}: \`shading.protocol\` must be one of ${SHADING_PROTOCOL_IDS.join(" | ")} — the protocol owns the METHOD (how many levels, what they are called, what the ratio must equal) and the author supplies only the scope. A shading record whose method is chosen per-record is a prose field wearing a schema.`,
    );
    return p;
  }
  if (!named(s.subject))
    p.push(
      `${where}: \`shading.subject\` must name WHAT was measured — the object and the two regions on it. An unlabelled ratio is two numbers with nothing to be about.`,
    );
  if (!SHADING_PROVENANCE.includes(s.provenance))
    p.push(
      `${where}: \`shading.provenance\` must be one of ${SHADING_PROVENANCE.join(" | ")} — a ratio a verifier recomputed off the frames and one the author read off and typed are not the same evidence and must not read the same`,
    );
  if (s.provenance === "author-reported" && isHigh(m?.confidence))
    p.push(
      `${where}: confidence:"high" on a shading record whose levels are provenance:"author-reported" — nobody recomputed the numbers, so the claim cannot be established at high confidence. Recompute them from the cited frames, or drop to medium.`,
    );

  // THE NUMBERS WHOSE ARITHMETIC CAN CONTRADICT ITSELF. The protocol fixes the level names, so the
  // author cannot rename the parts to fit the quotient.
  const levels = s.levels;
  if (!Array.isArray(levels) || levels.length !== proto.levels.length) {
    p.push(
      `${where}: protocol "${s.protocol}" requires exactly ${proto.levels.length} \`shading.levels\`, in order: ${proto.levels.map((n) => `"${n}"`).join(", ")} — each {of, value}`,
    );
  } else {
    for (const [i, name] of proto.levels.entries()) {
      const lv = levels[i];
      if (!lv || typeof lv !== "object" || Array.isArray(lv)) {
        p.push(`${where}: shading.levels[${i}] must be an object {of:"${name}", value}`);
        continue;
      }
      if (String(lv.of ?? "").trim() !== name)
        p.push(
          `${where}: shading.levels[${i}].of is "${lv.of}" — protocol "${s.protocol}" names this level "${name}". The names are the protocol's, not the author's: renaming the parts is how a ratio gets made to fit.`,
        );
      if (!positive(lv.value))
        p.push(
          `${where}: shading.levels[${i}] ("${name}") must carry a positive finite \`value\` — a luminance of zero or below cannot participate in an exposure-independent ratio`,
        );
    }
    if (levels.every((lv) => positive(lv?.value))) {
      const implied = levels[0].value / levels[1].value;
      if (!positive(s.ratio))
        p.push(
          `${where}: \`shading.ratio\` must be a positive finite number — ${proto.levels[0]} / ${proto.levels[1]}`,
        );
      // THE SAME OVERFLOW THAT DISABLED THE BEHAVIOURAL ARITHMETIC, one function over. Two finite
      // positive levels (1.79e308 and 5e-324) divide to Infinity; `Math.abs(7 - Infinity) / Infinity`
      // is NaN; `NaN > 0.02` is false — so the levels stopped constraining the ratio at the exact
      // moment they became absurd. A quotient that is not a finite positive number is not a luminance
      // ratio, and it is certainly not agreement.
      else if (!positive(implied))
        p.push(
          `${where}: ${proto.levels[0]} ${levels[0].value} / ${proto.levels[1]} ${levels[1].value} is ${implied} — not a finite positive luminance ratio, so \`shading.ratio\` ${s.ratio} cannot be checked against the levels declared beside it. An exposure-independent ratio has to be a number.`,
        );
      else if (Math.abs(s.ratio - implied) / implied > SHADING_RATIO_TOLERANCE)
        p.push(
          `${where}: shading.ratio ${s.ratio} disagrees with its own levels — ${proto.levels[0]} ${levels[0].value} / ${proto.levels[1]} ${levels[1].value} = ${implied.toFixed(3)}. A ratio that does not divide out of the numbers beside it is a number that was typed.`,
        );
    }
  }

  // ── THE LOAD-BEARING RULE ──────────────────────────────────────────────────
  // A SHADING-DYNAMICS CLAIM IS A BEHAVIOUR CLAIM. Whether shading is computed or painted is only
  // answerable ACROSS FRAMES: in one still, a cast shadow and a painted one are the same pixels, and
  // a highlight that never moves is indistinguishable from a texture. So the record is forced through
  // the machinery that already refuses inadequate sampling — `behavioural` — rather than through a
  // second, weaker copy of it written here.
  if (s.dynamics !== undefined && !SHADING_DYNAMICS.includes(s.dynamics))
    p.push(`${where}: \`shading.dynamics\` must be one of ${SHADING_DYNAMICS.join(" | ")}`);
  if (proto.crossFrame && (s.dynamics === undefined || s.dynamics === "undetermined"))
    p.push(
      `${where}: protocol "${s.protocol}" measures ${proto.what} — it spans frames by construction, so it must state \`shading.dynamics\` as real-time or baked. Declaring it undetermined while using a cross-frame protocol claims the method without owning its conclusion.`,
    );
  const asserted = s.dynamics === "real-time" || s.dynamics === "baked";
  if ((asserted || proto.crossFrame) && m?.behavioural === undefined)
    p.push(
      `${where}: a shading-dynamics claim must also declare \`behavioural\` — whether shading is real-time or baked is ONLY answerable across frames, because a still cannot distinguish a moving occlusion from a painted one. The sampling adequacy rules (span >= 2 cycles, no gap wider than the state being distinguished, a frame rate that can resolve it) are the existing behavioural ones and apply unchanged.`,
    );

  // THE ARTIFACT A VERIFIER CAN RECOMPUTE, and the machine-checkable form of "does the dip track the
  // geometry?" — the evidence that the SUBJECT MOVED has to be the same frames of the same clip as
  // the shading samples. Cited here; existence and overlap are checked across the whole record in
  // measurementsVerdict, where the other records are in scope.
  if (proto.motionRequired || s.dynamics === "real-time") {
    if (!named(s.motionFrom))
      p.push(
        `${where}: \`shading.motionFrom\` must cite the measurement id(s) establishing that the subject ITSELF moved over these frames — asserting real-time shading with no evidence that anything moved is the claim with its own premise missing. Nothing here can see the pixels; what it can check is that the motion was measured, and measured in the same window.`,
      );
    // A SENTENCE IS NOT A CITATION. "subject movement was confirmed manually" satisfied `named()` and
    // then generated NO cross-record work at all — the existence check, the clip check and the window
    // check all iterate over extracted ids, and prose has none, so the strictest part of the contract
    // was skipped by writing free text instead of a pointer. The weakest legal answer must not be the
    // one that turns the rest of the rule off.
    else if (referencedIds(s.motionFrom).length === 0)
      p.push(
        `${where}: \`shading.motionFrom\` is prose ("${String(s.motionFrom).slice(0, 60)}") and names no measurement id — every check that this record's motion evidence EXISTS, is of the same clip and covers the same frames runs off the ids in this field, so a sentence here does not weaken those checks, it skips them. Cite the measurement (M-###) that shows the subject moved.`,
      );
  }
  return p;
}

// ── the visual-reference state ───────────────────────────────────────────────
// AN ORTHOGONAL FIELD, NOT A KIND — the third time this file reaches that conclusion, and for the
// same reason `behavioural` and `shading` did: a claim to have COPIED something can sit on any kind.
// A screen's composition is a `ui-element` claim, a projectile's arc is a `layout` claim, its
// duration is a `timing` claim. A `copied` KIND would strand every one of those kinds' own required
// fields and invite duplicate record pairs — one to carry the number, one to carry the provenance.
// What changes is not what was measured; it is whether the build is CLAIMING the reference as its
// source.
//
// PORTED FROM THE REFERENCE-LANE R&D RUN, 2026-08-16. A win screen was built from a feature
// checklist rather than from frames. It had confetti — falling DOWNWARD, where the reference's flies
// bottom-to-top. The particle size was wrong. And it showed a currency reward that in the reference
// does not appear on that screen at all. Every one of those passed. "Has confetti" is satisfiable
// without ever opening the footage, and that is exactly what happened.
//
// THE STRUCTURAL GAP IT CLOSES. `ui-element` records the BOX of an element. Nothing anywhere recorded
// whether an animation was built from footage, or whether a screen's COMPOSITION was — so an
// animation invented at a desk and one traced from frames were indistinguishable downstream. Not a
// wrong answer: an ABSENT question.
//
// WHY `from-visual-reference` CANNOT BE ASSERTED. A state that is satisfied by naming itself is a
// `visualReferenceNotes` box with an enum's spelling — the same failure `shadingNotes` was refused
// for, and the same one `shading.motionFrom` had to be hardened against when a sentence turned OFF
// every cross-record check that ran off ids. So `from-visual-reference` requires `citedFrames` that
// this file can RESOLVE (`frameIndex`), and prose there is a refusal rather than a weak pass.
//
// AND `no-reference-in-footage` IS DELIBERATELY CHEAP. It costs a `gapKind` — one of the four
// LIMIT_KINDS the absence list already speaks — and nothing else. It has to stay cheap and
// legitimate, because an honest answer that is expensive to give gets laundered into the flattering
// one, and "the footage does not show this" is the COMMON answer on a real route. What it costs
// instead is AUTHORITY: it cannot be carried at high confidence, on exactly the terms
// `timescaleBasis:"assumed"` and `provenance:"author-reported"` already established.
export function visualReferenceProblems(m, where) {
  const v = m?.visualReference;
  const p = [];
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return [`${where}: \`visualReference\` must be an object — see the state table in reference-measurements.mjs`];
  const named = (x) => typeof x === "string" && x.trim() !== "";
  if (!VISUAL_REFERENCE_STATES.includes(v.state))
    p.push(
      `${where}: \`visualReference.state\` must be one of ${VISUAL_REFERENCE_STATES.join(" | ")} — a screen or animation built from cited frames, one the footage does not show, and one that claims to reproduce nothing are three different artifacts, and nothing downstream can tell them apart unless the record says which it is`,
    );
  // THE JOIN KEY, not a description. This string is MATCHED against the design's own screen and
  // animation inventory by reference-provenance.mjs — it is how an unclaimed screen or animation
  // becomes visible — so it is checked for being present, never read for meaning.
  if (!named(v.subject))
    p.push(
      `${where}: \`visualReference.subject\` must name WHAT this state is about — the screen or the animation, spelled as the design document's own inventory spells it. It is a join key: the recall check matches it against the inventory, so a subject nothing names leaves that entry reading as unclaimed.`,
    );

  const frames = v.citedFrames;
  const declared = frames !== undefined;
  const list = Array.isArray(frames) ? frames : [];
  const idx = list.map(frameIndex);

  if (v.state === "from-visual-reference") {
    if (!Array.isArray(frames) || !list.length) {
      p.push(
        `${where}: state "from-visual-reference" with no \`citedFrames\` — this is the whole rule. A state that can be DECLARED is worth nothing: "built from the video" is exactly the sentence that produced downward-falling confetti against footage that flies bottom-to-top. Cite the extractor's frames (f_#### filenames) that were actually opened.`,
      );
    } else {
      const unreadable = list.filter((_, i) => idx[i] === null);
      if (unreadable.length)
        p.push(
          `${where}: \`visualReference.citedFrames\` carries ${unreadable.length} entr${unreadable.length === 1 ? "y" : "ies"} with no readable f_#### frame index (${unreadable
            .slice(0, 3)
            .map((f) => JSON.stringify(f))
            .join(", ")}${unreadable.length > 3 ? ", …" : ""}) — a citation nothing can resolve is prose wearing an array's brackets, and it is the weakest legal answer being allowed to switch the rule off. Cite the extractor's own filenames.`,
        );
      const readable = idx.filter((n) => n !== null);
      if (new Set(readable).size !== readable.length)
        p.push(
          `${where}: \`visualReference.citedFrames\` repeats a frame — two spellings of one image are one frame looked at once, however many entries are listed`,
        );
    }
    if (v.gapKind !== undefined)
      p.push(
        `${where}: state "from-visual-reference" carries a \`gapKind\` — a gap kind says the footage could not answer this, which contradicts having built it from the footage. Pick one.`,
      );
  }

  if (v.state === "no-reference-in-footage") {
    if (declared)
      p.push(
        `${where}: state "no-reference-in-footage" carries \`citedFrames\` — citing the frames that show a thing the footage does not show is a contradiction, and it is the shape a laundered state takes: the cheap honest answer with the expensive one's evidence stapled on. Drop the frames, or claim "from-visual-reference" and mean it.`,
      );
    if (!LIMIT_KINDS.includes(v.gapKind))
      p.push(
        `${where}: state "no-reference-in-footage" must declare \`gapKind\` as one of ${LIMIT_KINDS.join(" | ")} — this is the ONLY thing this state costs, and it is what connects it to the absence list: a coverage gap can be closed by filming, an observability limit cannot, and an artifact built over each is a different kind of assumption. Four names, no prose.`,
      );
    // WHAT "[assumed] AND SAYS SO" MEANS MECHANICALLY. The state is cheap; the AUTHORITY is not. A
    // record whose subject was never on camera cannot also be the high-confidence source a design
    // document quotes — that is the `timescaleBasis:"assumed"` cap and the
    // `provenance:"author-reported"` cap, applied to the same failure one layer up.
    if (isHigh(m?.confidence))
      p.push(
        `${where}: confidence:"high" on a record whose \`visualReference.state\` is "no-reference-in-footage" — nobody saw this in the footage, so whatever was built over it is an assumption and must not read as an observation. Drop to medium, or find the frames.`,
      );
  }

  if (v.state === "not-copied") {
    if (declared)
      p.push(
        `${where}: state "not-copied" carries \`citedFrames\` — a record that claims to reproduce nothing has no reference frames to cite. Either it was copied, or it was not.`,
      );
    if (v.gapKind !== undefined)
      p.push(
        `${where}: state "not-copied" carries a \`gapKind\` — there is no gap: nothing was being reproduced, so nothing is missing`,
      );
  }

  return p;
}

// ── the animation claim ──────────────────────────────────────────────────────
// AN ORTHOGONAL FIELD, NOT A KIND, on the same argument the two fields above already settled and
// with one addition specific to this one: an animation's parts belong to DIFFERENT kinds. Its
// duration is `timing`, its travel path and spawn region are `layout`, its particle count is
// `count`. An `animation` KIND would strand `timing`'s eventEdges/sourceRegion and `layout`'s
// aspect/resolution, and force one animation into a pair of records free to disagree.
//
// AN ANIMATION CLAIM IS A BEHAVIOUR CLAIM, AND THIS FIELD DOES NOT REINVENT ONE LINE OF THAT.
// Direction of travel, easing shape, stagger, sequencing: not one is answerable from a single frame —
// a particle at rest in frame 1 and the same particle at rest in frame 1 is a correct single-frame
// measurement read as a statement about what the game DOES. So a record that declares `animation`
// MUST declare `behavioural`, and every sampling rule there applies unchanged: two frames minimum, a
// span covering two cycles, no gap wider than the state being distinguished, a frame rate that can
// resolve it, and arithmetic that recomputes off the frames rather than off the author's typing.
//
// THE FACET PARTITION IS THE NEW PART, and it is the absent-question lesson one level down: a
// question that is not in the table cannot generate an `unknown`. Nothing about ten frames of
// confetti says whether anyone looked at its DIRECTION. So the facets are enumerated
// (`ANIMATION_FACETS`) and the record must place every one of them in `established` or
// `undetermined` — no defaults, no omissions, no invented names. `undetermined` is the honest and
// expected answer for most of them on a first pass; what the partition removes is the ability to say
// nothing.
//
// AND A FACET CANNOT BE `established` OVER FOOTAGE THAT DOES NOT SHOW THE ANIMATION. That is the one
// cross-field rule here, and it is the confetti defect stated as arithmetic: if
// `visualReference.state` is not "from-visual-reference", the reference cannot have told you which
// way the particles fly, so `established` must be empty.
//
// THE CEILING, stated where it is decided: nothing here detects an author who builds an animation and
// writes no record at all. That is not fixable inside a record validator — it is the recall problem,
// and it is answered by the animation inventory in reference-provenance.mjs, on exactly the terms
// ui-fidelity's element tables answer it for screens, with the same honest ceiling.
export function animationProblems(m, where) {
  const a = m?.animation;
  const p = [];
  if (typeof a !== "object" || a === null || Array.isArray(a))
    return [`${where}: \`animation\` must be an object — see the facet contract in reference-measurements.mjs`];
  const named = (x) => typeof x === "string" && x.trim() !== "";
  if (!named(a.name))
    p.push(
      `${where}: \`animation.name\` must name the animation as the design document's animation inventory spells it — it is the join key the recall check matches on, and an animation nothing names cannot be shown to be measured`,
    );

  if (m?.behavioural === undefined)
    p.push(
      `${where}: an \`animation\` record must also declare \`behavioural\` — direction of travel, easing, stagger and sequencing are none of them answerable from one frame, so an animation claim IS a behaviour claim and goes through the machinery that already refuses inadequate sampling rather than through a second, weaker copy of it. Sampling adequacy (>= 2 cycles of span, no gap wider than the state being distinguished, a frame rate that can resolve it) is the existing behavioural contract, unchanged.`,
    );
  if (m?.visualReference === undefined)
    p.push(
      `${where}: an \`animation\` record must also declare \`visualReference\` — an animation traced from frames and one invented at a desk are indistinguishable downstream unless the record says which it is, and that indistinguishability is the defect this field exists for`,
    );

  // THE PARTITION. Every facet in exactly one list — no omissions (an omitted facet is a question
  // nobody asked, reading as absent rather than as unanswered), no duplicates, no invented names.
  const est = Array.isArray(a.facets?.established) ? a.facets.established : null;
  const und = Array.isArray(a.facets?.undetermined) ? a.facets.undetermined : null;
  if (!est || !und) {
    p.push(
      `${where}: \`animation.facets\` must be {established:[…], undetermined:[…]} — every one of ${ANIMATION_FACETS.length} facets (${ANIMATION_FACETS.join(", ")}) placed in exactly one list. There is no default and nothing may be left out: a facet that is not in the table cannot generate an "undetermined", and then "nobody looked at which way it flies" is indistinguishable from "it has no direction".`,
    );
  } else {
    const all = [...est, ...und];
    const invented = all.filter((f) => !ANIMATION_FACETS.includes(f));
    if (invented.length)
      p.push(
        `${where}: \`animation.facets\` names ${invented.map((f) => JSON.stringify(f)).join(", ")}, which ${invented.length === 1 ? "is not a facet" : "are not facets"} — the vocabulary is fixed (${ANIMATION_FACETS.join(", ")}) so that a facet cannot be renamed out of the partition`,
      );
    const dupes = all.filter((f, i) => all.indexOf(f) !== i);
    if (dupes.length)
      p.push(
        `${where}: \`animation.facets\` lists ${[...new Set(dupes)].map((f) => JSON.stringify(f)).join(", ")} more than once — a facet in both lists is established and undetermined at the same time, and a facet listed twice in one list inflates the coverage`,
      );
    const missing = ANIMATION_FACETS.filter((f) => !all.includes(f));
    if (missing.length)
      p.push(
        `${where}: \`animation.facets\` leaves ${missing.map((f) => JSON.stringify(f)).join(", ")} unplaced — every facet is either established from the cited frames or explicitly undetermined. Leaving one out is how "has confetti" passed: the checklist had no row for which way it falls, so nothing could report that nobody had looked.`,
      );
    if (est.length && m?.visualReference?.state !== "from-visual-reference")
      p.push(
        `${where}: ${est.length} facet(s) marked \`established\` while \`visualReference.state\` is ${JSON.stringify(m?.visualReference?.state ?? null)} — the reference cannot have established how this animates if the record does not claim it was built from the reference's own frames. Either cite the frames, or mark every facet undetermined and let what was built read as the assumption it is.`,
      );
  }
  return p;
}

// ── the temporal enumeration ─────────────────────────────────────────────────
// A LEVEL IS A TEMPORAL OBJECT, NOT A SPATIAL SNAPSHOT.
//
// PORTED FROM THE REFERENCE-LANE R&D RUN, 2026-08-16/17, and the finding is kept here with its
// numbers because they are why the rule is trusted. Measured over a 321-record ledger:
//   - four filmed levels were recorded as exactly ONE rank deep. All four are at least three.
//   - nothing in those records was malformed: each cited a frame, each carried a `selectorValidity`
//     gate proving the screen was in a normal render state, and the count was CORRECT for what the
//     frame showed. The completeness evidence — "64 of 64 cells accounted for" — is a ratio measured
//     against the method's own VISIBLE FRONT FACE, and that ratio reads 100% whether the stack is
//     one rank deep or six.
//   - switching the rule on over those 321 records returned 34 problems across 33 records: 20 of the
//     28 `structure` records were genuinely early-anchored and needed only the declaration; 1 was
//     migrated to a real late-anchored enumeration; 7 were RETRACTED rather than made to pass; and
//     2 of the 6 completeness-ratio hits were FALSE POSITIVES, which narrowed the regex rather than
//     the records.
//
// A SINGLE-FRAME EXTRACTION DOES NOT YIELD A PARTIAL LEVEL. It yields a CONFIDENT WRONG ONE,
// because the frame looks complete and nothing in it signals what it is hiding. That is what
// separates this from ordinary imprecision and why the refusal is total rather than a confidence
// cap: a one-frame depth claim is not weak evidence, it is not evidence.
//
// AND THE OLD RULE DID NOT MERELY FAIL TO CATCH IT — IT DIRECTED IT. `recordProblems` requires a
// `kind:"structure"` claim to cite a START-ANCHORED frame with the progress readout reading zero.
// That is right for an initial count and a resource budget. For DEPTH it is exactly backwards,
// because the start frame is the one frame the game GUARANTEES hides what the property measures.
//
// THE CEILING, STATED WHERE IT IS DECIDED AND MEASURED WHERE IT IS RUN. `temporalProperty` is
// AUTHOR-DECLARED on every kind but `structure`, so this refuses an inadequately evidenced DECLARED
// temporal claim and cannot refuse an undeclared one: a termination rule written as `timing`, or a
// spawn budget written as `count`, is invisible to every check below. In the source corpus the
// declaration appeared on 32 of 321 records and all 32 were `structure`.
//
// That limitation is NOT left as a comment. `RULE_REACH.temporal` puts it on the verdict line as a
// number in every run — `temporal 32 of 321` — so a reader can ask why 289 records were out of
// scope. A reader of a comment cannot. And `TEMPORAL_KINDS` is deliberately NOT widened to close it:
// widening it to count/timing would make the declaration mandatory on records that mostly have no
// temporal property, producing a wall of false obligations, which is the shape of a rule that gets
// switched off. Measure the gap; do not paper over it. The second non-vacuous edge is
// `completenessRatioProblems` below, which fires on the RATIO TEXT of any record regardless of
// declaration.

// TEMPORAL BY KIND, NOT BY DECLARATION. A `structure` claim is a claim about what a LEVEL holds,
// and no such claim is settled by a photograph. Everything else stays opt-in: a layout constant, a
// colour, a glyph box and a UI rectangle are genuinely static and are not touched by any rule here.
export const TEMPORAL_KINDS = ["structure"];

/** Every frame this record stands on, from wherever it cites one. The union is the point: a
 *  reveal event IS a second observation, and a rule that only counted one field would refuse an
 *  honest record that did its looking in the right place. `behavioural.sampleFrames` was read here
 *  one wave before the behavioural rule itself landed — an optional-chain read, inert when the field
 *  is absent — so the union did not have to be revisited when it arrived. It has not been. */
export function evidenceFrames(m) {
  const out = new Set();
  const add = (f) => {
    const n = frameIndex(f);
    if (n !== null) out.add(n);
  };
  add(m?.citation?.frame);
  for (const f of Array.isArray(m?.behavioural?.sampleFrames) ? m.behavioural.sampleFrames : []) add(f);
  for (const f of Array.isArray(m?.enumeration?.frames) ? m.enumeration.frames : []) add(f);
  for (const e of Array.isArray(m?.enumeration?.revealEvents) ? m.enumeration.revealEvents : [])
    add(e?.atFrame);
  return out;
}

/**
 * A COMPLETENESS RATIO MUST NAME THE POPULATION IT IS COMPLETE WITH RESPECT TO.
 *
 * "64 of 64 cells accounted for" is not honest; "64 of 64 VISIBLE FRONT-FACE cells" is. The
 * difference is the entire defect: the first reads as an exhaustive census and the second reads as
 * the lower bound it always was. This is the one rule here that runs off the record's own TEXT, and
 * that is deliberate — it is the only edge that reaches a record whose author never declared
 * anything, and the trigger is arithmetic (the same integer on both sides of the ratio), never
 * semantics. Prose detection of MEANING was tried on the source ledger and returned two hits, both
 * false positives; prose detection of `N of N` is a numeral match and cannot make that mistake.
 */
export const COMPLETENESS_RATIO_RE = /\b(\d+)\s*(?:of|out of|\/)\s*(\d+)\b/g;

/** The record fields whose prose the ratio rule reads. Also the rule's REACH predicate. */
export const RATIO_TEXT_FIELDS = ["what", "notes", "regionSubjectNote", "progressReadout"];

/**
 * A SLASH RATIO INSIDE A RUN OF SLASH-SEPARATED NUMBERS IS A VALUE LIST, NOT A RATIO.
 *
 * MEASURED, NOT SUPPOSED (2026-08-17, the R&D migration pass): switching the rule on over the live
 * ledger returned six hits, and TWO of them were value lists — four measured widths written as
 * `67/70/65/65`, and three per-frame readings written as `34/34/32`. Each contains an `N/N` with the
 * same integer on both sides and neither claims anything is complete. The header above defends the
 * numeral match on the grounds that "prose detection of `N of N` is a numeral match and cannot make
 * that mistake" — it cannot make the SEMANTIC mistake prose detection made, and it made this one
 * instead, at a 33% false-positive rate on the only corpus it had ever been run against.
 *
 * The discriminator is arithmetic, like the rest of the rule, and it is not a softening: a
 * completeness ratio has exactly TWO terms. A slash match with another `/number` immediately on
 * either side is therefore a third term of a list, and is not read as a ratio. A real two-term
 * `27/27 = 100%` has no such neighbour and is still caught. The `of` and `out of` spellings are
 * untouched — nobody writes a measurement list with them.
 *
 * THESE TWO GUARDS SHIP WITH THE RULE OR THE RULE DOES NOT SHIP. Taking the rule and dropping the
 * narrowing lands a validator already measured 33% wrong. That is asserted as a test, not left to
 * review. And the standing rule for any future false positive: freeze the offending string VERBATIM
 * into the test with its source cited, and narrow the rule — never edit the record. A record edited
 * to satisfy a check is the tell for a bad fix.
 */
const SLASH_RUN_BEFORE = /\d\s*\/\s*$/;
const SLASH_RUN_AFTER = /^\s*\/\s*\d/;

export function completenessRatioProblems(m, where) {
  const text = RATIO_TEXT_FIELDS.map((k) => m?.[k])
    .filter((v) => typeof v === "string")
    .join(" | ");
  let hit = null;
  for (const g of text.matchAll(COMPLETENESS_RATIO_RE)) {
    if (g[1] !== g[2] || Number(g[1]) <= 1) continue;
    if (
      g[0].includes("/") &&
      (SLASH_RUN_BEFORE.test(text.slice(0, g.index)) || SLASH_RUN_AFTER.test(text.slice(g.index + g[0].length)))
    )
      continue;
    hit = g[0];
    break;
  }
  if (!hit) return [];
  const population = m?.enumeration?.population;
  if (typeof population === "string" && subjectWords(population).size) return [];
  return [
    `${where}: states a completeness ratio ("${hit}") without declaring \`enumeration.population\` — a ratio must name what it is complete WITH RESPECT TO. A census measured against the method's own VISIBLE FRONT FACE accounts for 100% of what it can see whether the stack is one rank deep or six, and that is how a front-face ratio comes to read as an exhaustive one. Name the population ("visible front-face cells of the 8x8 lattice") and the same number stops reading as an exhaustive census.`,
  ];
}

// ── the instrument ceiling ───────────────────────────────────────────────────
// A MEASUREMENT EQUAL TO ITS INSTRUMENT'S MAXIMUM IS A LOWER BOUND, NOT A VALUE.
//
// THE CASE IT COMES FROM (the reference-lane R&D run, 2026-08-16/17). A census classified every cell
// of an 8x8 front-face lattice and reported "64 of 64 cells accounted for". The instrument cannot
// return more than 64: no possible state of the world makes that ratio anything but 1, so the reading
// carries no information about whether there were exactly 64 or more than 64. Every field on the
// record was correct and the completeness evidence read as an exhaustive census. The record it
// produced was later RETRACTED, and the values that replaced it were several times larger.
//
// WHY THIS RULE IS DIFFERENT FROM THE TWO NEXT TO IT, which is the whole reason it is worth having.
// `completenessRatioProblems` fires on the record's own PROSE, and `enumeration.closure.basis:
// "lattice-complete"` fires on an author-declared closure — both require the author to have already
// understood the problem, and the second is reachable only from a `structure` record. This one runs
// off ARITHMETIC over a number the author has NO MOTIVE TO FALSIFY: `maximum` is a fact about the
// TOOL, not about the answer. An author who sincerely believes 64 is exact still writes
// `maximum: 64` truthfully, and the comparison then contradicts them without needing their agreement.
//
// WHAT A LIVE RUN WOULD SURFACE. This harness ships the instrument and holds no ledger of its own, so
// no live migration has been run here and no live count is claimed. What such a run would produce is
// stated as a SHAPE, not a number: every `count` record predating this rule owes a declaration and
// will report one Rule-B finding each until migrated; the Rule-A hits are the subset that then
// declare a ceiling their own value reaches, and those are the ones to expect RETRACTIONS from rather
// than annotations — a value at its ceiling that cannot be re-derived is not fixable by adding a
// field. A project running the rule for the first time should read the Rule-B count as the size of
// the migration and the Rule-A count as the size of the damage.

// WHOSE NUMBER OWES A DECLARED INSTRUMENT — AND WHY THIS IS A DECLARATION AND NOT A DETECTION.
//
// "Did this value come out of an enumerating instrument?" is NOT decidable from a record. A number
// carries no trace of what could not have exceeded it, and the only fields that could hint at one are
// prose. Prose detection is exactly what has already been measured wrong here: the completeness-ratio
// rule shipped green on frozen fixtures and was 33% wrong on its first contact with a live corpus,
// matching value lists (`34/34/32`, `67/70/65/65`) that are measurements rather than ratios. A
// detector for "this sounds like a census" would be that mistake with a wider surface.
//
// So it is DECLARED, and the obligation is placed only where the author has already declared it. A
// `count` is by definition the output of an enumeration — the kind IS the statement "this value is a
// tally of discrete things" — so a count record owes an instrument the way a `structure` record owes
// a `temporalProperty`, and the honest answer is always available: either the tool had a ceiling, or
// it did not and the record says so in one line.
//
// `structure` is deliberately NOT here, and its absence is not an oversight. A structure claim is
// already under a stronger, purpose-built obligation — `temporalProperty`, `enumeration.population`
// and a `closure.basis`, where `lattice-complete` ALREADY forces `bound: "lower"` — so adding this
// one would duplicate a rule it cannot improve on. Everything else (a layout constant, a colour, a
// duration, a UI box) is not a tally at all, and demanding a ceiling there is the wall of false
// obligations that gets a rule switched off. Fail closed on the one kind where the question is
// unambiguous; measure the rest through `RULE_REACH` rather than guessing at it.
export const ENUMERATING_KINDS = ["count"];

// A `why` this short is a field filled to satisfy a check rather than an answer: "64" and "the max"
// derive nothing. The floor is low on purpose — it refuses the empty gesture, not brevity.
const WHY_MIN_CHARS = 12;

/**
 * Rules A (the ceiling), B (the declaration) and C (the shape), in that order of importance.
 *
 * Rule A is pure arithmetic between two declared numbers and cannot produce a false positive: either
 * the value reaches the stated maximum or it does not. Rule B is the one that can be noisy, which is
 * why its reach is a single kind. Rule C exists so a declaration cannot be satisfied by an object
 * with the right key names and nothing in them.
 */
export function instrumentProblems(m, where) {
  const p = [];
  const named = (v) => typeof v === "string" && v.trim() !== "";
  const inst = m?.instrument;
  const declared = inst !== undefined && inst !== null;

  // (B) THE DECLARATION. Only where the kind already says the value is a tally — see above.
  if (!declared) {
    if (ENUMERATING_KINDS.includes(m?.kind) && typeof m?.value === "number")
      p.push(
        `${where}: a \`${m.kind}\` is the output of an enumeration, and every enumeration runs on an instrument with a reach — declare \`instrument\` {${INSTRUMENT_FIELDS.join(", ")}}: what the instrument is, the largest value it could have returned, and why that is the largest. Use \`maximum: "${INSTRUMENT_UNBOUNDED}"\` when it genuinely has no ceiling and say in \`why\` what could have raised the count. This cannot be inferred from the number: a reading carries no trace of what it could not have exceeded, and a value AT its instrument's ceiling is indistinguishable from an exact one.`,
      );
    return p;
  }

  // (C) THE SHAPE. A malformed instrument is reported and then not read — a `maximum` that is not a
  // number cannot be compared with anything, and pretending otherwise is how a check reports the
  // colour of one that passed.
  if (typeof inst !== "object" || Array.isArray(inst))
    return [`${where}: \`instrument\` must be an object {${INSTRUMENT_FIELDS.join(", ")}}`];
  if (!named(inst.of))
    p.push(
      `${where}: \`instrument.of\` must name the instrument — "the 8x8 front-face lattice census", "the visible tray region". A maximum belongs to a tool, and an unnamed tool cannot be argued with.`,
    );
  const max = inst.maximum;
  const bounded = finite(max);
  if (!bounded && max !== INSTRUMENT_UNBOUNDED)
    p.push(
      `${where}: \`instrument.maximum\` must be a finite number — the largest value this instrument could have returned — or the word "${INSTRUMENT_UNBOUNDED}" when it has no ceiling. ${max === null || max === undefined ? "An empty field is a placeholder, not a declaration, and a placeholder must never read as \"there is nothing here to check\"." : `${JSON.stringify(max)} is neither.`}`,
    );
  if (!named(inst.why) || inst.why.trim().length < WHY_MIN_CHARS)
    p.push(
      `${where}: \`instrument.why\` must say where that maximum comes from ("the lattice has 64 cells"; or, for an unbounded instrument, what could have raised the reading) — the maximum is the one number here nobody can check from outside, and a ceiling with no derivation is a number that can be raised until this rule stops firing`,
    );

  if (!bounded || typeof m?.value !== "number") return p;

  // A READING ABOVE THE CEILING IS INCOHERENT, NOT SATURATED, and `bound: "lower"` does not fix it:
  // one of the two numbers is wrong, or the value did not come out of the instrument the record
  // names. Reported separately from (A) because the remedy is different.
  if (m.value > max)
    p.push(
      `${where}: value ${m.value} EXCEEDS the maximum ${max} its own instrument can return — either one of the two numbers is wrong or the value did not come from the instrument this record names. This is not a bound that can be declared away: a reading above its ceiling is not a floor, it is a record contradicting itself.`,
    );

  // (A) THE CEILING. The whole rule in one comparison.
  if (m.value >= max && m?.bound !== "lower")
    p.push(
      `${where}: value ${m.value} is at or above the maximum ${max} its own instrument can return (${String(inst.why ?? "no reason given").trim()}) — an instrument at saturation reports a LOWER BOUND, not a value. No state of the world makes that reading anything but its own ceiling, so it cannot distinguish "exactly ${max}" from "more than ${max}", and the record must not read as though it could. Declare \`bound: "lower"\`, or re-derive the value with an instrument whose reach exceeds the answer.`,
    );
  return p;
}

// ── retraction: the record that no longer makes a claim ──────────────────────
// WHY THIS EXISTS AND WHY IT IS NOT AN EXEMPTION (the R&D migration pass, 2026-08-17).
//
// Switching the temporal rule on over 321 live records surfaced two populations the schema had no
// way to write down, and both of them are the rule WORKING rather than the rule being inconvenient:
//
//   1. THE CLAIMS THE RULE WAS BUILT TO CATCH. Three records each recorded a filmed level as exactly
//      ONE layer deep, start-anchored, off the frame the game guarantees hides the rear ranks. They
//      cannot be migrated, because migrating them would mean writing an enumeration for a value that
//      is wrong. They also must not be deleted: the records that corrected them argue against them
//      by name, and a correction whose target has vanished is a correction nobody can check.
//   2. THE CLAIMS THAT CANNOT REACH THE STANDARD FROM WHERE THEY STAND. Four late-anchored claims
//      were filmed in clips for which the span registry holds no window. Their evidence is real;
//      their WINDOW cannot be cited, because a span id is the only legal citation for one.
//
// So the field says the one thing that is true of both: THIS RECORD IS NOT EVIDENCE FOR ANYTHING.
// The temporal and completeness rules are skipped on a retracted record for exactly that reason — a
// claim nobody is making does not owe a reveal argument — and NOTHING ELSE is skipped: the citation
// contract, the region binding, the evidence image, the anchoring rule for its kind, and every other
// declared block are all still enforced.
//
// THE CEILING, STATED WHERE IT IS DECIDED. This is a hatch by construction: any author can silence
// the temporal rule on a record by retracting it. What stops that being an escape is that it costs
// the claim — a retracted record backs nothing, so retracting to dodge a check buys the author
// nothing they wanted — and that it is COUNTED AND NAMED on every run, pass or fail, so "which
// records were withdrawn?" is a command rather than an audit. What is NOT closed: `validIds()`
// still returns a retracted record's id, so a `[observed]` GDD claim citing a retracted record is
// not yet refused by `gdd-provenance.mjs`. That is a real hole, it is one file over, and it is
// written down here rather than left for someone to find.
export const RETRACTION_STATUSES = ["superseded", "unbacked"];

export function retractionProblems(m, where) {
  const r = m?.retraction;
  const p = [];
  const named = (v) => typeof v === "string" && v.trim() !== "";
  if (typeof r !== "object" || r === null || Array.isArray(r))
    return [`${where}: \`retraction\` must be an object {status, by?, reason, remedy?, date}`];
  if (!RETRACTION_STATUSES.includes(r.status))
    p.push(
      `${where}: \`retraction.status\` must be one of ${RETRACTION_STATUSES.join(" | ")} — "superseded" means another record now answers this question and must NAME it; "unbacked" means the claim stands as an observation but is not established to this ledger's standard, and must say what would establish it`,
    );
  if (!named(r.reason))
    p.push(
      `${where}: \`retraction.reason\` must say what is wrong with this record — a withdrawal with no reason is a deletion doing bookkeeping, and the next reader relearns the finding the expensive way`,
    );
  if (!named(r.date)) p.push(`${where}: \`retraction.date\` must record WHEN the claim was withdrawn`);
  if (r.status === "superseded") {
    if (!ID_RE.test(String(r.by ?? "")))
      p.push(
        `${where}: retraction.status "superseded" must name the record that replaces it in \`by\` (M-000) — "this is out of date" with no successor leaves the question unanswered while reading as though it were settled. Resolution against the ledger is checked in measurementsVerdict.`,
      );
    else if (r.by === m?.id)
      p.push(`${where}: \`retraction.by\` names ${m.id} — its OWN id. A record cannot be the thing that supersedes it.`);
  }
  if (r.status === "unbacked" && !named(r.remedy))
    p.push(
      `${where}: retraction.status "unbacked" must carry a \`remedy\` — the shot to film, the window to register, the pass to re-run. The same contract \`unresolved\` carries on a ui-element record: an honest gap names what would close it, and one that does not is an excuse.`,
    );
  return p;
}

export function temporalProblems(m, where) {
  const p = [];
  const named = (v) => typeof v === "string" && v.trim() !== "";
  const prop = m?.temporalProperty;

  // (1) THE QUESTION MUST EXIST BEFORE IT CAN BE ANSWERED WRONG. A structure record that names no
  // temporal property is not thereby static; it is a level claim whose author was never asked which
  // end of the level it anchors to, which is exactly how a depth got measured on the frame that
  // hides it. A checklist SILENT on a question cannot even produce an `unknown` for it.
  if (prop === undefined || prop === null) {
    if (TEMPORAL_KINDS.includes(m?.kind))
      p.push(
        `${where}: a \`${m.kind}\` claim must declare \`temporalProperty\` — one of ${TEMPORAL_PROPERTIES.join(" | ")}. A level is a temporal object, not a spatial snapshot, and the property decides which end of the level the record anchors to: ${EARLY_ANCHORED_PROPERTIES.join("/")} anchor to the START, ${LATE_ANCHORED_PROPERTIES.join("/")} anchor LATE, during and after play. A level claim whose author was never asked that question is how a level gets recorded at a fraction of its true depth with every other field correct.`,
      );
    return p;
  }
  if (!TEMPORAL_PROPERTIES.includes(prop)) {
    p.push(
      `${where}: \`temporalProperty\` ${JSON.stringify(prop)} is not one of ${TEMPORAL_PROPERTIES.join(" | ")} — the vocabulary is fixed so a property cannot be renamed out of its anchor`,
    );
    return p;
  }

  const anchor = TEMPORAL_PROPERTY_ANCHOR[prop].anchor;

  // (2) EARLY-ANCHORED PROPERTIES KEEP THE OLD RULE, NOW SCOPED TO THEM. What the level GRANTS at
  // t=0 really is settled at t=0, and a count from mid-run measures what REMAINED. Nothing about
  // the temporal finding weakens this half; the finding is that it was being applied to the other
  // half as well.
  if (anchor === "early") {
    if (m?.startAnchored !== true && m?.remainderOnly !== true)
      p.push(
        `${where}: temporalProperty "${prop}" anchors to the level START (${TEMPORAL_PROPERTY_ANCHOR[prop].what}) and needs startAnchored:true with the progress readout cited as reading zero, or remainderOnly:true`,
      );
    if (m?.startAnchored === true && !named(m?.progressReadout))
      p.push(`${where}: startAnchored:true must cite the progress readout it read (e.g. "Balls 22")`);
    return p;
  }

  // (3) THE INVERSION, NAMED SO THE NEXT READER LEARNS THE RULE RATHER THAN JUST BEING BLOCKED.
  if (m?.startAnchored === true)
    p.push(
      `${where}: temporalProperty "${prop}" is anchored to a START frame, and for this property the anchoring rule is INVERTED. "${TEMPORAL_PROPERTY_ANCHOR[prop].what}" is established during and after play, never from the opening frame. The start frame is the one frame the game guarantees hides what this property measures, so a start-anchored "${prop}" claim is not a well-sourced claim — it is a claim sourced to the single worst available frame, and it arrives carrying the progress readout dutifully cited as zero. Drop \`startAnchored\` and anchor the enumeration LATE.`,
    );

  // (4) THE ENUMERATION, AND ITS ARGUMENT FOR BEING CLOSED. "I looked at a good frame" is not an
  // enumeration. What makes one is a statement of which frames exposed which content, and what
  // would have shown more.
  //
  // AND A MISSING `enumeration` MUST NOT SUPPRESS THE REST. An early return here would mean a record
  // with one frame AND no span AND no reveal argument reported exactly one problem and hid the
  // others: the worst record getting the thinnest error report. So the missing object is reported
  // and then stood in for, and every check below still runs.
  const raw = m?.enumeration;
  const hasEnumeration = typeof raw === "object" && raw !== null && !Array.isArray(raw);
  if (!hasEnumeration)
    p.push(
      `${where}: temporalProperty "${prop}" requires an \`enumeration\` — {spanRef, revealEvents[], closure{basis,note}, population}. The record must carry an argument for why its enumeration is now CLOSED: which frames exposed which content, and what would have shown more. A frame reference is where you looked; an enumeration is why you stopped.`,
    );
  const e = hasEnumeration ? raw : {};

  // (5) THE SINGLE-FRAME REFUSAL. Total, not a confidence cap — see the header.
  const frames = evidenceFrames(m);
  if (frames.size < 2)
    p.push(
      `${where}: temporalProperty "${prop}" stands on ${frames.size === 0 ? "no resolvable frame" : `ONE frame (f_${[...frames][0]})`} — a temporally-derived claim whose only evidence is a single frame is not weak evidence, it is not evidence. The frame looks complete whatever it is hiding, so a single-frame extraction does not yield a partial level, it yields a confident wrong one. Cite the frames across which the content was actually enumerated.`,
    );

  // (6) THE SPAN CITATION. A window is the natural unit of evidence for a property established
  // across play, and until spans had ids the cheap citation and the honest one were different
  // citations — every record in the source ledger took the cheap one, and four separate passes
  // re-derived the same window because none of them could refer to it.
  if (!named(e.spanRef))
    p.push(
      `${where}: temporalProperty "${prop}" must cite a named \`enumeration.spanRef\` rather than a bare frame — the evidence for a property established across play is a WINDOW, and a window with no id gets re-derived by every agent that needs it. Register it with reference-spans.mjs (\`--template\`) and cite the id.`,
    );
  else if (!SPAN_ID_RE.test(e.spanRef))
    p.push(
      `${where}: \`enumeration.spanRef\` ${JSON.stringify(e.spanRef)} is not a well-formed span id — kebab-case, at least two parts, not starting with a digit ("level-860-clear"). Resolution against the registry is checked across the whole record in measurementsVerdict.`,
    );

  // (7) THE REVEAL ARGUMENT. Which frames exposed which content, through which channel — an enum
  // rather than a prose box, for the reason every other free-text field on this route was refused: a
  // required free-text field is satisfied by typing a sentence, and then an agent writes ABOUT
  // looking instead of looking.
  const declaredIdx = (Array.isArray(e.frames) ? e.frames : []).map(frameIndex).filter((n) => n !== null);
  const declaredWindow = declaredIdx.length
    ? { min: Math.min(...declaredIdx), max: Math.max(...declaredIdx) }
    : null;
  const events = Array.isArray(e.revealEvents) ? e.revealEvents : null;
  if (!events || !events.length)
    p.push(
      `${where}: temporalProperty "${prop}" must carry \`enumeration.revealEvents\` — at least one {atFrame, exposed, channel}, saying which frame exposed what, through which of ${REVEAL_CHANNELS.join(" | ")}. This is the reveal argument, and without it the record asserts a closed enumeration with no account of how anything hidden became visible.`,
    );
  else
    for (const [j, ev] of events.entries()) {
      const at = `${where}: enumeration.revealEvents[${j}]`;
      if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
        p.push(`${at} must be an object {atFrame, exposed, channel}`);
        continue;
      }
      const n = frameIndex(ev.atFrame);
      if (n === null)
        p.push(
          `${at}: \`atFrame\` ${JSON.stringify(ev.atFrame ?? null)} carries no readable f_#### index — a reveal nothing can resolve is prose wearing a schema, and it is the weakest legal answer to a rule that has one`,
        );
      // THE CONTAINMENT CHECK RUNS OFF THE DECLARED WINDOW, NOT OFF THE EVIDENCE SET, and the
      // distinction is what stops it being circular: reveal frames are themselves evidence and are
      // counted toward (5), so testing them against a set they belong to would test nothing. When
      // the record declares `enumeration.frames` it has stated the window it looked at, and a
      // reveal outside that window cites footage the record does not claim to have opened.
      else if (declaredWindow && (n < declaredWindow.min || n > declaredWindow.max))
        p.push(
          `${at}: cites f_${n}, which falls outside the window this record declares in \`enumeration.frames\` (f_${declaredWindow.min}..f_${declaredWindow.max}) — a reveal event outside the record's own stated window is a citation at footage the record never claims to have looked at`,
        );
      if (!named(ev.exposed))
        p.push(
          `${at}: must say what was \`exposed\` — "the rear rank in columns 2-5". A reveal that does not name what it revealed cannot be compared with the census it is supposed to close.`,
        );
      if (!REVEAL_CHANNELS.includes(ev.channel))
        p.push(
          `${at}: \`channel\` must be one of ${REVEAL_CHANNELS.join(" | ")} — the channel is what decides the reveal's weight, and it is not the author's to name: destruction-reveal and rotation-reveal are geometric and decisive, while occlusion-order-change, apparent-size and shadow-separation are corroborating only, since a compositing order or an authored scale curve reproduces each of them with no depth axis at all`,
        );
    }

  // (8) WHY THE ENUMERATION IS CLOSED — and the bound that follows from it. `open` and
  // `lattice-complete` are both legal and both mean LOWER BOUND, which is the hedge the source
  // corpus lost three times in one document. A hedge that lives only in `notes` survives exactly as
  // long as whoever writes the next sentence remembers it, so here it is a field.
  const c = e.closure;
  if (typeof c !== "object" || c === null || Array.isArray(c) || !CLOSURE_BASES.includes(c.basis)) {
    p.push(
      `${where}: \`enumeration.closure\` must be {basis, note} with \`basis\` one of ${CLOSURE_BASES.join(" | ")} — the argument for why the enumeration is CLOSED. "open" is legal, expected on a first pass, and costs only honesty about the bound.`,
    );
  } else {
    if (!named(c.note))
      p.push(
        `${where}: \`enumeration.closure.note\` must say what would have shown MORE — the channel that was not available, the shot that was not filmed, the reveal that never fired. An enumeration closes on an argument about what it could still be missing, not on the absence of one.`,
      );
    const lowerBound = c.basis === "open" || c.basis === "lattice-complete";
    if (lowerBound && m?.bound !== "lower")
      p.push(
        `${where}: closure basis "${c.basis}" makes this value a LOWER BOUND and the record must declare \`bound: "lower"\`. ${c.basis === "lattice-complete" ? "A lattice census cannot report more than the lattice has cells, so 64-of-64 is what a full front face and a full six-rank stack look like alike — that is how a lower bound becomes an exact value without anyone deciding to promote it." : "An open enumeration is a floor by definition."} A hedge that lives only in the notes is lost by the next document.`,
      );
    if (c.basis === "open" && isHigh(m?.confidence))
      p.push(
        `${where}: confidence:"high" on an enumeration whose closure basis is "open" — the record states that it does not know what it is still missing, so whatever it counted cannot be established at high confidence. Close the enumeration, or drop to medium.`,
      );
  }

  // (9) THE POPULATION, required on every temporal record rather than only on the ones whose text
  // happens to contain a ratio. A census is a completeness claim whether or not it is spelled as one.
  if (!named(e.population) || !subjectWords(e.population).size)
    p.push(
      `${where}: \`enumeration.population\` must name what this enumeration is complete WITH RESPECT TO — "every destructible in the level" is a different claim from "every destructible on the visible front face", and 64 of 64 is true of both`,
    );

  return p;
}

// ── WHAT EACH RULE REACHES, AND THEREFORE WHAT IT ACTUALLY EXAMINED ──────────
// "0 records, all valid" is the exact vacuous pass this whole family of checks exists to kill, and
// there are FOUR empty states, not one: the ledger is absent, the ledger is malformed, the ledger
// holds `measurements: []`, and — the one nothing used to report — the ledger holds N records of
// which ZERO reach a given rule. In that fourth state the banner used to print PASS, which is a
// check reporting the same colour as one that passed.
//
// So every rule declares the predicate deciding whether a record is IN ITS SCOPE, the verdict
// carries `reach: {rule: {reached, of}}`, and the CLI prints it on every run. A rule with zero reach
// prints NOT EXERCISED and DOES NOT BLOCK. Both halves are deliberate: a 2D project with no
// `structure` records legitimately never exercises the temporal rule, and refusing there would be a
// rule firing on the absence of its own subject — while printing it is what makes the state legible
// without reading the tool's internals.
//
// The one thing that must never happen: a rule reporting `0 problems` when its reach was `0`,
// without the reach appearing on the line.
export const RULE_REACH = {
  temporal: (m) => TEMPORAL_KINDS.includes(m?.kind) || m?.temporalProperty !== undefined,
  ratio: (m) => RATIO_TEXT_FIELDS.some((k) => typeof m?.[k] === "string"),
  retraction: (m) => m?.retraction !== undefined,
  bound: (m) => m?.bound !== undefined,
  // The UNION of the two halves of the instrument rule: every record that declares an instrument
  // (Rules A and C can speak) and every record whose kind owes one (Rule B can). A project whose
  // ledger holds no `count` record and declares no instrument prints `instrument 0 of N
  // (NOT EXERCISED)`, which is the honest reading — nothing here was examined.
  instrument: (m) =>
    m?.instrument !== undefined || (ENUMERATING_KINDS.includes(m?.kind) && typeof m?.value === "number"),
  // THE FOUR DECLARATION-GATED FIELDS, and their reach line is the honest statement of their ceiling
  // rather than a comment about it. Each refuses an inadequately evidenced DECLARED claim and cannot
  // refuse an UNDECLARED one: a behavioural reading written as a plain `layout` record, a lighting
  // conclusion nobody wrote a `shading` block for, a screen built from a checklist with no
  // `visualReference` field at all — all four are invisible here by construction. A ledger that
  // declares none of them prints `shading 0 of N (NOT EXERCISED)`, which is exactly what was
  // examined: nothing.
  behavioural: (m) => m?.behavioural !== undefined,
  shading: (m) => m?.shading !== undefined,
  visualReference: (m) => m?.visualReference !== undefined,
  animation: (m) => m?.animation !== undefined,
};

/** `{rule: {reached, of}}` over a list of records. */
export function ruleReach(list) {
  const of = list.length;
  return Object.fromEntries(
    Object.entries(RULE_REACH).map(([rule, inScope]) => [rule, { reached: list.filter(inScope).length, of }]),
  );
}

/** All rules enforced — the state a direct `recordProblems(m, i)` call runs under. */
const ALL_ON = Object.fromEntries(Object.keys(RULE_REACH).map((r) => [r, "on"]));

/**
 * @param m     the record
 * @param i     its index, for the `where` prefix
 * @param opts  `{states, audits}` — the per-rule `on|audit|off` map for the DOCUMENT this record
 *              came from, and an optional sink an `audit`-state rule pushes its findings into
 *              instead of refusing. Defaults to every rule enforced, so calling this function
 *              directly (as the tests do) exercises the rules rather than a configuration.
 */
export function recordProblems(m, i, opts = {}) {
  const where = `measurements[${i}]${m?.id ? ` (${m.id})` : ""}`;
  const p = [];
  const states = opts.states ?? ALL_ON;
  const audits = opts.audits;
  // TWO BEHAVIOURS, THREE TOKENS. `on` REFUSES the record. `audit` REPORTS the finding and refuses
  // nothing. `off` is an accepted alias of `audit` and no longer a third behaviour of its own.
  //
  // THE DECISION, AND WHY. `off` used to discard the findings entirely, so a rule overridden off ran,
  // found live violations, and the document exited PASS — a check that cannot fail reporting the same
  // colour as one that passed, which is the exact defect this module exists to refuse, in its worst
  // form because the output is confident rather than merely quiet. The legitimate need behind the
  // override — "this rule is noisy against my legacy ledger and I will not be blocked by it today" —
  // is already served completely by `audit`: nothing is refused, the migration proceeds. The ONLY
  // thing `off` added over `audit` was invisibility, and invisibility is not a capability worth
  // having in a verifier.
  //
  // The TOKEN is kept rather than rejected, and `ruleState` still returns it, so a project that has
  // `PLAYDREAMS_*_ENFORCEMENT=off` in its environment keeps a valid configuration and sees its own
  // word echoed in the banner — the alternative, an unknown-value error at startup, breaks working
  // setups to make a point. What it can no longer do is hide a finding.
  const emit = (rule, found) => {
    const state = states[rule] ?? "on";
    if (!found.length) return;
    if (state === "on") {
      p.push(...found);
      return;
    }
    if (audits) audits.push(...found);
  };
  if (!m?.id || !ID_RE.test(m.id)) p.push(`${where}: id must match M-000`);
  if (!m?.what) p.push(`${where}: no "what" — say which quantity this is`);
  p.push(...emptyRequiredProblems(m, where));
  // THE BOX IS THE VALUE on a ui-element record. Demanding a separate `value` would create a
  // second place to state the same rectangle, and two statements of one fact is how they come
  // to disagree. (The rest of the ui-element contract — role, box shape, source resolution —
  // lands with the measurement-core upgrade; this line is only what the ui-fidelity closure
  // needs to be able to READ such a record at all.)
  const boxIsValue = m?.kind === "ui-element" && m?.box != null;
  if (!boxIsValue && (m?.value === undefined || m?.value === null)) p.push(`${where}: no value`);
  if (!KINDS.includes(m?.kind)) p.push(`${where}: kind must be one of ${KINDS.join(" | ")}`);
  if (m?.kind === "ui-element") p.push(...uiElementProblems(m, where));
  p.push(...citationProblems(m?.citation, where));

  // A LAYOUT constant records the capture it came from. A cross-clip layout difference
  // is reflow until proven otherwise, and a comparison that mixes aspects is measuring
  // the aspect change rather than the game.
  if (m?.kind === "layout") {
    if (!m.aspect)
      p.push(
        `${where}: a layout measurement must record the ASPECT it was taken at — a cross-clip difference is reflow until proven otherwise`,
      );
    if (!m.resolution) p.push(`${where}: a layout measurement must record the capture RESOLUTION`);
  }

  // A STRUCTURE claim must stand on a start-anchored frame. A quantity counted from an
  // observed segment measures the REMAINDER, not the whole — it equals the authored
  // size only if the segment began at a level start.
  //
  // AND THIS RULE IS HALF RIGHT, WHICH IS WHY THE OTHER HALF WAS SO EXPENSIVE. It is correct for an
  // initial count and a resource budget and exactly backwards for depth — see the temporal block
  // above. Once a record DECLARES a `temporalProperty` the anchoring requirement moves to
  // `temporalProblems`, which applies it per PROPERTY; leaving it here as well would demand
  // `startAnchored:true` and refuse it in the same breath. The handoff keys off the declaration and
  // not off the enforcement state, so a project still on schemaVersion 1 can migrate its records one
  // at a time without the old rule blocking the very fix the new one asked for. It now says that in
  // code as well as in this comment: the `states.temporal !== "off"` clause that used to sit here
  // made the handoff conditional on the enforcement state after all, and it went when `off` stopped
  // being a behaviour distinct from `audit`.
  if (m?.kind === "structure" && !TEMPORAL_PROPERTIES.includes(m?.temporalProperty)) {
    const anchored = m.startAnchored === true;
    if (!anchored && m.remainderOnly !== true)
      p.push(
        `${where}: a structure claim needs startAnchored:true with the progress readout cited as reading zero, or remainderOnly:true. A count from mid-run measures what REMAINED.`,
      );
    if (anchored && !m.progressReadout)
      p.push(
        `${where}: startAnchored:true must cite the progress readout it read (e.g. "Matches 0")`,
      );
  }

  // A TIMING claim must name the pixels it was timed in and the two edges it was timed
  // between. The failure was not imprecision: a detector timed a TRAY region's luminance
  // transit at 0.27s while the claim named the TILE FLIGHT (0.56s) — exactly 2x wrong, tight
  // distribution, medium confidence, and every tolerance check passed it, because nothing
  // bound the number to the region it came out of. No tolerance can detect a reference error.
  // So an unbound duration is UNTESTABLE, and untestable is a refusal, not a pass.
  if (m?.kind === "timing") {
    if (!m.sourceRegion)
      p.push(
        `${where}: a timing measurement must declare the sourceRegion it was measured in — a duration with no region is untestable, and a detector timing the WRONG region produces a precise, repeatable, confidently wrong number that every tolerance check passes`,
      );
    const edges = m.eventEdges;
    const named = (v) => typeof v === "string" && v.trim() !== "";
    if (!edges || !named(edges.start) || !named(edges.end))
      p.push(
        `${where}: a timing measurement must declare eventEdges {start, end} — the two observable transitions the interval runs between. "0.56s" is not a measurement until it says 0.56s from WHAT to WHAT.`,
      );
  }

  // WHAT KIND OF NUMBER THE VALUE IS, checked on EVERY record regardless of kind. This lives here
  // and not inside `temporalProblems` on purpose: the temporal rule's reach is `structure`-only, and
  // a floor or a ceiling is a property any numeric claim can have. It is also the escape hatch the
  // instrument-ceiling rule needs, and a hatch that only some records can reach is not a hatch.
  emit("bound", m?.bound !== undefined && !BOUND_KINDS.includes(m.bound)
    ? [`${where}: \`bound\` must be one of ${BOUND_KINDS.join(" | ")} — a hedge stated in free text survives exactly as long as the next writer remembers it, which is why it is a field`]
    : []);

  // THE INSTRUMENT, CHECKED HERE FOR THE SAME REASON AND NOT IN `temporalProblems`: that rule's reach
  // is `structure`-only and declaration-gated, and a saturated instrument is a property of any
  // numeric claim. `bound` above is this rule's escape hatch, so the two must run over the same
  // records or the hatch is unreachable from half of them.
  emit("instrument", instrumentProblems(m, where));

  // ORTHOGONAL TO KIND, AND OPTIONAL BY DESIGN. Absent, the record is a fact about the frames it
  // cites and nothing constrains it — which is right: a single-frame `layout` measurement is
  // legitimate. Present, it declares the value is being asked to support a claim about BEHAVIOUR, and
  // the sampling has to be adequate to that claim.
  //
  // THE CEILING, stated where it is decided rather than in a report: nothing here can detect an
  // author who states a behavioural claim and omits the field. Prose detection of behavioural
  // language was tried on the R&D run's own ledger and returned two hits, both false positives,
  // missing the one record that mattered — the same lesson `completenessRatioProblems` above carries
  // in its narrowing guards. So this refuses an INADEQUATELY EVIDENCED declared behavioural claim; it
  // does not refuse an undeclared one, and `RULE_REACH.behavioural` puts that on the banner.
  if (m?.behavioural !== undefined) emit("behavioural", behaviouralProblems(m, where));

  // ORTHOGONAL TO KIND AND OPTIONAL, on the same terms and with the same ceiling. Nothing here reads
  // pixels, so "the build is flat and nobody measured it" is not caught by this function and must not
  // be claimed to be: this is an ENABLING SCHEMA — it makes the lighting question askable, citable
  // and arithmetically checkable, and it does not detect a shading defect. See the block above.
  if (m?.shading !== undefined) emit("shading", shadingProblems(m, where));

  // ORTHOGONAL TO KIND AND OPTIONAL, on the same terms and with the same ceiling as the three above:
  // these refuse an inadequately evidenced DECLARED provenance or animation claim; they cannot refuse
  // an UNDECLARED one. A screen built from a checklist with no `visualReference` field at all is
  // invisible here — and that is precisely the recall problem, answered by the screen and animation
  // inventories in reference-provenance.mjs rather than pretended away in a record validator.
  if (m?.visualReference !== undefined) emit("visualReference", visualReferenceProblems(m, where));
  if (m?.animation !== undefined) emit("animation", animationProblems(m, where));

  // ORTHOGONAL TO KIND for every kind but `structure`, which is temporal BY KIND.
  // A RETRACTED RECORD MAKES NO CLAIM, so it owes no reveal argument and no population — and it
  // owes everything else, including the retraction's own contract. See the block above for why the
  // hatch cannot be spent on anything an author wants.
  if (m?.retraction !== undefined && m?.retraction !== null) emit("retraction", retractionProblems(m, where));
  else {
    emit("temporal", temporalProblems(m, where));
    emit("ratio", completenessRatioProblems(m, where));
  }

  // A region measured out of a frame records where, and whether the selector that chose
  // the frame was itself valid — a "how exposed is the backdrop?" test once reported a
  // transition fade as 100% backdrop, and an Options panel as the emptiest board.
  if (m?.sourceRegion && typeof m.sourceRegion !== "object")
    p.push(`${where}: sourceRegion must be an object {x,y,w,h}`);
  else if (m?.sourceRegion) p.push(...regionSubjectProblems(m, where));
  if (m?.selector && !m.selectorValidity)
    p.push(
      `${where}: a measurement whose frame was chosen by a SELECTOR must record selectorValidity — the gate asserting the screen was in a normal render state, not a transition or an overlay`,
    );

  // Every headline number gets one look at the frame it came from. The looking is not
  // automatable; carrying the evidence image so looking is one click IS.
  if (!m?.evidenceImage)
    p.push(
      `${where}: no evidenceImage — the failure mode of pixel measurement is not uncertainty, it is confident wrongness, and the cheapest control is opening the frame`,
    );

  return p;
}

/**
 * @param doc      the measurement record
 * @param options  `{ spans }` — the loaded span registry, when there is one. Passed in rather than
 *                 read from disk here so this function stays pure and so an absent registry is a
 *                 stated ceiling rather than a silent skip: without it a `spanRef` is checked for
 *                 SHAPE and not for resolution, and the CLI says so.
 */
export function measurementsVerdict(doc, options = {}) {
  if (!doc || typeof doc !== "object")
    return { ok: false, problems: ["no measurement record"], audits: [], ids: [], counts: {}, reach: {}, states: {} };
  const list = Array.isArray(doc.measurements) ? doc.measurements : [];
  const problems = [];
  const audits = [];
  const states = ruleStates(doc);
  // C3 — the enumeration first. An empty record that validates is a record that proves
  // nothing about the constants it is supposed to back.
  if (!list.length)
    problems.push(
      "measurements[] is empty — a record with no measurements backs no constant, and every [observed] claim referencing it would resolve to nothing",
    );
  const seen = new Set();
  for (const [i, m] of list.entries()) {
    if (m?.id && seen.has(m.id)) problems.push(`duplicate measurement id ${m.id}`);
    if (m?.id) seen.add(m.id);
    problems.push(...recordProblems(m, i, { states, audits }));
  }
  // A `timescaleFrom` THAT NAMES A MEASUREMENT ID MUST NAME ONE THAT EXISTS — otherwise "measured,
  // see M-###" is a pointer at nothing and reads as corroboration. Runs after the enumeration because
  // it is the one behavioural check that needs the whole document, and it takes the same
  // state-picks-the-sink shape as the retraction loop below.
  {
    const sink = states.behavioural === "on" ? problems : audits;
    for (const [i, m] of list.entries()) {
      const from = m?.behavioural?.timescaleFrom;
      if (typeof from !== "string") continue;
      const at = `measurements[${i}]${m?.id ? ` (${m.id})` : ""}`;
      for (const id of unknownIds(from, seen))
        sink.push(
          `${at}: behavioural.timescaleFrom cites ${id}, which is not in this record — a timescale "measured" from a measurement that does not exist is an assumption with a citation stapled to it`,
        );
      // A RECORD MAY NOT BE ITS OWN SOURCE, and this is the CHEAP HALF of the known-unfixed gap the
      // behavioural block documents. The existence loop found the citing record's own id in `seen` —
      // because it had just been added there — and accepted it, so a self-citing `timescaleFrom` read
      // as a resolved measured citation while pointing at a value that is not a duration at all.
      // Self-reference is the cheapest way to satisfy "measured" without any independent origin
      // existing anywhere, and the timescales are the free parameters every other behavioural rule is
      // measured against. This refuses the SPELLING; the same record with a prose `timescaleFrom`
      // still passes, which is the gap, stated where it is decided.
      if (m?.id && referencedIds(from).includes(m.id))
        sink.push(
          `${at}: behavioural.timescaleFrom cites ${m.id} — its OWN id. A record cannot be the measurement that establishes its own timescales: that is not a citation, it is the declared numbers pointing at themselves, and the sampling-adequacy rules are all measured against those numbers.`,
        );
    }
  }
  // THE MOTION EVIDENCE MUST EXIST, AND MUST BE THE SAME WINDOW. A `motionFrom` that cites nothing
  // reads as corroboration exactly as a bad `timescaleFrom` does; a `motionFrom` that cites a real
  // measurement of a DIFFERENT clip or a disjoint stretch of frames is worse, because it looks
  // checked. Overlap is the recomputable form of "the dip tracks the geometry": the frames in which
  // the shading was sampled and the frames in which the subject was shown to move have to be the same
  // frames. Runs after the enumeration because it needs the whole document.
  {
    const sink = states.shading === "on" ? problems : audits;
    const byId = new Map(list.filter((m) => m?.id).map((m) => [m.id, m]));
    for (const [i, m] of list.entries()) {
      const from = m?.shading?.motionFrom;
      if (typeof from !== "string") continue;
      const at = `measurements[${i}]${m?.id ? ` (${m.id})` : ""}`;
      for (const id of unknownIds(from, seen))
        sink.push(
          `${at}: shading.motionFrom cites ${id}, which is not in this record — "the subject moved, see ${id}" is a pointer at nothing, and it is the premise the whole real-time claim rests on`,
        );
      // A RECORD MAY NOT BE ITS OWN MOTION EVIDENCE EITHER, and here the circularity is total: the
      // window comparison below compares the record with itself, so the clip always matches and the
      // frames always overlap perfectly. A self-citing `motionFrom` therefore passed the STRONGEST
      // check in this file while establishing nothing — the premise of the real-time claim proved by
      // the real-time claim.
      if (m?.id && referencedIds(from).includes(m.id))
        sink.push(
          `${at}: shading.motionFrom cites ${m.id} — its OWN id. The premise of a real-time shading claim is that the SUBJECT moved, shown somewhere other than in the claim itself; a record that cites itself as its motion evidence overlaps its own window perfectly and has proved nothing.`,
        );
      const mine = frameWindow(m);
      for (const id of referencedIds(from)) {
        if (id === m?.id) continue;
        const other = byId.get(id);
        if (!other) continue;
        const theirs = frameWindow(other);
        if (!mine || !theirs) {
          sink.push(
            `${at}: the frame window of this record or of its motion evidence ${id} cannot be recomputed — a citation with no parseable f_#### index cannot be shown to cover the same footage, and "same window" is the only part of "the dip tracks the geometry" a machine can check`,
          );
          continue;
        }
        if (mine.clip !== theirs.clip) {
          sink.push(
            `${at}: shading samples are from clip ${mine.clip} and its motion evidence ${id} is from clip ${theirs.clip} — frame indices are not comparable across clips, so this cites motion that was never shown to happen while the shading was being sampled`,
          );
          continue;
        }
        // ONE FRAME CANNOT SHOW THAT ANYTHING MOVED. A motion record falling back to its single
        // `citation.frame` produces the window [n,n], and a record that never sampled twice is a
        // photograph — the same n = 1 the behavioural field exists to refuse, arriving as somebody
        // else's premise instead of as this record's own evidence.
        if (theirs.frames.size < 2) {
          sink.push(
            `${at}: its motion evidence ${id} covers a single frame (f_${theirs.min}) — one frame is a still, and a still cannot establish that anything moved. The premise of a real-time shading claim needs a motion record that itself sampled the subject more than once.`,
          );
          continue;
        }
        // AND OVERLAP MUST BE OVERLAP, NOT A SHARED ENDPOINT. The old test was `theirs.max < mine.min
        // || theirs.min > mine.max`, which is satisfied by touching at exactly one frame — so a
        // fly-by measured at the last instant of the shading window counted as motion DURING it. Two
        // windows share motion only if they share at least two of the same observed frames.
        const shared = [...theirs.frames].filter((f) => mine.frames.has(f)).length;
        if (shared < 2)
          sink.push(
            `${at}: shading sampled over f_${mine.min}..f_${mine.max} but its motion evidence ${id} (f_${theirs.min}..f_${theirs.max}) shares ${shared === 0 ? "no frame" : "only one frame"} with it — motion has to be shown DURING the window the shading was measured in, and ${shared === 0 ? "these windows do not overlap at all" : "a single touching frame is an instant, not an interval"}. This is the real-time claim with its premise measured somewhere else.`,
          );
      }
    }
  }
  // A SUPERSESSOR MUST EXIST AND MUST ITSELF STILL BE STANDING. An id pointing at nothing reads as a
  // correction while correcting nothing, and a chain of retractions pointing at each other retires a
  // question that no live record answers — which is worse than the wrong answer, because nothing is
  // left to argue with. Runs after the enumeration because it is the check that needs the whole doc.
  {
    // The loop is unconditional and the STATE picks the sink, for the reason `emit` gives above: a
    // rule that is not enforced still runs and still reports. Only `on` refuses.
    const retractedIds = new Set(list.filter((m) => m?.retraction && m?.id).map((m) => m.id));
    const sink = states.retraction === "on" ? problems : audits;
    for (const [i, m] of list.entries()) {
      const by = m?.retraction?.by;
      if (m?.retraction?.status !== "superseded" || !ID_RE.test(String(by ?? ""))) continue;
      const at = `measurements[${i}]${m?.id ? ` (${m.id})` : ""}`;
      if (!seen.has(by))
        sink.push(
          `${at}: retraction.by cites ${by}, which is not in this record — a record superseded by nothing is withdrawn with its question left open while reading as though it had been answered`,
        );
      else if (retractedIds.has(by))
        sink.push(
          `${at}: retraction.by cites ${by}, which is ITSELF retracted — a superseding record that no longer makes a claim cannot carry the one it took over. Point at the record that actually answers the question, or mark this one "unbacked" and say what would settle it.`,
        );
    }
  }
  // A SPAN REFERENCE MUST RESOLVE, AND MUST BE THE WINDOW IT NAMES. An id pointing at nothing reads
  // as corroboration, and an id pointing at a DIFFERENT clip or a window the record's own frames
  // fall outside of is worse, because it looks checked. Skipped when no registry was supplied — see
  // the CLI's stated ceiling.
  //
  // NOT BEHIND THE ENFORCEMENT STATE, and it costs nothing to leave on: this loop fires only on a
  // record that DECLARES `enumeration.spanRef`. A record that opts into a span citation is asking
  // for it to be checked, whatever the temporal rule is set to.
  if (options.spans) {
    const known = spanIndex(options.spans);
    for (const [i, m] of list.entries()) {
      const ref = m?.enumeration?.spanRef;
      if (typeof ref !== "string" || !ref.trim()) continue;
      const at = `measurements[${i}]${m?.id ? ` (${m.id})` : ""}`;
      const frames = evidenceFrames(m);
      problems.push(
        ...spanFitProblems(
          {
            spanRef: ref,
            span: known.get(ref),
            clip: m?.citation?.clip,
            fps: m?.citation?.fps,
            min: frames.size ? Math.min(...frames) : null,
            max: frames.size ? Math.max(...frames) : null,
          },
          at,
        ),
      );
    }
  }
  const counts = Object.fromEntries(
    KINDS.map((k) => [k, list.filter((m) => m?.kind === k).length]),
  );
  return {
    ok: problems.length === 0,
    problems,
    // Findings from a rule in `audit`: reported with a denominator, refusing nothing. A rule in
    // audit can never be a vacuous pass, because its reach is printed either way.
    audits,
    ids: [...seen],
    counts: {
      total: list.length,
      ...counts,
      behavioural: list.filter((m) => m?.behavioural !== undefined).length,
      shading: list.filter((m) => m?.shading !== undefined).length,
      visualReference: list.filter((m) => m?.visualReference !== undefined).length,
      animation: list.filter((m) => m?.animation !== undefined).length,
      temporal: list.filter((m) => m?.temporalProperty !== undefined).length,
      // THE CITATION-SHAPE NUMBER THIS WHOLE CHANGE CAME OUT OF, reported whatever the rule state,
      // so "how many records still cite a bare frame?" is a command rather than an audit.
      spanCited: list.filter((m) => typeof m?.enumeration?.spanRef === "string" && m.enumeration.spanRef.trim()).length,
      // WITHDRAWALS ARE COUNTED, ALWAYS. A record that stops being evidence must not stop being
      // visible, or a ledger can be emptied one honest-looking retraction at a time.
      retracted: list.filter((m) => m?.retraction != null).length,
      superseded: list.filter((m) => m?.retraction?.status === "superseded").length,
      unbacked: list.filter((m) => m?.retraction?.status === "unbacked").length,
    },
    reach: ruleReach(list),
    states,
    schemaVersion: doc.schemaVersion ?? 1,
  };
}

/** The `rule N of M` line, with NOT EXERCISED wherever a rule examined nothing. */
export function reachLine(v) {
  return Object.entries(v.reach ?? {})
    .map(([rule, r]) => {
      const state = v.states?.[rule] ?? "on";
      const suffix = r.reached === 0 ? " (NOT EXERCISED)" : "";
      return `${rule}${state === "on" ? "" : `[${state}]`} ${r.reached} of ${r.of}${suffix}`;
    })
    .join(" · ");
}

/** The ids a body of text references, and which of them the record does not contain. */
export function referencedIds(text) {
  return [...new Set(String(text ?? "").match(ID_IN_TEXT) ?? [])];
}

export function unknownIds(text, known) {
  const set = new Set(known);
  return referencedIds(text).filter((id) => !set.has(id));
}

/**
 * A DISCRIMINATED RESULT, NOT NULL-FOR-EVERYTHING. "The file is not there" and "the file is there
 * and does not parse" were one branch and they mean OPPOSITE things: a project that has taken no
 * measurements is not a project with a broken ledger, the remediation differs (take measurements vs
 * fix the JSON), and collapsing them is a smaller instance of the same vacuity this module exists
 * against. The CLI turns `absent` into its own exit code (3 — see EXIT) and `malformed` into a
 * failure that quotes the parse error.
 *
 * @returns `{state: "absent"|"present"|"malformed", doc, path, error?}`
 */
export function loadMeasurements(path) {
  if (!existsSync(path)) return { state: "absent", doc: null, path };
  try {
    return { state: "present", doc: JSON.parse(readFileSync(path, "utf8")), path };
  } catch (e) {
    return { state: "malformed", doc: null, path, error: String(e?.message ?? e) };
  }
}

/**
 * Valid ids only — an id in a malformed record must not read as backing anything.
 *
 * `[]` for BOTH `absent` and `malformed`, unchanged from before the split: the `[observed M-###]`
 * binding in gdd-provenance.mjs consumes this, and a project with no ledger must not start being
 * retro-blocked by a change whose whole point is the CLI's exit code.
 */
export function validIds(path) {
  const v = measurementsVerdict(loadMeasurements(path).doc);
  return v.ok ? v.ids : [];
}

export const TEMPLATE = {
  schemaVersion: SCHEMA_VERSION,
  measurements: [
    {
      id: "M-001",
      what: "tray slot count",
      value: 4,
      kind: "count",
      // A `count` owes its instrument, so the template carries the shape with its fields empty —
      // like the citation above it, deliberately invalid until filled. `maximum: null` is a
      // placeholder and is REFUSED as one: the only way to say "no ceiling" is to write the word.
      instrument: { of: null, maximum: null, why: null },
      citation: { clip: null, frame: null, extraction: null, fps: null },
      evidenceImage: null,
    },
  ],
};

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--template")) {
    console.log(JSON.stringify(TEMPLATE, null, 2));
    process.exit(0);
  }
  const path = flag("file") ?? ".playdreams/var/reference/measurements.json";
  const spansPath = flag("spans") ?? ".playdreams/var/reference/spans.json";
  const loaded = loadMeasurements(path);

  // THE TWO EMPTY STATES THAT USED TO BE ONE. `absent` is a legitimate state and it is NOT a pass —
  // it exits its OWN code (3, not 2) so a caller can tell "nothing has been measured" from "what was
  // measured is wrong" AND from "what is here has findings a non-enforcing rule reported". See EXIT:
  // sharing 2 with the findings state is what let a caller render a MISSING ledger as a non-blocking
  // note. `malformed` is a failure with a different remedy and says so.
  if (loaded.state === "absent") {
    console.error(
      `[measurements] [?] no measurements ledger at ${path} — this project has recorded no footage-derived measurement; that is a legitimate state and it is NOT a pass`,
    );
    console.error(
      "[measurements]     if a caller DECLARED this ledger, the declaration and the tree disagree and that is a failure for the caller to raise: take the measurements, or stop declaring a ledger that is not there",
    );
    process.exit(EXIT.absent);
  }
  if (loaded.state === "malformed") {
    console.error(`[measurements] [X] the ledger at ${path} is not readable JSON: ${loaded.error}`);
    console.error(
      "[measurements]     a ledger that does not parse is a DIFFERENT failure from one that does not exist: nothing here can be checked, and the remedy is to fix the file rather than to take measurements",
    );
    process.exit(EXIT.fail);
  }

  const spans = loadSpans(spansPath);
  const v = measurementsVerdict(loaded.doc, { spans });
  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...v }, null, 2) + "\n");
  }
  // EVERY RULE'S REACH IS PRINTED ON EVERY RUN, PASS OR FAIL. A rule that examined nothing must
  // never report the same colour as one that passed, and the number is what makes the temporal
  // rule's known ceiling legible without reading this file.
  const reach = `[measurements]     ${REACH_MARKER} ${reachLine(v)}`;
  const audited = Object.entries(v.states).filter(([, s]) => s !== "on");
  // EACH RULE STATES ITS OWN CAUSE, AND THE REMEDIES ARE THE ONES THAT WOULD ACTUALLY WORK.
  // One sentence blaming the schema version for every non-enforced rule was wrong whenever the cause
  // was an environment override — it printed "schemaVersion 2 < 2" and told the operator to bump a
  // ledger that was already at the enforcing version. The cause is decidable, so it is decided here
  // rather than assumed, and only the remedies matching a cause actually present are offered.
  const causes = Object.fromEntries(audited.map(([r]) => [r, ruleStateCause(loaded.doc, r)]));
  const explain = ([r, s]) =>
    `${r}=${s}${causes[r] === "env-override" ? ` (PLAYDREAMS_${r.toUpperCase()}_ENFORCEMENT)` : causes[r] === "schema-ramp" ? ` (schemaVersion ${v.schemaVersion} < ${ENFORCING_SCHEMA})` : ""}`;
  const remedies = [
    audited.some(([r]) => causes[r] === "schema-ramp")
      ? `set this ledger's own schemaVersion to ${ENFORCING_SCHEMA} (the bump is what engages the retroactive rules)`
      : null,
    audited.some(([r]) => causes[r] === "env-override")
      ? "unset the PLAYDREAMS_*_ENFORCEMENT override(s) named above, or set them to `on`"
      : null,
  ].filter(Boolean);
  const offNote = audited.some(([, s]) => s === "off")
    ? " `off` is an accepted alias of `audit`: it reports and refuses nothing — it does not hide a finding."
    : "";
  const stateLine = audited.length
    ? `[measurements]     NOT ENFORCED HERE: ${audited.map(explain).join(" ")} — these rules RUN and REFUSE NOTHING.${offNote} ${v.audits.length} finding(s) reported below; to engage enforcement: ${remedies.join("; ")}`
    : `[measurements]     schemaVersion ${v.schemaVersion}: every rule ENFORCED — a level claim must name its temporalProperty, a late-anchored property is refused on a start-anchored or single-frame citation and owes a reveal argument${spans ? "" : `. NO SPAN REGISTRY at ${spansPath}: spanRef is checked for SHAPE only, never resolved`}`;
  // A WITHDRAWN CLAIM IS PRINTED BY NAME, PASS OR FAIL. The retraction field silences the temporal
  // rule on the record that carries it, so the one thing it must never be is quiet.
  const retractedList = (Array.isArray(loaded.doc?.measurements) ? loaded.doc.measurements : []).filter(
    (m) => m?.retraction != null,
  );
  const retractionLine = retractedList.length
    ? `[measurements]     RETRACTED: ${v.counts.retracted} record(s) make NO live claim — ${v.counts.superseded} superseded, ${v.counts.unbacked} unbacked. ${retractedList
        .map((m) => `${m.id}=${m.retraction?.status === "superseded" ? `superseded-by-${m.retraction?.by}` : "unbacked"}`)
        .join(" ")}. The temporal and completeness rules are skipped on these and nothing else is; \`validIds\` STILL returns their ids, so a [observed] citation to a retracted record is not yet refused by gdd-provenance.mjs`
    : null;
  if (v.ok) {
    // AUDIT MODE IS NOT A PASS FOR THE DOCUMENT (2026-08-17 external review, finding #3).
    //
    // A retroactive rule ships `audit` on a pre-existing ledger so it does not refuse records
    // written before it — that ramp is right, and it stays. What was wrong is that it also had no
    // end: nothing ever forced the bump, this CLI exited 0 whenever only audit findings existed,
    // and reference-route.mjs therefore accepted a v1 ledger as a clean PASS. A project could sit
    // at schemaVersion 1 indefinitely, violating the temporal, ratio and bound rules, and read
    // green. A permanent opt-out is not a migration ramp.
    //
    // THE EXACT SEMANTICS NOW IMPLEMENTED: "audit" means the rule RUNS, REPORTS, and REFUSES
    // NOTHING — it does not mean the DOCUMENT passes. So a ledger whose audited rules produced
    // findings exits UNVERIFIABLE (2), never PASS (0). The route renders that as UNVERIFIED, which
    // does not block the run and does not halt the rows downstream (the ids they cite are all
    // still here) but forbids `mayClaimVerified` — the project may keep working and may not call
    // itself verified while the findings stand.
    //
    // THE RAMP'S PURPOSE IS PRESERVED EXACTLY: a v1 ledger with ZERO findings is a clean PASS and
    // is penalised nowhere. It is specifically "v1 WITH findings" that stops reading green — the
    // state where a real violation exists and the only thing standing between it and a refusal is
    // a version number the project controls.
    const unresolvedAudits = audited.length > 0 && v.audits.length > 0;
    console.log(
      `[measurements] ${unresolvedAudits ? "[?] UNVERIFIED" : "[V] PASS"}: ${v.counts.total} record(s) — ${KINDS.map((k) => `${k}=${v.counts[k]}`).join(" ")} | temporal=${v.counts.temporal} spanCited=${v.counts.spanCited} retracted=${v.counts.retracted}`,
    );
    console.log(reach);
    console.log(stateLine);
    if (retractionLine) console.log(retractionLine);
    for (const a of v.audits) console.log(`  ~ ${a}`);
    if (unresolvedAudits) {
      console.log(
        `[measurements]     measurements: UNVERIFIED — ${v.audits.length} finding(s) from rule(s) NOT ENFORCED on this document (${audited.map(explain).join(", ")}). A non-enforcing rule refuses no RECORD; it never meant the DOCUMENT passes. Nothing here is blocked and nothing may be called verified.`,
      );
      console.log(
        `[measurements]     to clear it: fix the finding(s) above, then ${remedies.join("; ")}. A ledger with NO findings passes in any of these states.`,
      );
      process.exit(EXIT.unverifiable);
    }
    console.log(
      "[measurements]     measurements: PASS — every record carries a four-part citation and its kind's required fields; it makes NO claim that any value is CORRECT",
    );
    process.exit(EXIT.pass);
  }
  console.error(`[measurements] [X] ${v.problems.length} problem(s) in ${path}:`);
  console.error(reach.replace("[measurements]     ", "  ! "));
  console.error(stateLine.replace("[measurements]     ", "  ! "));
  if (retractionLine) console.error(retractionLine.replace("[measurements]     ", "  ! "));
  for (const p of v.problems) console.error(`  - ${p}`);
  for (const a of v.audits) console.error(`  ~ ${a}`);
  process.exit(EXIT.fail);
}
