import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DIMENSION_IDS } from "./capability-matrix.mjs";
import {
  CAMERA_REGIMES,
  CLAIM_FAMILIES,
  CLIP_IDS,
  CLIP_KINDS,
  clipsForDimension,
  DIMENSION_CLIP_IDS,
  DIMENSION_CLIP_KINDS,
  FILMING_CONDITIONS,
  is3d,
  RECORDED_DIMENSIONS,
  remedyFor,
} from "./footage-clip-catalogue.mjs";
import {
  ClipPlanError,
  captureGuidance,
  clipApplies,
  coverageFromClips,
  deriveClipPlan,
  parseGenreDoc,
} from "./footage-clips.mjs";

// Synthetic genre documents in the bullet shape pd-gdk's get_genre_details returns, written
// for this test (the design knowledge itself is pd-gdk's and does not ship here). Trimmed to the
// fields the triggers read; the bullet SHAPE is the contract this parser depends on.
const MAHJONG_DOC = `# Tile Pairs (synthetic)

- **Description** - A layered pile of picture tiles that the player takes apart two at a time.
- **Core gameplay rules** - Two tiles with the same picture can be taken off when both are uncovered. A tile counts as uncovered when nothing rests on top of it and its left or right edge is open.
- **Core loop** - Look over the pile for uncovered tiles -> Spot two with the same picture -> Tap the first one (it lights up) -> Tap its uncovered twin -> Both slide away -> Tiles underneath open up -> Keep going until the pile is gone or no pair is left.
- **Win/lose conditions** - Clear every tile to win. You lose when no two uncovered tiles share a picture, or when the clock expires in a timed round.
- **Additional rules** - A full set holds a fixed number of tiles. Quick pairs earn a streak bonus inside a shrinking countdown; leftover seconds add to the final score.
- **Common player input** - Tap or click uncovered tiles. The first tap picks a tile, a tap on its twin takes the pair.
- **Screens and popups, and common flow** - Pile view with a score bar. Pause and Hint buttons along the bottom. A pause panel. A results panel with a Play Again button.
- **Power-ups/Boosters and other special elements** - Hint flashes one pair that can be taken. Shuffle reorders the remaining pictures when no pair is left.
- **Metagame** - A run of levels whose pile shapes grow taller over time. A puzzle of the day.
- **Level design/balance** - The pile shape sets the difficulty. Early levels stack two layers, later levels stack many more.`;

const MATCH3_DOC = `# Gem Swap (synthetic)

- **Core gameplay rules** - A swap is legal only between neighbouring gems, and only when it lines up three or more alike.
- **Core loop** - Study the grid -> Swap two neighbouring gems -> Lined-up gems vanish and new ones drop in -> Drops can line up more gems -> Score points toward the goal -> Repeat.
- **Win/lose conditions** - Each level sets a goal such as a score, a set of cleared blocks or gathered items, within a limited number of moves; running out of moves first means a lost level.
- **Additional rules** - Lining up four or more gems leaves a special gem behind; frozen cells need several hits before they break.
- **Screens and popups, and common flow** - A level map, a level intro panel, the play grid and a results panel with a star score.
- **Power-ups/Boosters and other special elements** - Special gems that blast an area or a whole row.
- **Metagame** - A map of levels, star scores, a booster shop and a lives counter.
- **Level design/balance** - Gem drops are tuned so every level can be beaten but stays tight.`;

const planFor = (doc, supplied = []) =>
  deriveClipPlan({ genreId: "casual/puzzle/x", genreDoc: doc, supplied });

