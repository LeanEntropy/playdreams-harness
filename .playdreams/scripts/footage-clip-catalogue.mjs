#!/usr/bin/env node
// footage-clip-catalogue — DATA. What to film, why, and what each clip unlocks.
//
// The lesson this encodes (the 2026-08-01 oracle-calibration run and the slice it
// fed): the pipeline's shortfall was COVERAGE, not method.
// Tray capacity, full-tray behaviour, termination rules, level layout and the combo
// window were invented because the one supplied video never showed them. The oracle
// measured precisely — it just measured a game whose endings nobody filmed.
//
// So the catalogue is a SHOPPING LIST, generated up front, and every unknown the
// matrix reports afterwards names the clip that would resolve it. Two hard rules:
//
//   1. ONLY the core loop is required. Every other clip is an offer. A clip nobody
//      filmed yields a NAMED UNKNOWN — never a refusal, and never a default.
//   2. Which clips apply is derived from the GENRE (the pd-game-design-knowledge MCP's
//      genre document), not hand-authored per game. `trigger` is a deterministic
//      lookup over that document's own fields.
//
// Claim families are the reference-trace's: RULE (discrete rules read off the HUD),
// FEEL (durations), GEOM (proportions), LOCK (input lockout bounds).
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

export const CLAIM_FAMILIES = ["RULE", "FEEL", "GEOM", "LOCK"];

// Filming conditions that apply to EVERY clip. Ads are the load-bearing one, and the
// harness ASKS rather than detects: an ad is third-party copyrighted creative, it
// contaminates the palette and art direction a later stage derives from these frames,
// and it generates confident claims about a DIFFERENT product. The existing
// user-validated span review is the checkpoint — an ad shows up as a span whose HUD
// anchors do not match the game's, and the user is already reviewing spans.
export const FILMING_CONDITIONS = [
  "No advertisements in any clip. An ad is someone else's copyrighted creative, it poisons the palette and art direction derived from these frames, and it produces confident claims about a different product. If one slips in, exclude that span during the Companion review — it will read as a span whose HUD does not match the game's.",
  "One screen per clip where possible, whole screen in frame, HUD included. The HUD is where every discrete rule is read.",
  "Do not cut between actions inside a clip. The interval between two actions IS the measurement; an edit destroys it.",
  "Screen recording, not a camera pointed at a phone. Reflections and hand shake cost measurable precision.",
];

