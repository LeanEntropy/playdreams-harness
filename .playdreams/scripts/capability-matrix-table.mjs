// capability-matrix-table — the §8 dimension table, split out of capability-matrix.mjs (300-line
// cap). It holds the ROWS and the derived lists (DIMENSIONS, DIMENSION_IDS, DIMENSIONAL_IDS, BY_ID);
// the evaluation logic stays in capability-matrix.mjs, which imports and re-exports these.

// §8's table, verbatim in scope, as [id, label, loadBearing, expected] rows. `expected` is what
// the slice EXPECTS to reach — documentation, never a default: an unfilled dimension resolves to
// `unknown`, not to its expectation.
const TABLE = [
  ["core-loop-rules", "Core loop rules, scoring, win/loss", true, "observed"],
  ["input-mapping", "Input mapping (source device to target)", true, "observed"],
  ["input-latency-lockout", "Input latency / lockout", true, "observed"],
  ["animation-timing", "Animation timing and feel", true, "observed"],
  ["gameplay-screen-layout", "One gameplay screen layout", true, "observed"],
  ["asset-dimensions-pivots", "Asset dimensions and pivots (that screen)", true, "observed"],
  ["source-version-identity", "Source version identity (video vs live build)", true, "researched"],
  ["legal-authorization", "Legal authorization to replicate", true, "user-specified"],
  ["screen-inventory-flow", "Screen inventory and flow", false, "unknown"],
  ["safe-areas-orientation", "Safe areas / cutouts / orientation / aspect", false, "defaulted"],
  ["audio", "Audio events, latency, replacement contract", false, "unsupported"],
  ["localization", "Localization and text expansion", false, "unsupported"],
  ["save-progression", "Save / progression / migration / resume", false, "unknown"],
  ["offline-network", "Offline behaviour, network, server-driven content", false, "unknown"],
  ["ads-iap-sdk", "Ads / IAP SDK behaviour", false, "unknown"],
  ["tutorial-first-run", "Tutorial and first-run flow", false, "unknown"],
  ["accessibility", "Accessibility and input remapping", false, "unsupported"],
  ["platform-physics-timing", "Platform physics/timing differences", false, "defaulted"],
  ["privacy-analytics", "Privacy / analytics behaviour", false, "unsupported"],
  ["difficulty-economy", "Difficulty curve, level grammar, economy", false, "unknown"],
  // ── the coverage dimensions (2026-08-02). The I3 slice invented all four because
  // the one supplied video never showed them, and the matrix had nowhere to say so:
  // they hid inside `core-loop-rules`, which the core-loop clip marks `observed`.
  // Split out, each one is its own named unknown with its own clip remedy. NONE is
  // load-bearing — the core loop is the only REQUIRED clip, so a missing optional
  // clip must degrade to a named unknown, never to a refusal.
  ["termination-rules", "Termination rules — every way a run ends", false, "unknown"],
  [
    "capacity-limits",
    "Capacity / limit behaviour at the limit (tray, moves, lives, timer)",
    false,
    "unknown",
  ],
  ["timed-windows", "Timed windows (combo, streak, bonus) and their duration", false, "unknown"],
  ["powerups-boosters", "Power-ups, boosters and special elements", false, "unknown"],
];

// ── the two questions intake must ASK (2026-08-11) ───────────────────────────
// Both are load-bearing, because neither is inferable from the footage and both
// change what the run can honestly produce.
//
// `reference-dimension` decides the route's CALIBRATION STATUS, not whether it may run.
// A 2.5D/3D target is recorded, the route is marked `unvalidated`, and the checks whose
// numbers came from the 2D corpus report UNVERIFIED instead of PASS. Asking costs three
// lines and stops a 2D-calibrated pipeline silently grading a 3D game.
//
// `footage-obtainable` changes the meaning of the entire absence list: with no source
// access every coverage gap is permanent, the shot list is a dead letter, and the
// remedies must say so instead of printing shots nobody can take. Discovering that at
// the absence list rather than at intake wastes the whole run.
//
// `art-fidelity-posture` / `layout-fidelity-posture` (2026-09-13) are the DIRECTOR'S DECISION about
// how close the build copies the reference — closed-vocabulary answers the footage cannot supply.
// They change what "matches the reference" even means, so an unanswered posture blocks the intake
// exactly as a missing core-loop measurement does; a value outside its vocabulary is refused by
// `buildMatrix`.
const ASKED = [
  // [id, label, loadBearing, expected, extra]
  [
    "reference-dimension",
    "Reference dimension — 2d / 2.5d / 3d (a non-2d target marks the route unvalidated, never refused)",
    true,
    "user-specified",
    { branchKey: "dimension" },
  ],
  [
    "footage-obtainable",
    "Can further footage be obtained at all (is the absence list a shot list or a dead letter)",
    true,
    "user-specified",
    { branchKey: "footageObtainable" },
  ],
  [
    "art-fidelity-posture",
    "Art fidelity posture — copy (reproduce the reference art) / inspired (new theme, same shapes) / original (own art)",
    true,
    "user-specified",
    { branchKey: "artPosture", values: ["copy", "inspired", "original"] },
  ],
  [
    "layout-fidelity-posture",
    "Layout fidelity posture — exact (pixel layout) / proportional (same anchors, own metrics) / loose (own layout)",
    true,
    "user-specified",
    { branchKey: "layoutPosture", values: ["exact", "proportional", "loose"] },
  ],
];