test("the parser reads a synthetic genre doc", () => {
  // The docs are written for this test (the GDK text is pd-gdk's and no longer ships here); they keep
  // the bullet shape and fire the triggers the former verbatim excerpts fired.
  for (const verbatim of [
    /Players select two matching free tiles/,
    /Only adjacent tiles may be swapped/,
  ])
    assert.ok(!verbatim.test(MAHJONG_DOC + MATCH3_DOC), `still verbatim GDK text: ${verbatim}`);
  assert.deepEqual(Object.keys(parseGenreDoc(MAHJONG_DOC)), [
    "description",
    "coreGameplayRules",
    "coreLoop",
    "winLose",
    "additionalRules",
    "input",
    "screens",
    "powerups",
    "metagame",
    "levelDesign",
  ]);
  assert.deepEqual(Object.keys(parseGenreDoc(MATCH3_DOC)), [
    "coreGameplayRules",
    "coreLoop",
    "winLose",
    "additionalRules",
    "screens",
    "powerups",
    "metagame",
    "levelDesign",
  ]);
  const common = ["core-loop", "loss", "win", "resource-limit", "powerups", "level-transition"];
  const tail = ["screen-tour", "first-run", "screen-transitions", "reward-animation"];
  assert.deepEqual(
    planFor(MAHJONG_DOC).clips.map((c) => c.id),
    [...common, ...tail, "idle"],
  );
  assert.deepEqual(
    planFor(MATCH3_DOC).clips.map((c) => c.id),
    [...common, ...tail],
  );
});

test("the MCP genre document parses into the fields the triggers read", () => {
  const f = parseGenreDoc(MAHJONG_DOC);
  assert.match(f.coreLoop, /Look over the pile for uncovered tiles/);
  assert.match(f.winLose, /You lose when no two uncovered tiles share a picture/);
  assert.match(f.powerups, /Hint flashes one pair/);
  assert.match(f.additionalRules, /shrinking countdown/);
  assert.equal(Object.keys(f).length, 10);
  // An unrecognised label is kept under a slug, never silently dropped.
  const extra = parseGenreDoc("- **Brand New Field** - something the KB added later");
  assert.equal(extra.brandnewfield, "something the KB added later");
});

test("the core loop is the ONLY required clip — every other clip is an offer", () => {
  const required = CLIP_KINDS.filter((c) => c.required === true);
  assert.deepEqual(
    required.map((c) => c.id),
    ["core-loop"],
  );
  for (const doc of [MAHJONG_DOC, MATCH3_DOC, ""])
    assert.equal(planFor(doc).clips.filter((c) => c.required).length, 1);
});

test("the clip list is DERIVED from the genre — mahjong and match-3, no per-game authoring", () => {
  const mahjong = planFor(MAHJONG_DOC).clips.map((c) => c.id);
  for (const id of [
    "core-loop",
    "loss",
    "win",
    "resource-limit",
    "powerups",
    "level-transition",
    "screen-tour",
    "idle",
  ])
    assert.ok(mahjong.includes(id), `mahjong should call for the ${id} clip`);
  const m3 = planFor(MATCH3_DOC).clips.map((c) => c.id);
  for (const id of [
    "core-loop",
    "loss",
    "win",
    "resource-limit",
    "powerups",
    "level-transition",
    "screen-tour",
  ])
    assert.ok(m3.includes(id), `match-3 should call for the ${id} clip`);
  // The genre's own words land in the instruction — specificity with nothing hardcoded.
  const detail = planFor(MAHJONG_DOC).clips.find((c) => c.id === "core-loop").detail;
  assert.match(detail.text, /Tap its uncovered twin/);
});

test("a genre with no power-ups and no levels is not asked for those clips", () => {
  const bare = deriveClipPlan({
    fields: { coreLoop: "Tap the thing -> it moves -> repeat.", input: "Tap." },
  });
  const ids = bare.clips.map((c) => c.id);
  assert.deepEqual(ids, ["core-loop", "first-run"]);
  assert.ok(!ids.includes("powerups"));
  assert.ok(!ids.includes("level-transition"));
});

test("no genre document DEGRADES to the genre-independent clips and says so", () => {
  const plan = deriveClipPlan({});
  assert.equal(plan.genreFieldsRead, 0);
  assert.match(plan.genreLookup, /^absent/);
  assert.deepEqual(
    plan.clips.map((c) => c.id),
    ["core-loop", "first-run"],
  );
  assert.match(captureGuidance(plan), /\[!\] absent/);
});