// Each clip: `trigger` decides whether the genre calls for it; `detail` pastes the
// genre's own words into the instruction so the guidance is specific without anything
// per-game being authored here.
//   trigger.always              — genre-independent, always offered
//   trigger.field               — offered when that genre field carries text
//   trigger.anyField + keywords — offered when any named field matches a keyword
export const CLIP_KINDS = [
  {
    id: "core-loop",
    title: "The core loop",
    required: true,
    trigger: { always: true },
    film: "One unbroken take of the core loop on the main gameplay screen — 60 seconds minimum, two to three minutes is better. Play it normally, including the mistakes; a flawless demo hides every correction rule.",
    detail: { field: "coreLoop", prefix: "the loop to perform" },
    remedy: "film one unbroken take of the core loop",
    unlocks: [
      "core-loop-rules",
      "input-mapping",
      "input-latency-lockout",
      "animation-timing",
      "gameplay-screen-layout",
      "asset-dimensions-pivots",
    ],
    claims: ["RULE", "FEEL", "GEOM", "LOCK"],
  },
  {
    id: "loss",
    title: "A losing attempt, to its end",
    trigger: {
      anyField: ["winLose", "coreGameplayRules"],
      keywords: [
        "lose",
        "lost",
        "fail",
        "game over",
        "run out",
        "runs out",
        "expire",
        "expires",
        "no moves",
        "deadlock",
      ],
    },
    film: "A losing attempt filmed to its end. Play PAST the point of recovery instead of restarting, and keep recording through whatever the game shows when the run is over, including the buttons it offers.",
    detail: { field: "winLose", prefix: "how this genre usually ends a run" },
    remedy: "film a losing attempt to its end",
    unlocks: ["termination-rules", "screen-inventory-flow"],
    claims: ["RULE"],
  },
  {
    id: "win",
    title: "A winning attempt, through the results screen",
    trigger: {
      anyField: ["winLose", "coreGameplayRules"],
      keywords: [
        "win",
        "wins",
        "clear",
        "cleared",
        "complete",
        "completing",
        "objective",
        "objectives",
        "target score",
      ],
    },
    film: "A winning attempt filmed to its end, including the score or reward breakdown that follows and the tap that leaves it. Hold on the breakdown long enough to read every line.",
    remedy: "film a winning attempt through the results screen",
    unlocks: ["termination-rules", "screen-inventory-flow", "difficulty-economy"],
    claims: ["RULE"],
  },
  {
    id: "resource-limit",
    title: "The limiting resource, at its limit",
    trigger: {
      anyField: ["additionalRules", "winLose", "coreGameplayRules", "powerups"],
      keywords: [
        "limit",
        "limited",
        "capacity",
        "full",
        "slot",
        "slots",
        "tray",
        "shelf",
        "moves",
        "lives",
        "timer",
        "countdown",
        "remaining",
      ],
    },
    film: "The moment the game's limiting resource reaches its limit — the holding row full, the move counter at zero, the timer at zero — AND what the game does at that moment: refuse the input, offer to sell you more, or end the run. Keep recording ten seconds past it. This is the single most-invented rule in a footage-derived build.",
    detail: { field: "additionalRules", prefix: "limits this genre tends to have" },
    remedy: "film the limiting resource hitting its limit and what the game does next",
    unlocks: ["capacity-limits", "termination-rules"],
    claims: ["RULE"],
  },
  {
    id: "powerups",
    title: "Every power-up, used once",
    trigger: { field: "powerups" },
    film: "Each power-up, booster or special element used once, from the tap that spends it to the board settling afterwards — with the counter that pays for it in frame.",
    detail: { field: "powerups", prefix: "what to look for" },
    remedy: "film each power-up being used once",
    unlocks: ["powerups-boosters"],
    claims: ["RULE", "FEEL"],
  },
  {
    id: "level-transition",
    title: "The seam between two levels",
    trigger: {
      anyField: ["metagame", "levelDesign"],
      keywords: [
        "level",
        "levels",
        "progression",
        "map",
        "star",
        "stars",
        "chapter",
        "stage",
        "difficulty",
      ],
    },
    film: "The seam between two levels: the last move of one, EVERY screen in between, and the first ten seconds of the next — with the level number legible. Two consecutive levels beats two unrelated ones.",
    detail: { field: "levelDesign", prefix: "what changes between levels in this genre" },
    remedy: "film the seam between two consecutive levels",
    unlocks: ["difficulty-economy", "save-progression", "screen-inventory-flow"],
    claims: ["RULE", "GEOM"],
  },
  {
    id: "screen-tour",
    title: "A tour of every screen",
    trigger: { field: "screens" },
    film: "A slow tour of every screen and popup: open each, hold two seconds, back out. No gameplay needed. Include the pause overlay and the settings.",
    detail: { field: "screens", prefix: "the screens this genre usually has" },
    remedy: "film a tour of every screen and popup",
    unlocks: ["screen-inventory-flow", "safe-areas-orientation"],
    claims: ["GEOM"],
  },
  {
    id: "first-run",
    title: "A fresh install's first launch",
    trigger: { always: true },
    film: "A fresh install's first launch in one take: the app icon, the splash, any tutorial, through to the first playable moment. This is the only clip that cannot be re-filmed later on the same device.",
    remedy: "film a fresh install's first launch through the tutorial",
    unlocks: ["tutorial-first-run", "screen-inventory-flow"],
    claims: ["GEOM", "RULE"],
  },
  // ── the animation shots (2026-08-16) ──────────────────────────────────────
  // WHAT WAS NEVER EXPLICITLY ASKED FOR, and the defect it produced. `win` above says "including
  // the score or reward breakdown that follows and the tap that leaves it" — it films the RESULT
  // and stops. Nothing on this list ever asked for the MOTION: how a screen arrives, how a reward
  // travels, where it lands. So the win screen was built from a feature checklist, its confetti
  // falls downward where the reference's flies bottom-to-top, and its coin reward sits on a screen
  // the reference does not put one on at all — the coins materialise on HOME and fly to the counter,
  // which is a shot nobody was ever told to take.
  //
  // BOTH ARE OFFERS, per rule 1. Neither is required, and a project that films neither gets named
  // unknowns with these remedies rather than a refusal. They unlock the EXISTING `animation-timing`
  // and `screen-inventory-flow` dimensions rather than new ones, deliberately: the capability
  // matrix is the 2D-calibrated table every project already carries, and widening it adds a row to
  // every one of them. That is the larger, separate change; this layer only has to make the
  // director film the right thing, and it has to be right BEFORE they film — footage not shot is
  // permanent.
  {
    id: "screen-transitions",
    title: "How each screen arrives and leaves",
    trigger: { field: "screens" },
    film: "Move BETWEEN screens slowly and film the motion, not the destination: open a popup and watch it arrive, close it and watch it go, leave a level and watch the next screen come in. Every transition, both directions, uncut. A screen tour that only holds still on each screen records what they look like and nothing about how they behave — and a popup that scales up from the button that opened it and one that fades in are the same two screenshots.",
    detail: { field: "screens", prefix: "the screens this genre usually has" },
    remedy: "film every screen and popup arriving and leaving, both directions, uncut",
    unlocks: ["animation-timing", "screen-inventory-flow"],
    claims: ["FEEL", "GEOM"],
  },
  {
    id: "reward-animation",
    title: "A reward, from where it is granted to where it lands",
    trigger: {
      anyField: ["metagame", "additionalRules", "winLose", "coreGameplayRules"],
      keywords: [
        "coin",
        "coins",
        "currency",
        "reward",
        "rewards",
        "star",
        "stars",
        "gem",
        "gems",
        "score",
        "prize",
        "chest",
        "collect",
      ],
    },
    film: "Follow one reward all the way through, ACROSS the screen change, without cutting: the moment it is granted, whatever the game draws while it travels, and the counter it finally lands in. Where the reward appears is a design decision you cannot recover afterwards — this project's reference grants the coins on the HOME screen after the win screen has gone, and flies them to the counter with easing; the build put a coin readout on the win screen instead, which is a different game's flow. Hold on the counter until the number stops moving.",
    detail: { field: "metagame", prefix: "what this genre tends to reward with" },
    remedy:
      "film one reward from the moment it is granted, across the screen change, to the counter it lands in",
    unlocks: ["animation-timing", "screen-inventory-flow", "difficulty-economy"],
    claims: ["FEEL", "GEOM", "RULE"],
  },
  {
    id: "idle",
    title: "Thirty seconds of deliberate idling",
    trigger: {
      anyField: ["additionalRules", "coreGameplayRules", "coreLoop"],
      keywords: [
        "combo",
        "streak",
        "window",
        "consecutive",
        "chain",
        "shrinking",
        "timer",
        "bonus",
      ],
    },
    film: "One take where you deliberately do NOTHING for thirty seconds mid-level, then act again. A timed window — combo, streak, bonus multiplier — is only measurable by letting it lapse on camera. In the calibration run the player never idled, so the combo window was attributed to the wrong state variable entirely.",
    remedy: "film thirty seconds of deliberate idling mid-level, then one more action",
    unlocks: ["timed-windows"],
    claims: ["RULE", "FEEL"],
  },
];

