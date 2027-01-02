#!/usr/bin/env node
// reference-vocabulary — the ONE home for the route's canonical enums.
//
//   node .playdreams/scripts/reference-vocabulary.mjs
//
// THE DRIFT THIS STOPS. The same handful of rules — the four limit kinds, the coverage
// dispositions, the provenance tags, the workflow stages, the non-claim strings — were
// restated in the command, in five skills, in the doctrine and in the reports. Copies
// drift, and a drifted copy is worse than a missing one: it reads with the same authority
// while saying something the code no longer does.
//
// WHY A SHARED MODULE PLUS A TEST, AND NOT GENERATED PROSE. Generating the skill text from
// these definitions was the obvious move and is the wrong one: the command names WHICH rule
// is load-bearing at a step, the skill explains WHY it exists and what it does not claim,
// and a generator that produced both would flatten the second into the first. So the values
// live here, the scripts import them, and a test asserts the prose lists in the skills still
// match this file. Drift becomes a red suite rather than a possibility — which is the same
// trade the whole method makes: prefer a check to a convention.
//
// WHAT IS NOT HERE. Rationale, thresholds calibrated on one corpus, and anything a script
// owns alone. This file holds vocabulary that MORE THAN ONE surface names.

// The four kinds of open question, and what closes each. Only the first two are fixed by
// looking harder or by filming.
export const LIMIT_KINDS = ["resolution", "coverage", "unfilmed", "observability"];

// What has happened to a coverage gap. Only `supplied` — footage actually arriving —
// resolves one for the purpose of starting production.
export const DISPOSITIONS = [
  "open",
  "requested",
  "supplied",
  "declined-by-user",
  "no-further-footage-possible",
];

const LANE_TAGS = ["observed", "inferred", "user-specified", "unknown-unfilmed"]; // claim channel
export const PROVENANCE_TAGS = [...LANE_TAGS, "extracted"]; // + a reference teardown's data track

// What a route-level completion record must hold a fresh PASS for (own module, line cap);
// imported for the VOCABULARY object below and re-exported so every importer is unchanged.
import "./lib/script-run.mjs";
import { COMPLETION_CHECKS } from "./reference-completion-checks.mjs";

export { COMPLETION_CHECKS };

// A frame reference is ambiguous without all four.
export const CITATION_PARTS = ["clip", "frame", "extraction", "fps"];

// The extractor's own frame naming (`clip-01__native29p6__f_00300.png`). Parsing it is what lets a
// span, an interval or a window be RECOMPUTED from the cited frames rather than taken on the
// author's word. It lives here, and not in `reference-measurements.mjs` where it was born, because
// the span registry needs the identical parse — and two copies of a parser are how two surfaces
// come to disagree about which image a citation names.
export const FRAME_INDEX_RE = /f_(\d+)/;

/** The integer frame index behind a citation entry, or null if it carries none. */
export function frameIndex(f) {
  if (typeof f === "number") return Number.isInteger(f) ? f : null;
  const m = String(f ?? "").match(FRAME_INDEX_RE);
  return m ? Number(m[1]) : null;
}

// THE MARKER THAT CARRIES A RULE'S REACH FROM THE MEASUREMENT CLI INTO THE ROUTE'S RECORD.
//
// Two surfaces name this line, which is what puts it here: `reference-measurements.mjs` PRINTS it
// and `reference-route.mjs` EXTRACTS it. The route keeps a fixed three-line tail of each child's
// output, and the reach line is printed near the TOP of the verdict — followed by a state line, an
// optional retraction line, the findings and a closing verdict — so on every path where the number
// matters it has already fallen out of that window. Widening the tail only moves the boundary the
// next optional line crosses; naming the line does not. A literal copied into the route would be a
// second statement of one fact, so it is a constant and a test asserts the CLI still prints it.
export const REACH_MARKER = "rule reach:";

// The kinds of quantity a measurement record can hold. `ui-element` is the one that carries a
// BOX rather than a scalar — the ledger had no way to express a UI element's rectangle, which is
// what made "does this screen look like the reference?" a matter of taste instead of a check.
export const MEASUREMENT_KINDS = ["layout", "structure", "colour", "timing", "count", "ui-element"];