test("clipApplies is a deterministic lookup over the genre's own fields", () => {
  const loss = CLIP_KINDS.find((c) => c.id === "loss");
  assert.equal(clipApplies(loss, { winLose: "Lose when no matching pairs exist." }), true);
  assert.equal(clipApplies(loss, { winLose: "The board is endless; play forever." }), false);
  assert.equal(clipApplies(loss, {}), false);
  // A keyword must match as a WORD, not a substring — "moveset" is not "moves".
  const limit = CLIP_KINDS.find((c) => c.id === "resource-limit");
  assert.equal(clipApplies(limit, { additionalRules: "A rich moveset of animations." }), false);
});

test("a typo'd supplied clip id THROWS — it must never read as supplied", () => {
  assert.throws(() => planFor(MAHJONG_DOC, ["loss-clip"]), ClipPlanError);
  assert.throws(() => coverageFromClips(["nope"]), ClipPlanError);
});

test("with ONLY the core-loop clip, every gap is named AND carries its remedy", () => {
  const plan = planFor(MAHJONG_DOC, ["core-loop"]);
  assert.deepEqual(plan.supplied, ["core-loop"]);
  assert.ok(plan.gaps.length > 0);
  for (const g of plan.gaps) {
    assert.ok(g.text && g.text.length > 10, `${g.dimension} has no remedy text`);
    assert.notEqual(g.kind, "unmapped");
  }
  const term = plan.gaps.find((g) => g.dimension === "termination-rules");
  assert.match(term.text, /losing attempt/);
  assert.ok(term.clips.includes("loss"));
  // ...and the dimensions the supplied clip covers are NOT listed as gaps.
  for (const dim of coverageFromClips(["core-loop"]))
    assert.ok(!plan.gaps.some((g) => g.dimension === dim));
});

test("the capture guidance states the conditions, the one required clip, and the offers", () => {
  const g = captureGuidance(planFor(MAHJONG_DOC));
  assert.match(g, /Before you film/);
  assert.match(g, /No advertisements in any clip/);
  assert.match(g, /REQUIRED — there is no intake without this one/);
  assert.match(g, /OPTIONAL — each one removes a guess/);
  assert.match(g.replace(/\s+/g, " "), /never filled in with a plausible default/);
  assert.match(g, /\[core-loop\]/);
  assert.match(g, /Unlocks: /);
  assert.match(captureGuidance(planFor(MAHJONG_DOC, ["core-loop"])), /STILL UNRESOLVED/);
});

test("every clip unlocks REAL capability dimensions, and every dimension has a remedy", () => {
  for (const clip of CLIP_KINDS)
    for (const dim of clip.unlocks)
      assert.ok(DIMENSION_IDS.includes(dim), `${clip.id} unlocks unknown dimension ${dim}`);
  for (const id of DIMENSION_IDS) {
    const r = remedyFor(id);
    assert.notEqual(r.kind, "unmapped", `dimension ${id} has no remedy`);
    assert.ok(r.text.length > 10);
  }
  assert.equal(new Set(CLIP_IDS).size, CLIP_IDS.length);
  assert.ok(FILMING_CONDITIONS.length >= 3);
});

test("a footage remedy names its clips; a non-footage one names the honest channel", () => {
  assert.deepEqual(clipsForDimension("capacity-limits"), ["resource-limit"]);
  assert.equal(remedyFor("capacity-limits").kind, "clip");
  assert.equal(remedyFor("legal-authorization").kind, "ask");
  assert.equal(remedyFor("audio").kind, "out-of-scope");
  assert.match(remedyFor("audio").text, /do not treat this as a missing clip/);
  assert.equal(remedyFor("ads-iap-sdk").kind, "design");
  assert.match(remedyFor("footage-ad-free").text, /DECLARATION/);
});

// ── no further footage (2026-08-11) ─────────────────────────────────────────
// With no source access the absence list is a dead letter rather than a shot list,
// and the remedies must say so instead of printing shots nobody can take.

test("with no further footage obtainable, the plan's gaps say the gap is PERMANENT", () => {
  const p = deriveClipPlan({ fields: {}, footageObtainable: false });
  assert.equal(p.context.footageObtainable, false);
  const g = p.gaps.find((x) => x.dimension === "core-loop-rules");
  assert.equal(g.kind, "no-further-footage-possible");
  assert.match(g.text, /this gap is permanent/i);
});