// ── the dimension-keyed shot set (gap-log G7) ────────────────────────────────
// The shot list above is derived from the GENRE, and the genre taxonomy has no
// projectile / artillery / destruction node at all (G3): this project resolved to
// `casual/puzzle/other-puzzle` and got eight flat-board shots for a 3D physics game.
// These are keyed on the recorded DIMENSION instead, merged after the genre set, so
// every 3D title gets them whatever genre it resolves to — cheaper than the taxonomy
// fix and independent of it. It has to be right BEFORE the director films: footage
// not shot is permanent, and re-filming costs a session.
//
// The claim vocabulary is here too. `asset-dimensions-pivots` is a 2D claim — a pivot
// is a 2D concept — and its 3D analogue is model scale, origin and bounding box.
// These dimension ids are CATALOGUE-OWNED deliberately: capability-matrix.mjs's
// DIMENSIONS is the 2D-calibrated matrix every existing project already carries, and
// widening it adds rows to every 2D project's matrix. That is the larger, separate
// change; this layer only has to make the DIRECTOR ask for the right footage.
export const RECORDED_DIMENSIONS = ["2d", "2.5d", "3d"];
export const CAMERA_REGIMES = ["static", "dynamic", "unknown"];

// "2d" — and an unstated dimension — is the historical path, and stays byte-identical.
export const is3d = (dimension) => String(dimension ?? "2d").toLowerCase() !== "2d";