// ── the 3D RENDER dimensions ─────────────────────────────────────────────────
// A checklist that is SILENT on a question cannot even produce an `unknown` for it, because
// `unknown` requires the dimension to be in the table and left blank. The table above is visibly
// 2D-shaped and has no entry for how the reference is LIT. The consequence was live on a real run:
// the build rendered the gameplay stack flat, the director caught it by PLAYING, and there was no
// measurement to appeal to — nobody had ever looked, because nothing ever asked.
//
// CONDITIONAL, and that is the load-bearing half of the shape. The clip catalogue deliberately
// kept the 3D shot set's dimension ids OUT of this table, because an unconditional row widens
// EVERY existing 2D project's matrix. `appliesWhen` is the seam that resolves the trade: the row
// exists in one place, and it is EMITTED only on a route that recorded a non-2D
// `reference-dimension` — or that filed an observation against it, which is itself the assertion
// that the row is relevant. A 2D matrix stays byte-identical to what it was.
//
// WHY ONE IS LOAD-BEARING AND THE OTHER IS NOT — the argument, stated rather than assumed:
//
//   `shading-model` is LOAD-BEARING on a 3D route because THE REQUIRED CLIP ALREADY ANSWERS IT.
//       Any frame of the core loop shows whether one object's faces differ in value. A
//       load-bearing dimension is only honest when the footage that is mandatory anyway can
//       settle it — otherwise "only the core loop is required" collides with it and the intake
//       blocks on a shot nobody was obliged to take. It costs no extra footage, and getting it
//       wrong is not a polish miss: an unlit stack is a different game.
//
//   `shading-dynamics` is NOT LOAD-BEARING because it CANNOT be settled by the required clip.
//       Real-time versus baked is only answerable across frames in which the geometry moved
//       under the light; a core-loop take need not contain one. A clip nobody filmed must degrade
//       to a NAMED UNKNOWN with a remedy, never to a refusal — so this one is carried, loudly,
//       with the shot that would close it.
const DIMENSIONAL = [
  // [id, label, loadBearing, expected]
  [
    "shading-model",
    "Shading model — is the geometry lit at all (face-to-face value variation, key:ambient ratio, specular presence)",
    true,
    "observed",
  ],
  [
    "shading-dynamics",
    "Shading dynamics — does the shading respond to motion (real-time) or is it painted in (baked)",
    false,
    "observed",
  ],
];

// A dimension whose row only exists on a non-2D route. The predicate is `is3d` on the RECORDED
// context — never on the presence of 3D-looking data, which would let the table configure itself
// out of whatever happened to be measured.
export const DIMENSIONAL_IDS = DIMENSIONAL.map(([id]) => id);

export const DIMENSIONS = [
  ...TABLE.map(([id, label, loadBearing, expected]) => ({ id, label, loadBearing, expected })),
  ...DIMENSIONAL.map(([id, label, loadBearing, expected]) => ({
    id,
    label,
    loadBearing,
    expected,
    appliesWhen: "non-2d",
  })),
  ...ASKED.map(([id, label, loadBearing, expected, extra]) => ({
    id,
    label,
    loadBearing,
    expected,
    ...extra,
  })),
  // SEAM — open question 1 (target device class / performance budget) is UNANSWERED. I1 must not
  // hardcode, default, or infer it. It is carried as an explicit unknown so the answer has a place
  // to land, and it becomes LOAD-BEARING at I4, where the performance verdict is a distribution on
  // a NAMED device. Marking it load-bearing now would block I1 on a question I1 does not need.
  {
    id: "target-device-class",
    label: "Target device class and performance budget",
    loadBearing: false,
    loadBearingAt: "I4",
    seam: true,
    expected: "unknown",
  },
  // ASK, DO NOT DETECT. The harness does not ship an ad detector: intake asks the
  // user to supply ad-free footage and records the ANSWER. `declaration: true` keeps
  // that honest downstream — this is a user-supplied fact, never a verified one, and
  // the only real check is the user-validated span review (an ad reads as a span
  // whose HUD anchors do not match the game's).
  {
    id: "footage-ad-free",
    label: "Footage is free of advertisements (user declaration, not verified)",
    loadBearing: false,
    declaration: true,
    expected: "user-specified",
  },
];

export const DIMENSION_IDS = DIMENSIONS.map((d) => d.id);
export const BY_ID = new Map(DIMENSIONS.map((d) => [d.id, d]));