// What a UI element IS, structurally. The role is priority-1 information: it is how a screen is
// shown to be BROKEN INTO PARTS rather than pasted as one picture, and it is what makes an element
// reskinnable — you can swap the `button` role's art without touching the `background` role's.
export const UI_ELEMENT_ROLES = ["background", "label", "button", "icon", "container", "nav"];

// ── THE VISUAL-REFERENCE STATE ───────────────────────────────────────────────
// Every screen and every animation a footage-derived build COPIES carries exactly one of these.
//
//   from-visual-reference    built from cited frames. REFUSED without a resolvable citation —
//                            the state is worthless if it can simply be declared.
//   no-reference-in-footage  the footage does not show it; whatever was built is an assumption,
//                            and the record says WHICH KIND of gap made it one (LIMIT_KINDS).
//                            Deliberately CHEAP and legitimate: it is the common, honest answer,
//                            and a state that is expensive to declare gets laundered into the
//                            first one.
//   not-copied               ours by design. This artifact claims to reproduce nothing.
//
// WHY AN ENUM AND NOT A `visualReferenceNotes` BOX. A required free-text field is satisfied by
// typing "built from the video", which manufactures authority and teaches an agent to write a
// sentence instead of opening a frame.
export const VISUAL_REFERENCE_STATES = [
  "from-visual-reference",
  "no-reference-in-footage",
  "not-copied",
];

// WHAT AN ANIMATION CLAIM MUST HAVE AN ANSWER FOR — the same lesson one level down. A checklist
// that is SILENT on a question cannot even produce an `unknown` for it, so the facets are
// enumerated and an animation record must PARTITION them: every facet is either `established`
// from the cited frames or explicitly `undetermined`. A facet nobody looked at then reads as
// "nobody looked", never as absent.
//
// The list is the defect list. `direction` is confetti falling downward where the reference's
// flies bottom-to-top; `scale` is the particle size; `host-surface` is a reward animation put on
// the win screen when the reference plays it on home. Each of those passed a feature checklist.
export const ANIMATION_FACETS = [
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
];

// ── THE TEMPORAL PROPERTIES (the level-is-a-temporal-object family) ──────────
// PORTED FROM THE REFERENCE-LANE R&D RUN, 2026-08-16/17. The finding below was measured over a
// 321-record ledger on a 3D destruction game; the counts are kept here, with their date, because
// they are why the rule is trusted. The rule itself is genre- and dimension-independent and the
// error strings it raises name only the failure SHAPE.
//
// A LEVEL IS NOT PHOTOGRAPHABLE. Four filmed levels were recorded as exactly ONE rank deep off a
// chosen frame with a validity gate proving the screen was in a normal render state. All four are
// at least three. Nothing was malformed: the frame WAS valid, the count WAS correct for what the
// frame showed, and the completeness evidence — "64 of 64 cells accounted for" — was a ratio
// measured against the method's own VISIBLE FRONT FACE, which reads 100% whether the stack is one
// rank deep or six.
//
// The generalisation is genre- and dimension-independent: chain reactions expose pieces never on
// screen at t=0; match-3 boards refill and cascade; scrolling action levels reveal enemies and
// obstacles only as the camera advances; wave and spawner games emit most of their content after
// the start; layered board games expose their lower layers only as pieces are taken; 3D stacks
// occlude rear ranks BY DESIGN.
//
// ANCHORING THEREFORE SPLITS BY PROPERTY, NOT BY THE SINGLE CATEGORY "STRUCTURE". The route's
// existing rule — a structure claim must cite a START-ANCHORED frame with the progress readout
// reading zero — is CORRECT for an initial count and a resource budget and exactly BACKWARDS for
// depth, because the start frame is the one frame the game guarantees hides what that property
// measures. The rule marched the measurement to the worst available frame and the wrong answer
// came out wearing the harness's own compliance badge. So each property declares which end it
// anchors to, and the anchor is a property of the QUESTION, never of the kind.
export const TEMPORAL_PROPERTY_ANCHOR = {
  // EARLY — what the level GRANTS at t=0. The start frame is the right frame and the only right
  // frame: a count from mid-run measures what REMAINED.
  "initial-count": {
    anchor: "early",
    what: "how many of a thing are present AT THE START, before any play",
  },
  "resource-budget": {
    anchor: "early",
    what: "the budget the level grants at the start — balls, moves, lives, ammo",
  },
  // LATE — what the level HIDES or INTRODUCES by design. Established during and after play, never
  // from the opening frame.
  "content-census": {
    anchor: "late",
    what: "what the level CONTAINS in total, including everything the start frame occludes or has not yet spawned",
  },
  depth: {
    anchor: "late",
    what: "how many ranks, layers or courses deep the level is",
  },
  capacity: {
    anchor: "late",
    what: "how much the level, board or container can hold",
  },
  termination: {
    anchor: "late",
    what: "what ends the level and on what condition — observable only at the end",
  },
  "spawn-budget": {
    anchor: "late",
    what: "how much content the level emits over its life — waves, refills, cascades, reinforcements",
  },
  "reveal-order": {
    anchor: "late",
    what: "what becomes visible when, and in what order",
  },
};
export const TEMPORAL_PROPERTIES = Object.keys(TEMPORAL_PROPERTY_ANCHOR);
export const LATE_ANCHORED_PROPERTIES = TEMPORAL_PROPERTIES.filter(
  (p) => TEMPORAL_PROPERTY_ANCHOR[p].anchor === "late",
);
export const EARLY_ANCHORED_PROPERTIES = TEMPORAL_PROPERTIES.filter(
  (p) => TEMPORAL_PROPERTY_ANCHOR[p].anchor === "early",
);