export const DIMENSION_CLIP_KINDS = [
  {
    id: "camera-behaviour",
    title: "The camera, and whether it moves at all",
    film: "Film the camera doing its job: how it follows the actor, what it cuts to on impact, how it reframes afterwards, and how wide it sees. In 3D the camera is a MECHANIC, not a viewport, and its motion contaminates every physics measurement taken off the same frames — a pan and a moving object are the same pixels. IF THE CAMERA NEVER MOVES, say so and film one level end to end without touching it: that IS the whole shot, and it is worth as much as any pan, because a static camera decides which checks can run at all rather than merely making them harder.",
    remedy:
      "film how the camera follows, cuts and reframes — or, if it never moves, film one level without touching it and say so",
    unlocks: ["camera-model"],
    claims: ["GEOM", "FEEL"],
  },
  {
    id: "aim-and-input",
    title: "The aiming affordance, or the proof there is none",
    film: 'Film the moment of input close and slow — the drag, tap or swipe that fires, plus whatever the game draws around it: arc preview, power meter, angle readout, reticle. If NONE of those exist, film the frames that prove it. This project is the cautionary tale: the store copy promised "angle, power and timing" and the footage showed a fixed cannon, a tap, and a ball travelling straight up — no aiming at all. Only a densely-sampled clip of the input moment settles which of those two games you are building, and the difference is the whole control scheme.',
    remedy:
      "film the input moment densely — the aiming affordance if one exists, or the frames proving there is none",
    unlocks: ["aim-affordance"],
    claims: ["RULE", "GEOM", "LOCK"],
  },
  {
    id: "destruction-aftermath",
    title: "One impact, held through the debris settling",
    film: "Fire one shot and DO NOT CUT: hold on the impact until every piece has stopped moving. What you are filming is whether damage chains from piece to piece, whether a structure collapses under its own weight after the hit, and whether debris persists, sinks or despawns — and how long each takes. The settling is the measurement; an edit at the moment of impact destroys it exactly as an edit between two actions destroys an interval.",
    remedy: "film one impact and hold on it, uncut, until the debris has fully settled",
    unlocks: ["destruction-behaviour"],
    claims: ["RULE", "FEEL"],
  },
  {
    id: "scale-reference",
    title: "Something that says how big things are",
    film: "One shot with the actor, the projectile and the target in frame together, beside anything of a known size if the game offers one. Be clear about what this buys: ABSOLUTE world scale is not recoverable from monocular video at any length or quality, so this shot constrains RELATIVE size only — and it is the only thing that constrains it at all. Under a static camera there is zero parallax and even relative depth is weak, so the scale will have to be DECLARED and carried as [assumed], with the consequence written beside it.",
    remedy:
      "film the actor, projectile and target together in one frame — relative scale only; an absolute scale must be declared and tagged [assumed]",
    unlocks: ["model-scale-origin"],
    claims: ["GEOM"],
  },
  {
    id: "slow-motion-replay",
    title: "A big hit, and whatever the game does to celebrate it",
    film: "Film a large or level-ending hit through to the moment control returns: slow motion, a replay cut, a hit-confirm freeze, a camera push — or nothing at all. Whether the game punctuates its best moment sets both the feel budget and an input lockout, and with no clip of it both get invented.",
    remedy: "film a big hit through to the moment control returns",
    unlocks: ["impact-feedback"],
    claims: ["FEEL", "LOCK"],
  },
  {
    id: "orbit-or-pan",
    title: "One slow move around a structure",
    // The ONLY shot here that a project can be unable to film. Suppressed under a
    // static camera and reported as observability, never as a shot request.
    needsCameraMotion: true,
    unobtainable:
      "this game's camera never moves, so there is no orbit or pan to film — the shot does not exist at any length or quality of recording. That makes every viewpoint beyond the single fixed one an OBSERVABILITY limit, not a coverage gap the director can close: the two honest routes are research with a cited source, or an [assumed] declaration with its consequence written beside it. Do not put this on a shot list.",
    film: "Move the camera slowly around one structure before firing — orbit, pan or strafe, as far around as the game allows. One viewpoint yields one silhouette; the second viewpoint is what turns a silhouette into a shape, and every downstream per-object view-coverage check takes its input from here.",
    remedy: "film one slow orbit, pan or strafe around a structure",
    unlocks: ["view-coverage"],
    claims: ["GEOM"],
  },
  {
    id: "lighting-and-shading",
    title: "Objects moving and tumbling under the light",
    // NOT `needsCameraMotion`. The camera may be nailed down: what has to move is the GEOMETRY.
    // That makes this shot obtainable on a static-camera project, unlike `orbit-or-pan`, and it
    // is the only shot that can settle real-time versus baked at all.
    film: "Film pieces MOVING under the light: a stack tipping, a piece tumbling end over end, a block sliding across the ground — held long enough that one object presents several different faces to the camera. What this settles, and nothing else can: whether a face's brightness CHANGES as it turns (real-time shading) or is painted on and rides along with it (baked). A still cannot tell those apart — a painted shadow and a cast one are the same pixels in one frame. Keep the shot uncut, keep one object's own faces in frame together, and include the moment a piece comes to rest ON another one: contact darkening that moves with the geometry is the cheapest evidence that the light is being computed rather than drawn.",
    remedy:
      "film pieces tumbling and settling under the light, uncut, with one object's several faces in frame — a still cannot tell a cast shadow from a painted one",
    unlocks: ["shading-model", "shading-dynamics"],
    claims: ["GEOM", "FEEL"],
  },
  {
    id: "material-variety",
    title: "Each material, broken",
    film: "Film glass, wood, stone and metal — or whatever this game's materials are — each taking a hit, one per material, in the same shot if a level offers them together. Materials that shatter, splinter, crack and dent differently drive per-material physics, per-material destruction VFX and the audio built later; from one material you get one guess repeated for all of them.",
    remedy: "film each material taking a hit, one per material",
    unlocks: ["material-physics"],
    claims: ["RULE", "FEEL", "GEOM"],
  },
];