// ── the dimension-keyed shot set (gap-log G7) ───────────────────────────────
// The genre resolved this 3D physics game to `other-puzzle` and asked for eight
// flat-board shots. These shots are keyed on the DIMENSION instead, so they arrive
// whatever the genre — and they must arrive before the director films, because
// footage not shot is permanent.

const THREE_D = { dimension: "3d", cameraRegime: "dynamic" };

test("2D is untouched — the default and an explicit 2d produce the SAME plan", () => {
  const now = () => "t";
  const before = deriveClipPlan({ genreDoc: MAHJONG_DOC, now });
  const explicit = deriveClipPlan({ genreDoc: MAHJONG_DOC, dimension: "2d", now });
  // Same clips, same gaps, same remedy TEXT — a 3D shot must never append itself to a
  // 2D project's remedy for a shared capability dimension.
  assert.deepEqual(before.clips, explicit.clips);
  assert.deepEqual(before.gaps, explicit.gaps);
  assert.deepEqual(before.unobtainableShots, []);
  assert.deepEqual(before.context, {});
  for (const id of DIMENSION_CLIP_IDS)
    assert.ok(!before.clips.some((c) => c.id === id), `${id} must not reach a 2D plan`);
  assert.doesNotMatch(captureGuidance(before), /3D SHOTS INCLUDED/);
  assert.doesNotMatch(captureGuidance(before), /NOT FILMABLE/);
  // ...and every genre-derived remedy is byte-identical to the pre-3D catalogue.
  assert.equal(
    remedyFor("asset-dimensions-pivots").text,
    "film one unbroken take of the core loop",
  );
  assert.deepEqual(clipsForDimension("capacity-limits"), ["resource-limit"]);
});

test("a 3D plan adds the eight shots no genre asks for, on top of the genre's own", () => {
  const plan = deriveClipPlan({ genreDoc: MAHJONG_DOC, ...THREE_D });
  const ids = plan.clips.map((c) => c.id);
  for (const id of [
    "camera-behaviour",
    "aim-and-input",
    "destruction-aftermath",
    "scale-reference",
    "slow-motion-replay",
    "orbit-or-pan",
    "material-variety",
    "lighting-and-shading",
  ])
    assert.ok(ids.includes(id), `a 3D plan should call for the ${id} shot`);
  // The genre-derived shots are still there, and the core loop is still the only one required.
  assert.ok(ids.includes("core-loop"));
  assert.equal(plan.clips.filter((c) => c.required).length, 1);
  assert.equal(plan.context.dimension, "3d");
  assert.match(captureGuidance(plan), /3D SHOTS INCLUDED/);
});

test("the 3D shots carry the reasoning the director needs, not just a label", () => {
  const by = (id) => DIMENSION_CLIP_KINDS.find((c) => c.id === id);
  // The camera is a mechanic, and the static case is worth filming and SAYING.
  assert.match(by("camera-behaviour").film, /IF THE CAMERA NEVER MOVES/);
  // The cautionary tale: the store copy promised aiming, the footage refuted it.
  assert.match(by("aim-and-input").film, /angle, power and timing/);
  assert.match(by("aim-and-input").film, /no aiming at all/);
  // Absolute scale is unrecoverable from monocular video; this shot buys RELATIVE only.
  assert.match(by("scale-reference").film, /ABSOLUTE world scale is not recoverable/);
  assert.match(by("scale-reference").film, /\[assumed\]/);
  assert.match(by("destruction-aftermath").film, /DO NOT CUT/);
  for (const c of DIMENSION_CLIP_KINDS) {
    assert.ok(c.title && c.film.length > 120, `${c.id} needs a real instruction`);
    assert.ok(c.remedy && c.unlocks.length && c.claims.length, `${c.id} is under-specified`);
    for (const k of c.claims) assert.ok(CLAIM_FAMILIES.includes(k), `${c.id}: bad claim ${k}`);
  }
  // The 3D claim vocabulary the sprite vocabulary has no word for.
  const unlocks = DIMENSION_CLIP_KINDS.flatMap((c) => c.unlocks);
  for (const d of ["model-scale-origin", "camera-model", "material-physics"])
    assert.ok(unlocks.includes(d), `the 3D claim kind ${d} is unlocked by nothing`);
});