// HOW CONTENT THE START FRAME COULD NOT SHOW BECAME VISIBLE. These are the channels that actually
// see occluded or not-yet-existing content — an enum rather than prose for the reason a
// free-text notes box is refused everywhere else on this route: a required free-text field is
// satisfied by typing a sentence, and then an agent writes about looking instead of looking.
//
// Their evidential weight is NOT equal and this list does not flatten it: `destruction-reveal`
// and `rotation-reveal` are geometric and decisive; `occlusion-order-change`, `apparent-size` and
// `shadow-separation` are corroborating only (a compositing order or an authored scale curve
// reproduces each of them with no depth axis at all).
export const REVEAL_CHANNELS = [
  "destruction-reveal", // a piece was removed and something behind it became visible
  "rotation-reveal", // a body or platform turned and showed its own far side
  "occlusion-order-change", // A was drawn over B and later B over A
  "apparent-size", // a same-class object read smaller than its front-plane peers
  "debris-trajectory", // a fragment landed behind the front plane, or exited rearward
  "shadow-separation", // a cast shadow detached from the caster's front-plane footprint
  "spawn-event", // content the level introduced that was never on screen at t=0
  "camera-advance", // the camera moved and uncovered level that was off-screen
];

// WHAT MAKES AN ENUMERATION CLOSED. The reveal argument's verdict, and the field that stops "I
// looked at a good frame" from passing as an enumeration.
//
// `lattice-complete` CARRIES ITS OWN CEILING and the ceiling is the damage: a lattice census
// cannot report more than the lattice has cells, so 64-of-64 is what a full front face and a full
// six-rank stack both look like. It is legal, and it caps the record to a LOWER bound.
export const CLOSURE_BASES = [
  "exhausted-reveals", // every available channel was run and the last reveals exposed nothing new
  "terminal-state", // the level was played to its end and the content is accounted for
  "lattice-complete", // every cell of a bounded lattice resolved — a LOWER bound by construction
  "open", // NOT closed. The record is a lower bound and says so.
];

// WHAT KIND OF NUMBER THE VALUE IS. A hedge that lives only in free-text `notes` survives exactly
// as long as whoever writes the next sentence remembers it, and the R&D corpus lost the same hedge
// three times in one document — a front-face-only count declared A LOWER BOUND became a
// per-shot average two documents downstream, against a true total several times larger.
//
// It is validated in `recordProblems()` — which runs on EVERY record regardless of kind — and not
// inside the temporal rule, whose reach is `structure`-only. A numeric claim of any kind may be a
// floor or a ceiling, and the field has to reach all of them to be worth having.
export const BOUND_KINDS = ["exact", "lower", "upper"];