// The 3D shots THIS project can actually film, and the ones it cannot. A shot that
// needs the camera to move is unobtainable under a static camera — an observability
// limit, not a coverage gap — so it must never be emitted as an actionable shot.
export function dimensionClips({ dimension = "2d", cameraRegime = "unknown" } = {}) {
  if (!is3d(dimension)) return { clips: [], unobtainable: [] };
  const clips = [];
  const unobtainable = [];
  for (const c of DIMENSION_CLIP_KINDS)
    (c.needsCameraMotion && cameraRegime === "static" ? unobtainable : clips).push(c);
  return { clips, unobtainable };
}

export const DIMENSION_CLIP_IDS = DIMENSION_CLIP_KINDS.map((c) => c.id);
export const CLIP_IDS = [...CLIP_KINDS, ...DIMENSION_CLIP_KINDS].map((c) => c.id);
const BY_CLIP_ID = new Map([...CLIP_KINDS, ...DIMENSION_CLIP_KINDS].map((c) => [c.id, c]));
export const clipById = (id) => BY_CLIP_ID.get(id) ?? null;

// Dimensions no clip can resolve. Kind is the honest channel, not a euphemism:
//   ask          — a human states it; nothing in the footage decides it
//   out-of-scope — excluded from this lane by decision; NOT a footage gap
//   design       — a decision the normal pipeline makes, not a fact to recover
//   unobservable — no footage at ANY length or quality settles it. This is E2's THIRD
//                  limit kind, and it is not a stronger `ask`: an unobservable
//                  dimension must never enter the absence list as a shot request,
//                  because there IS no shot. Two honest routes only — `research` with
//                  a cited source, or `[assumed]` with the consequence written beside it.
const NON_FOOTAGE_REMEDIES = {
  "source-version-identity": [
    "ask",
    "ask the user which build the video shows — a store lookup returns the LIVE version, which is not the footage's version",
  ],
  "legal-authorization": [
    "ask",
    "ask the user to state their legal posture in their own words, and record it verbatim",
  ],
  "target-device-class": [
    "ask",
    "ask the user to name the target device class and performance budget — the harness must not infer one",
  ],
  "footage-ad-free": [
    "ask",
    "ask the user to confirm the supplied footage contains no advertisements, and record their answer as a DECLARATION; exclude any span whose HUD does not match the game's",
  ],
  "offline-network": [
    "design",
    "not observable from footage — decide offline/network behaviour in the technical design",
  ],
  "ads-iap-sdk": [
    "design",
    "not resolvable from footage — this lane asks for ad-free footage on purpose; decide monetization in the GDD",
  ],
  "platform-physics-timing": [
    "design",
    "a target-platform decision, not a footage gap — settle it with the engine and target list",
  ],
  audio: [
    "out-of-scope",
    "out of scope for this lane by decision — an audio-onset channel is not built; do not treat this as a missing clip",
  ],
  localization: ["out-of-scope", "out of scope for this lane by decision"],
  accessibility: ["out-of-scope", "out of scope for this lane by decision"],
  "privacy-analytics": ["out-of-scope", "out of scope for this lane by decision"],
  // ── the two questions intake must ask (2026-08-11). Neither is inferable from the
  // footage, and both change what the run can honestly produce.
  "reference-dimension": [
    "ask",
    "ask the user whether the reference is 2D or 3D — this route is validated for 2D only, and a 2.5D/3D answer is refused at the intake stamp with the reason and a pointer to the analysis",
  ],
  "footage-obtainable": [
    "ask",
    "ask the user, AT INTAKE, whether further footage can be obtained at all — if it cannot, every coverage-limited gap is permanent and the absence list is a dead letter rather than a shot list. Discovering this at the absence list wastes the whole run generating a shopping list nobody can fill",
  ],
  // ── the two fidelity postures (2026-09-13). A director's decision the footage cannot supply.
  "art-fidelity-posture": [
    "ask",
    "ask the director how close the ART should copy the reference — copy / inspired / original. It decides what 'matches the reference' means for every art check, and the footage cannot answer it",
  ],
  "layout-fidelity-posture": [
    "ask",
    "ask the director how close the LAYOUT should copy the reference — exact / proportional / loose. It decides whether a layout constant is a target or a starting point, and the footage cannot answer it",
  ],
};