test("a static camera makes orbit-or-pan an OBSERVABILITY limit, not a shot", () => {
  const plan = deriveClipPlan({ genreDoc: MAHJONG_DOC, dimension: "3d", cameraRegime: "static" });
  assert.ok(
    !plan.clips.some((c) => c.id === "orbit-or-pan"),
    "a shot nobody can take must not be offered as a shot",
  );
  assert.deepEqual(
    plan.unobtainableShots.map((s) => s.id),
    ["orbit-or-pan"],
  );
  assert.equal(plan.unobtainableShots[0].limitKind, "observability");
  // The dimension it would have unlocked is still a NAMED gap — permanently open.
  const g = plan.gaps.find((x) => x.dimension === "view-coverage");
  assert.equal(g.kind, "observability");
  assert.deepEqual(g.clips, []);
  assert.match(g.text, /camera never moves/);
  assert.match(captureGuidance(plan), /NOT FILMABLE ON THIS PROJECT/);
  // The other seven 3D shots are unaffected by the camera regime. "lighting-and-shading" is
  // among them ON PURPOSE: what has to move for it is the GEOMETRY, not the camera, so it is
  // filmable on a static-camera project and is the only shot that can settle real-time vs baked.
  assert.equal(plan.clips.filter((c) => DIMENSION_CLIP_IDS.includes(c.id)).length, 7);
  assert.ok(plan.clips.some((c) => c.id === "lighting-and-shading"));
  // A dynamic (or unstated) camera keeps it as an ordinary offer.
  const moving = deriveClipPlan({ genreDoc: MAHJONG_DOC, ...THREE_D });
  assert.ok(moving.clips.some((c) => c.id === "orbit-or-pan"));
  assert.deepEqual(moving.unobtainableShots, []);
  assert.equal(moving.gaps.find((x) => x.dimension === "view-coverage").kind, "clip");
});

test("a 3D shot is supplyable, and supplying it closes its dimension", () => {
  const plan = deriveClipPlan({
    genreDoc: MAHJONG_DOC,
    ...THREE_D,
    supplied: ["core-loop", "camera-behaviour"],
  });
  assert.ok(plan.resolvedDimensions.includes("camera-model"));
  assert.ok(!plan.gaps.some((g) => g.dimension === "camera-model"));
  assert.ok(plan.gaps.some((g) => g.dimension === "aim-affordance"));
  assert.equal(coverageFromClips(["camera-behaviour"])[0], "camera-model");
});

test("an unknown dimension or camera regime THROWS — it must never read as 2D", () => {
  assert.throws(() => deriveClipPlan({ dimension: "3-d" }), ClipPlanError);
  assert.throws(() => deriveClipPlan({ dimension: "3D" }), ClipPlanError);
  assert.throws(() => deriveClipPlan({ cameraRegime: "fixed" }), ClipPlanError);
  assert.deepEqual(RECORDED_DIMENSIONS, ["2d", "2.5d", "3d"]);
  assert.deepEqual(CAMERA_REGIMES, ["static", "dynamic", "unknown"]);
  assert.equal(is3d(undefined), false);
  assert.equal(is3d("2d"), false);
  assert.equal(is3d("2.5d"), true);
});

// ── the CLI's own contract (gap-log G8) ──────────────────────────────────────
// `footage-clips.mjs --help` used to run with NO arguments and print the degraded
// unknown-genre brief: a real-looking shot list built from no genre at all. Silent
// fall-through to a plausible wrong answer is the failure shape this path refuses.

const CLI = join(dirname(fileURLToPath(import.meta.url)), "footage-clips.mjs");
const run = (args) =>
  spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, encoding: "utf8" });

test("--help prints usage and exits 0 — never the degraded unknown-genre brief", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /usage:/);
  assert.match(r.stdout, /--dimension 2d\|2\.5d\|3d/);
  assert.doesNotMatch(r.stdout, /REQUIRED — there is no intake without this one/);
});