// THE TOOL THE NUMBER CAME OUT OF, AND THE LARGEST ANSWER IT COULD HAVE GIVEN.
//
// `bound` says what kind of number the value is; `instrument` says what could have produced it, and
// the two are checked against each other arithmetically. A reading equal to its instrument's maximum
// is a LOWER BOUND by construction — no state of the world makes that reading anything else, so it
// cannot tell "exactly N" from "more than N" — and the check for that needs no honesty from the
// author beyond declaring the tool: `maximum` is a fact about the INSTRUMENT, not about the answer,
// so an author who sincerely believes the value is exact still writes the ceiling truthfully.
//
// `why` is required because the maximum is the only number here nobody can check from outside: it is
// the one line that says where the ceiling comes from, and a ceiling with no derivation is a number
// that can be raised until the check stops firing.
export const INSTRUMENT_FIELDS = ["of", "maximum", "why"];

// The one non-numeric `maximum` a record may declare: this instrument has NO ceiling. It is a word
// and not `null` on purpose — `null` is what an unfilled template field holds, and a placeholder must
// never be readable as a declaration that the ceiling rule has nothing to check.
export const INSTRUMENT_UNBOUNDED = "unbounded";

// What the build has done about a mechanic the design names. `unknown` is a first-class
// answer and not a gap in the enum: a mechanic nothing can be derived about must not be
// filed beside one that was checked and found present, and it must never be `implemented`.
export const MECHANIC_STATUSES = ["implemented", "missing", "descoped", "unknown"];

// THE CALIBRATION STATUS OF A ROUTE. This method was built and proved end to end on ONE 2D
// tile game. A 3D reference is NOT refused — refusing it makes the workflow useless for the
// next real target — but a run against it is `unvalidated`, and that status travels with
// every artifact the route produces rather than being remembered by whoever started it.
//
// The distinction that matters is per CHECK, not per route: most of the method is
// dimension-neutral (enumeration guards, citation basis, provenance tags, isolation,
// committed producers, the extractor's disqualifier) and holds as-is. A few checks carry
// numbers measured on one 2D corpus, and those must report UNVERIFIED rather than PASS on a
// 3D route — a 2D-calibrated check silently passing a 3D build is the vacuous-pass family
// wearing a new hat.
export const CALIBRATED_DIMENSIONS = ["2d"];
export const ROUTE_CALIBRATIONS = ["validated", "unvalidated"];

export function routeCalibration(dimension) {
  const d = String(dimension ?? "2d").toLowerCase();
  return CALIBRATED_DIMENSIONS.includes(d)
    ? { dimension: d, status: "validated", reason: null }
    : {
        dimension: d,
        status: "unvalidated",
        reason: `this route's thresholds, occlusion test, art ladder and comparison invariants were measured on ONE 2D tile game; a ${d} target is not refused, but nothing here has been run against one. What a 3D run would need is analysed in the harness dev repo's 2026-08-11 method-generality report — analysis, not a workflow.`,
      };
}

// How isolation was actually configured for the builder.
// `no-declared-root-present` and NOT `absent`: the check can only observe that no protected
// root was declared or that none exists here. It cannot establish that the reference is
// absent from the machine, and a mode named `absent` claimed exactly that.
export const ISOLATION_MODES = ["no-declared-root-present", "protected-roots"];

export const VOCABULARY = {
  LIMIT_KINDS,
  DISPOSITIONS,
  PROVENANCE_TAGS,
  COMPLETION_CHECKS,
  CITATION_PARTS,
  MEASUREMENT_KINDS,
  UI_ELEMENT_ROLES,
  VISUAL_REFERENCE_STATES,
  ANIMATION_FACETS,
  // The temporal family. `TEMPORAL_PROPERTY_ANCHOR` itself is deliberately NOT here: the barrel is
  // the CLI's JSON output and is asserted to hold non-empty ARRAYS only, and the anchor map is an
  // object. Nothing is hidden by that — `TEMPORAL_PROPERTIES` is its key list, and the early/late
  // split it encodes is published as the two derived arrays below it.
  TEMPORAL_PROPERTIES,
  LATE_ANCHORED_PROPERTIES,
  EARLY_ANCHORED_PROPERTIES,
  REVEAL_CHANNELS,
  CLOSURE_BASES,
  BOUND_KINDS,
  INSTRUMENT_FIELDS,
  MECHANIC_STATUSES,
  ISOLATION_MODES,
};

const entry = process.argv[1];
if (entry && import.meta.url === (await import("node:url")).pathToFileURL(entry).href)
  console.log(JSON.stringify(VOCABULARY, null, 2));