// dimension id -> [clip ids], derived from the catalogue so the mapping has ONE home.
// The two sets are indexed SEPARATELY and the 3D one is consulted only when the
// recorded dimension calls for it — otherwise a 3D shot would append itself to a 2D
// project's remedy text for a shared dimension, and 2D output must not move at all.
const indexByDimension = (kinds) => {
  const m = new Map();
  for (const clip of kinds)
    for (const dim of clip.unlocks) {
      if (!m.has(dim)) m.set(dim, []);
      m.get(dim).push(clip.id);
    }
  return m;
};
const CLIPS_BY_DIMENSION = indexByDimension(CLIP_KINDS);
const CLIPS_BY_DIMENSION_3D = indexByDimension(DIMENSION_CLIP_KINDS);

// A dimension the 2D catalogue does not index AT ALL is 3D-owned by construction, and its remedy
// is its 3D shot whatever the recorded context says: `unmapped` on a dimension that has a shot is
// the "no remedy recorded" hole this function exists to close, and a capability row can now be
// emitted because an observation was filed against it rather than because the context was stamped.
// The guard the original comment protects is unchanged — a 3D shot still appends to a SHARED
// dimension only on a 3D route, so 2D output does not move.
export const clipsForDimension = (dimensionId, ctx = {}) => {
  const two = CLIPS_BY_DIMENSION.get(dimensionId) ?? [];
  const three = CLIPS_BY_DIMENSION_3D.get(dimensionId) ?? [];
  if (!two.length) return [...three];
  return [...two, ...(is3d(ctx.dimension) ? three : [])];
};