test("an unrecognised flag exits NONZERO with usage", () => {
  const r = run(["--genre-id", "casual/puzzle/x", "--dimensions", "3d"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unrecognised flag\(s\): --dimensions/);
  assert.match(r.stderr, /usage:/);
  // A bad VALUE is refused too, rather than quietly reading as 2D.
  const bad = run(["--dimension", "3D"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unknown dimension "3D"/);
});

test("CLI: --dimension 3d --camera-regime static suppresses the orbit shot", () => {
  const r = run([
    "--genre-id",
    "casual/puzzle/x",
    "--dimension",
    "3d",
    "--camera-regime",
    "static",
    "--json",
  ]);
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.ok(plan.clips.some((c) => c.id === "camera-behaviour"));
  assert.ok(!plan.clips.some((c) => c.id === "orbit-or-pan"));
  assert.deepEqual(
    plan.unobtainableShots.map((s) => s.id),
    ["orbit-or-pan"],
  );
  // ...and with no --dimension the plan is the 2D one, unchanged.
  const flat = JSON.parse(run(["--genre-id", "casual/puzzle/x", "--json"]).stdout);
  assert.deepEqual(
    flat.clips.map((c) => c.id),
    ["core-loop", "first-run"],
  );
  assert.deepEqual(flat.unobtainableShots, []);
});

// ── the shading shot (2026-08-16, gap-log G42 family) ────────────────────────
// A clip nobody films becomes a named unknown with a remedy — which is the correct behaviour and
// is exactly why the ask belongs in the capture brief rather than in a reviewer's memory. The
// director cannot film what the brief never asked for, and footage not shot is permanent.

test("3D: the brief asks for the footage that settles real-time versus baked", () => {
  const clip = DIMENSION_CLIP_KINDS.find((c) => c.id === "lighting-and-shading");
  assert.ok(clip, "a 3D reference must be asked for a shot of objects moving under the light");
  assert.deepEqual(clip.unlocks, ["shading-model", "shading-dynamics"]);
  // The instruction has to say WHY, because the shot looks redundant with the core loop until you
  // know what a still cannot do.
  assert.match(clip.film, /A still cannot tell those apart/);
  assert.match(clip.film, /real-time shading/);
  assert.match(clip.film, /baked/);
  // NOT camera-dependent — what has to move is the geometry. This is the difference between this
  // shot and orbit-or-pan, and it is why a static-camera project can still answer the question.
  assert.notEqual(clip.needsCameraMotion, true);
  const guidance = captureGuidance(
    deriveClipPlan({ genreDoc: MAHJONG_DOC, dimension: "3d", cameraRegime: "static" }),
  );
  assert.match(guidance, /\[lighting-and-shading\]/);
  assert.match(guidance, /Unlocks: shading-model, shading-dynamics/);
});

test("3D: the shading dimensions resolve to a clip remedy, and are supplyable", () => {
  for (const d of ["shading-model", "shading-dynamics"]) {
    assert.deepEqual(clipsForDimension(d), ["lighting-and-shading"]);
    const r = remedyFor(d);
    assert.equal(r.kind, "clip");
    assert.notEqual(r.kind, "unmapped");
    assert.match(r.text, /a still cannot tell a cast shadow from a painted one/);
  }
  const plan = deriveClipPlan({
    genreDoc: MAHJONG_DOC,
    ...THREE_D,
    supplied: ["core-loop", "lighting-and-shading"],
  });
  assert.ok(plan.resolvedDimensions.includes("shading-model"));
  assert.ok(plan.resolvedDimensions.includes("shading-dynamics"));
  assert.ok(!plan.gaps.some((g) => g.dimension.startsWith("shading-")));
});

test("3D: the shading shot never reaches a 2D plan", () => {
  // The whole-plan equality is asserted by "2D is untouched" above, which also pins every
  // genre-derived remedy byte-for-byte — the guard that matters for clipsForDimension's fallback.
  // This one is the shading-specific half of it.
  for (const dimension of [undefined, "2d"]) {
    const flat = deriveClipPlan({ genreDoc: MAHJONG_DOC, dimension, now: () => "t" });
    assert.ok(!flat.clips.some((c) => c.id === "lighting-and-shading"));
    assert.ok(!flat.gaps.some((g) => g.dimension.startsWith("shading-")));
    assert.doesNotMatch(captureGuidance(flat), /lighting-and-shading/);
  }
});