const unobtainableUnder = (clipId, ctx) =>
  clipById(clipId)?.needsCameraMotion === true && ctx.cameraRegime === "static";

// The remedy for one capability dimension. Every dimension has one — that is the
// point: a gap report that names no remedy is a complaint. An id with no entry
// anywhere returns kind `unmapped` rather than null, so the omission is visible in
// the matrix instead of silently reading as "nothing to do".
// `ctx.footageObtainable === false` DEGRADES every clip remedy to
// `no-further-footage-possible`. The whole "the absence list is a shot list" machinery
// assumes somebody can go and film the missing clip; with no source access that
// assumption fails and every coverage-limited gap is permanent. Saying so in the
// remedy — rather than printing a shot list nobody can shoot — is the honest form.
export function remedyFor(dimensionId, ctx = {}) {
  const candidates = clipsForDimension(dimensionId, ctx);
  const clips = candidates.filter((id) => !unobtainableUnder(id, ctx));
  // Every shot that would have closed this one is unobtainable on this project (the
  // static-camera case). That is an OBSERVABILITY limit — there is no shot — so the
  // remedy must say so rather than name a clip nobody can film.
  if (!clips.length && candidates.length)
    return {
      kind: "observability",
      clips: [],
      text: candidates.map((id) => clipById(id).unobtainable).join(" "),
    };
  if (clips.length) {
    const text = clips.map((id) => clipById(id).remedy).join("; or ");
    if (ctx.footageObtainable === false)
      return {
        kind: "no-further-footage-possible",
        clips,
        text: `NO FURTHER FOOTAGE IS OBTAINABLE — this gap is permanent. It would have been closed by: ${text}. The remaining routes are research with a cited source, or an [assumed] declaration with its consequence written beside it; neither is a measurement.`,
      };
    return { kind: "clip", clips, text };
  }
  const hit = NON_FOOTAGE_REMEDIES[dimensionId];
  if (hit) return { kind: hit[0], clips: [], text: hit[1] };
  return {
    kind: "unmapped",
    clips: [],
    text: `no remedy recorded for "${dimensionId}" — add one to footage-clip-catalogue.mjs`,
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  console.log(
    JSON.stringify(
      {
        clips: CLIP_KINDS,
        dimensionClips: DIMENSION_CLIP_KINDS,
        filmingConditions: FILMING_CONDITIONS,
      },
      null,
      2,
    ),
  );
