#!/usr/bin/env node
// reference-compare — compare a FIXED BUILD CAPTURE against PINNED FOOTAGE FRAMES on declared,
// measurable invariants.
//
//   node .playdreams/scripts/reference-compare.mjs --capture <png> --screen <id> \
//        --frames <pinned-frames.json> --out <evidence-dir> [--bindings <icon-role-bindings.json>]
//
// WHY THIS EXISTS. No stage of the footage-to-game pipeline had ever compared the build to the
// footage. `art-wired.mjs` reported "17/17 wired, exit 0" and that was relayed as evidence the art
// resembled the reference — it never made such a claim, and could not: it asks whether a real file
// reached a slot. A clean generic mahjong screen with the wrong palette, proportions, glyph style,
// silhouette and hierarchy passes it. This is the missing step (plan §5).
//
// AN AGGREGATE SIMILARITY SCORE IS FORBIDDEN — a specification violation, not a missing feature
// (plan §5.2). One number invites "get it closer" and becomes the fidelity convergence loop the
// director has ruled out twice. Every invariant reports PASS or FAIL on its own terms, and the
// icon pass reports WHICH asset a rendered region resolved to, never how close it came.
//
// WHAT PASSES AND WHAT DOES NOT. Exit 0 only when every declared invariant is PASS. A `NOT
// MEASURED` invariant is never counted as a pass. A FAIL is a RESULT REPORTED TO THE DIRECTOR —
// what a divergence costs is the director's call (plan §8), not this tool's; the exit code says
// what was measured, not what should happen next.
//
// THE INVARIANT LIST GROWS ONLY FROM A DIRECTOR REQUEST, and a tolerance tightens only with a
// cited measurement (plan §5.2). The five below are the five in the plan.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { anchorVerdict, CALIBRATIONS } from "./footage-level-anchor.mjs";
import { decodePng } from "./png-codec.mjs";
import { INK, pairedImage, rectOutline, text, toPng } from "./reference-evidence.mjs";
import {
  discChroma,
  discInkSignature,
  findDiscs,
  inkSignature,
  measureBand,
  measureBoard,
  measurePaletteFamily,
  SIG_MARGIN,
  sigDistance,
} from "./reference-measure.mjs";
import { EXIT, line, unverifiable, verdict } from "./verdict.mjs";

export const SCHEMA_VERSION = 2;
export const INVARIANTS = [
  "bandGeometry",
  "boardSilhouette",
  "tilePitchAspect",
  "paletteFamilies",
  "iconRoleIdentity",
];

// NOT an invariant — a PRECONDITION on whether the invariants mean anything at all. It compares the
// build's declared layout aspect against the pin's, and it reports FIRST because grading normalized
// boxes from one aspect against a pin from another produces band offsets that look like build
// defects and are not. It fails the run like anything else; it is separate because "did the build
// resemble the reference" and "were these two things comparable" are different questions.
export const PRECONDITIONS = ["layoutProvenance"];

// THE COMPARISON THAT PASSED HAVING GRADED NOTHING.
//
// The verdict was `gradable.every(k => status === "PASS" || status === "SKIP") ? "PASS" : "FAIL"`.
// A SKIP is what every gradable reports when its input is absent — no `--assetRoot`, no
// `reference-layout-provenance.json`, no measurable region — so on a project that never authored
// those, EVERY entry skipped and "the one check that asks whether the build looks like the footage"
// (reference-route.mjs's own words) reported PASS. `readinessOk()` then read that PASS and cleared
// a resemblance claim nothing had earned.
//
// The permissive branch is COUNTED, not deleted: a partial skip still passes, because a run where
// four invariants graded and one could not is a real comparison, and failing it would get the whole
// check switched off. Only the fully-vacuous case changes colour — ZERO graded is UNVERIFIED, which
// `readinessOk` already refuses and `readiness-claims.mjs` already knows how to report.
//
// SKIP is the ONLY permissive status, exactly as before: `NOT MEASURED` was never a pass and still
// is not (an invariant whose input WAS supplied and could not be measured is a real defect), so it
// keeps failing the run. The one behaviour that changed is all-SKIP.
export function comparisonStatus(entries) {
  const of = entries.length;
  const graded = entries.filter((e) => e.status === "PASS").length;
  if (entries.some((e) => e.status !== "PASS" && e.status !== "SKIP"))
    return { status: "FAIL", graded, of };
  if (graded === 0) return { status: "UNVERIFIED", graded, of };
  return { status: "PASS", graded, of };
}

// Below this fraction of a capture's MEDIAN disc chroma, a control is being drawn at reduced
// opacity. Measured on this project: four live discs at 60, one deliberately faded control at 20.
export const FADED_RATIO = 0.6;

/**
 * WHICH INVARIANTS DEPEND ON BOARD STATE. A pinned frame taken mid-play or mid-entry-animation
 * encodes a partially-cleared or half-arrived board as the thing the build must match, and it
 * would keep passing and failing consistently while measuring the wrong target. Only the
 * board-state invariants need an anchored, settled frame; a palette family and an icon's identity
 * hold all level long and can come from any clean gameplay frame. The board BAND is structural
 * too — its edges are the extent of the board's content — which is why the flag lives per band
 * rather than per invariant.
 *
 * STRUCTURAL IS EARLY-SHAPED INVARIANTS ONLY, and the constraint is on what may be ADDED to it.
 * Both members are shape claims, and shape is EARLY-anchored — a partly-played board is a subset
 * silhouette of the authored one — so requiring `verifyAnchor`'s start-anchored, settled frame is
 * correct for them. A LATE property (content-census, depth, capacity, termination, spawn-budget,
 * reveal-order) must NOT be added here: the start frame is the one frame the game guarantees hides
 * what it reveals later, so such a property needs a registered span and a reveal argument, not this
 * precondition. See reference-measurement-anchoring rule 2.
 */
export const STRUCTURAL = new Set(["boardSilhouette", "tilePitchAspect"]);
export const NOT_MEASURED = "NOT MEASURED";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const pct = (a, b, span) => (Math.abs(a - b) / span) * 100;

// --- the five invariants ---------------------------------------------------------------------

/**
 * THE PIN'S OWN VALIDITY, RE-DERIVED FROM THE COMMITTED PIXELS. Two conditions, and neither is
 * read from the pin file on trust:
 *
 *   ANCHORED — footage-level-anchor.mjs (the committed check) reads `Matches 0` off the pinned
 *   frame, so nothing has LEFT the board.
 *   SETTLED  — the committed settle frames measure the same board, so nothing was still ARRIVING.
 *
 * The second exists because the first is not sufficient, which is measurable rather than
 * theoretical: clip 2 frame 45 reads Matches 0 while tiles are mid-flight and the board measures
 * four clusters of 2/2/1/1 at pitch 258x138. Corroboration is agreement WITHIN THE PIN'S OWN
 * TOLERANCES on the continuous quantities plus an EXACT match on the discrete counts — video
 * compression moves an edge by a pixel between frames, and a byte-equality rule would have to be
 * satisfied by hand-picking quiet frames, which is how a corroborator stops corroborating.
 */
export function verifyAnchor(refPng, refBoard, screen, tol, loadFrame) {
  const a = screen.anchor;
  if (!a?.required)
    return { ok: true, required: false, reason: "the pin does not declare structural use" };
  const cal = CALIBRATIONS[a.calibration];
  if (!cal)
    throw new Error(
      `unknown anchor calibration "${a.calibration}" (have: ${Object.keys(CALIBRATIONS).join(", ")})`,
    );
  const raw = anchorVerdict(refPng, cal.box, cal.zero);
  // Carried out under the check's OWN name for it. `score` would be the one word in this record a
  // reader could mistake for a similarity score, and the ban in §5.2 is worth more than the word:
  // this is a glyph-recognition IoU on the REFERENCE frame alone and says nothing about the build.
  const verdict = {
    anchored: raw.anchored,
    digits: raw.digits,
    zeroMatch: raw.score,
    reason: raw.reason,
  };
  const problems = [];
  if (!verdict.anchored) problems.push(`the pinned frame is not a level start: ${verdict.reason}`);
  const settle = [];
  for (const s of a.settleFrames ?? []) {
    const png = loadFrame(s);
    const band = measureBand(
      png,
      screen.bands.find((b) => b.name === screen.board.band),
      screen.exclusions ?? [],
    );
    const b = measureBoard(png, band, screen.exclusions ?? []);
    const row = {
      frameIndex: s.frameIndex,
      clusterCount: b.clusterCount ?? null,
      cells: (b.clusters ?? []).map((c) => c.cells),
      bbox: b.bbox ?? null,
      pitch: b.pitch ?? null,
    };
    const bad = [];
    if (b.empty || b.noPitch) bad.push("no measurable board");
    else {
      if (b.clusterCount !== refBoard.clusterCount)
        bad.push(`${b.clusterCount} clusters against the anchor's ${refBoard.clusterCount}`);
      else if (row.cells.join("/") !== refBoard.clusters.map((c) => c.cells).join("/"))
        bad.push(
          `cells ${row.cells.join("/")} against the anchor's ${refBoard.clusters.map((c) => c.cells).join("/")}`,
        );
      for (const [k, span] of [
        ["x0", screen.frame.width],
        ["y0", screen.frame.height],
        ["x1", screen.frame.width],
        ["y1", screen.frame.height],
      ])
        if (pct(refBoard.bbox[k], b.bbox[k], span) > tol.bandEdgePctOfFrame)
          bad.push(`bbox ${k} ${b.bbox[k]} against ${refBoard.bbox[k]}`);
      for (const ax of ["x", "y"])
        if (pct(refBoard.pitch[ax], b.pitch[ax], refBoard.pitch[ax]) > tol.pitchPct)
          bad.push(`pitch ${ax} ${b.pitch[ax]} against ${refBoard.pitch[ax]}`);
    }
    row.agrees = bad.length === 0;
    if (!row.agrees)
      problems.push(
        `settle frame ${s.frameIndex}: ${bad.join("; ")} — the board was still changing`,
      );
    settle.push(row);
  }
  if (!(a.settleFrames ?? []).length)
    problems.push(
      "no settle frames: `Matches 0` alone cannot tell a full board from one still animating in",
    );
  return {
    ok: problems.length === 0,
    required: true,
    calibration: a.calibration,
    verdict,
    settle,
    problems,
  };
}

const unmeasured = (reason) => ({ status: NOT_MEASURED, reason, discrepancies: [] });

/** BAND GEOMETRY — top/bottom edge of each declared band, within ±tol% of the frame dimension. */
export function compareBands(ref, cap, screen, tol, structuralOk = true) {
  const span = screen.frame.height;
  const rows = [],
    notes = [];
  for (const b of screen.bands) {
    const r = ref.bands[b.name],
      c = cap.bands[b.name];
    const row = {
      band: b.name,
      reference: { top: r.top, bottom: r.bottom },
      capture: { top: c.top, bottom: c.bottom },
    };
    if (b.structural && !structuralOk) {
      row.status = NOT_MEASURED;
      row.reason =
        "this band's edges are the extent of the board's content, and the pin is not anchored and settled";
      rows.push(row);
      continue;
    }
    if (r.empty || c.empty) {
      row.status = "FAIL";
      notes.push(
        `${b.name}: no content in the declared window on the ${r.empty ? "reference" : "capture"}`,
      );
    } else if (c.clipped) {
      row.status = "FAIL";
      notes.push(
        `${b.name}: capture content runs past the window ${JSON.stringify(b.window)} the pinned frame declares`,
      );
    } else {
      const dt = pct(r.top, c.top, span),
        db = pct(r.bottom, c.bottom, span);
      row.status = dt <= tol && db <= tol ? "PASS" : "FAIL";
      if (row.status === "FAIL")
        notes.push(
          `${b.name}: edges ${c.top}/${c.bottom} against the pinned ${r.top}/${r.bottom}, outside +-${tol}% of ${span}px`,
        );
    }
    rows.push(row);
  }
  // A NOT MEASURED band is never absorbed into a pass (plan §5.3): if one band could not be
  // measured the invariant did not pass, whatever the other three did.
  const status = rows.some((r) => r.status === NOT_MEASURED)
    ? NOT_MEASURED
    : rows.every((r) => r.status === "PASS")
      ? "PASS"
      : "FAIL";
  const skipped = rows.filter((r) => r.status === NOT_MEASURED);
  return {
    status,
    bands: rows,
    discrepancies: notes,
    ...(skipped.length ? { reason: skipped.map((r) => `${r.band}: ${r.reason}`).join("; ") } : {}),
  };
}

/** BOARD SILHOUETTE — occupied-cell bounding box and connected cluster count. */
export function compareSilhouette(ref, cap, screen, tol, structuralOk = true) {
  if (!structuralOk)
    return unmeasured(
      "the pin is not anchored and settled, so the reference board is not the authored board",
    );
  const notes = [];
  const r = ref.board,
    c = cap.board;
  if (r.empty || c.empty || r.noPitch || c.noPitch)
    return {
      status: "FAIL",
      reference: r,
      capture: c,
      discrepancies: ["no board mask or no measurable pitch"],
    };
  if (r.clusterCount !== c.clusterCount)
    notes.push(
      `cluster count ${c.clusterCount} against the pinned ${r.clusterCount} — ` +
        `capture clusters hold ${c.clusters.map((x) => x.cells).join("/")} cells, reference ${r.clusters.map((x) => x.cells).join("/")}`,
    );
  for (const [k, span] of [
    ["x0", screen.frame.width],
    ["y0", screen.frame.height],
    ["x1", screen.frame.width],
    ["y1", screen.frame.height],
  ])
    if (pct(r.bbox[k], c.bbox[k], span) > tol)
      notes.push(
        `occupied bbox ${k} ${c.bbox[k]} against the pinned ${r.bbox[k]}, outside +-${tol}% of ${span}px`,
      );
  return {
    status: notes.length ? "FAIL" : "PASS",
    reference: {
      bbox: r.bbox,
      clusterCount: r.clusterCount,
      clusters: r.clusters,
      occupiedCells: r.occupiedCells,
    },
    capture: {
      bbox: c.bbox,
      clusterCount: c.clusterCount,
      clusters: c.clusters,
      occupiedCells: c.occupiedCells,
    },
    discrepancies: notes,
  };
}

/** TILE PITCH AND ASPECT — the tolerance M§A.1 supports: its edge scan reads integer run
 *  boundaries, so a per-axis pitch is good to about +-2px at a 114px pitch (1.8%); the band is
 *  set at 3%, the same figure §5 uses for band geometry, and tightens only on a new measurement. */
export function comparePitch(ref, cap, tol, structuralOk = true) {
  if (!structuralOk)
    return unmeasured(
      "the pin is not anchored and settled, so the reference tile step is not the authored one",
    );
  const r = ref.board,
    c = cap.board;
  if (r.noPitch || c.noPitch || r.empty || c.empty)
    return { status: "FAIL", discrepancies: ["pitch not measurable on one side"] };
  const notes = [];
  for (const ax of ["x", "y"])
    if (pct(r.pitch[ax], c.pitch[ax], r.pitch[ax]) > tol)
      notes.push(
        `pitch ${ax} ${c.pitch[ax]}px against the pinned ${r.pitch[ax]}px, outside +-${tol}%`,
      );
  if (pct(r.aspect, c.aspect, r.aspect) > tol)
    notes.push(`pitch aspect ${c.aspect} against the pinned ${r.aspect}, outside +-${tol}%`);
  return {
    status: notes.length ? "FAIL" : "PASS",
    reference: { pitch: r.pitch, aspect: r.aspect },
    capture: { pitch: c.pitch, aspect: c.aspect },
    discrepancies: notes,
  };
}

/** PALETTE FAMILIES — MEMBERSHIP OF A DECLARED RANGE, NEVER A DISTANCE. No colour delta is
 *  computed or emitted: the question is whether the surface is still in its family, and a delta
 *  would immediately become something to minimise. */
export function comparePalette(ref, cap, screen) {
  const rows = [],
    notes = [];
  for (const f of screen.palette.families) {
    const r = ref.palette[f.id],
      c = cap.palette[f.id];
    const row = {
      family: f.id,
      range: { hue: f.hue, lightness: f.lightness },
      reference: r,
      capture: c,
    };
    if (c.empty || r.empty) {
      row.status = "FAIL";
      notes.push(`${f.id}: no pixels of this class on the ${c.empty ? "capture" : "reference"}`);
    } else {
      const inHue = c.hsl.h >= f.hue[0] && c.hsl.h <= f.hue[1];
      const inL = c.hsl.l >= f.lightness[0] && c.hsl.l <= f.lightness[1];
      row.status = inHue && inL ? "PASS" : "FAIL";
      row.inHue = inHue;
      row.inLightness = inL;
      if (!inHue)
        notes.push(`${f.id}: hue ${c.hsl.h} is outside the declared ${f.hue[0]}..${f.hue[1]}`);
      if (!inL)
        notes.push(
          `${f.id}: lightness ${c.hsl.l} is outside the declared ${f.lightness[0]}..${f.lightness[1]}`,
        );
    }
    rows.push(row);
  }
  return {
    status: rows.every((r) => r.status === "PASS") ? "PASS" : "FAIL",
    families: rows,
    discrepancies: notes,
  };
}

/**
 * PER-ROLE ICON IDENTITY — each role's RENDERED region resolves to its OWN declared asset, and no
 * two roles resolve to the same asset. The resolution is an argmin over ink signatures and the
 * result reported is the asset chosen, plus whether the choice was decisive; the distance itself
 * is deliberately not emitted, because a per-role similarity number is the same convergence loop
 * §5.2 forbids in aggregate.
 */
// A LAYOUT CONSTANT IS ONLY MEANINGFUL AGAINST THE ASPECT IT WAS MEASURED ON.
//
// The build places its chrome from normalized boxes. If those were measured on a 20:9 phone capture
// and the pin is a 16:9 desktop one, the same fraction lands somewhere else and every band reads
// offset — a failure that looks like a build defect and is not one. That happened here: the HUD band
// came out 45 px low purely because clip 1's constants were being graded against a clip-2 pin.
//
// When the project declares reference-layout-provenance.json, its aspect must match the pinned
// frame's. The check REFUSES rather than warns, because a warning next to four other results is
// exactly what gets read past.
export function compareLayoutProvenance(assetRoot, screen, refWidth, refHeight) {
  if (!assetRoot)
    return {
      id: "layoutProvenance",
      structural: false,
      status: "SKIP",
      discrepancies: [],
      note: "no --assetRoot, so no layout provenance to check",
    };
  const file = resolve(assetRoot, "reference-layout-provenance.json");
  if (!existsSync(file)) {
    return {
      id: "layoutProvenance",
      structural: false,
      status: "SKIP",
      discrepancies: [],
      note: "the project declares no reference-layout-provenance.json — its layout constants carry no recorded aspect, so a mismatch cannot be detected",
    };
  }
  const prov = JSON.parse(readFileSync(file, "utf8"));
  const m = prov.measuredFrom ?? {};
  const tol = Number(prov.tolerance?.aspect ?? 0.01);
  const pinAspect = refWidth / refHeight;
  const layoutAspect = Number(m.aspect ?? m.width / m.height);
  const delta = Math.abs(layoutAspect - pinAspect);
  const out = {
    id: "layoutProvenance",
    structural: false,
    layout: {
      clip: m.clip ?? null,
      frame: m.frame ?? null,
      frameIndexing: m.frameIndexing ?? null,
      width: m.width ?? null,
      height: m.height ?? null,
      aspect: layoutAspect,
    },
    pin: {
      clip: screen.frame?.clip ?? null,
      frame: screen.frame?.frameIndex ?? null,
      width: refWidth,
      height: refHeight,
      aspect: Number(pinAspect.toFixed(4)),
    },
    tolerance: tol,
    delta: Number(delta.toFixed(4)),
    status: delta <= tol ? "PASS" : "FAIL",
    discrepancies: [],
  };
  if (out.status === "FAIL") {
    out.discrepancies.push(
      `the layout constants were measured on ${m.clip ?? "?"} at ${m.width}x${m.height} (aspect ` +
        `${layoutAspect.toFixed(4)}) and the pin is ${out.pin.clip} at ${refWidth}x${refHeight} ` +
        `(aspect ${out.pin.aspect}) — ${delta.toFixed(4)} apart, over the declared ${tol}. ` +
        `Normalized boxes from one aspect cannot be graded against a pin from another; re-measure ` +
        `the layout against the clip it is compared to, or pin the clip it was measured on.`,
    );
  }
  return out;
}

export function compareIcons(cap, screen, bindings, assetRoot, flatRoot = false) {
  if (!bindings)
    return {
      status: "NOT MEASURED",
      reason: "no --bindings declaration supplied",
      discrepancies: [],
    };
  const layout = screen.roleLayout;
  const above = cap.discs
    .filter((d) => d.cy < cap.bands[layout.boardBand].top)
    .sort((a, b) => a.cx - b.cx);
  const below = cap.discs
    .filter((d) => d.cy > cap.bands[layout.boardBand].bottom)
    .sort((a, b) => a.cx - b.cx);
  const notes = [];
  if (above.length !== layout.aboveBoard.length || below.length !== layout.belowBoard.length) {
    notes.push(
      `disc census ${above.length} above / ${below.length} below the board, against the declared ` +
        `${layout.aboveBoard.length} / ${layout.belowBoard.length}`,
    );
    return { status: "FAIL", discrepancies: notes, roles: [] };
  }
  const placed = [
    ...layout.aboveBoard.map((r, i) => [r, above[i]]),
    ...layout.belowBoard.map((r, i) => [r, below[i]]),
  ];
  const assets = new Map();
  for (const r of bindings.roles ?? []) {
    if (!r.iconTexture || assets.has(r.iconTexture)) continue;
    // Strict by default. --assetRoot additionally allows the flat fallback, for a bindings file
    // whose texture paths are project-relative while the assets have been collected into one
    // directory — which is exactly the shape of a frozen fixture.
    let file = resolve(assetRoot, r.iconTexture);
    if (!existsSync(file) && flatRoot) file = resolve(assetRoot, basename(r.iconTexture));
    if (!existsSync(file)) {
      notes.push(`declared asset ${r.iconTexture} does not exist under ${assetRoot}`);
      continue;
    }
    const p = decodePng(readFileSync(file));
    assets.set(
      r.iconTexture,
      inkSignature((x, y) => p.data[(y * p.width + x) * 4 + 3] > 128, 0, 0, p.width, p.height),
    );
  }
  const declared = new Map((bindings.roles ?? []).map((r) => [r.role, r.iconTexture]));

  // A CONTROL DRAWN FADED IS PRESENT BUT NOT IDENTIFIABLE, and those are different answers.
  //
  // Opacity scales a disc's chroma, so "faded" only means anything relative to the other discs in
  // the same capture — no absolute threshold, and nothing to re-tune per project. Below the ratio,
  // the glyph cannot be resolved either: the faded disc's own tonal range straddles `isDisc`, so its
  // rim reads as ink and the signature that comes back is the DISC, not the icon. Measured here, the
  // faded control's signature resolved confidently to the wrong asset — a false statement about the
  // build, and worse than no answer.
  const chroma = placed.map(([, d]) => discChroma(cap.png, d)).sort((a, b) => a - b);
  const medianChroma = chroma.length ? chroma[Math.floor(chroma.length / 2)] : 0;

  const rows = [],
    resolvedTo = new Map();
  for (const [role, disc] of placed) {
    const row = {
      role,
      region: { x: disc.x, y: disc.y, w: disc.w, h: disc.h },
      declaredAsset: declared.get(role) ?? null,
    };
    row.chroma = discChroma(cap.png, disc);
    if (medianChroma > 0 && row.chroma < FADED_RATIO * medianChroma) {
      // Reported, never silently skipped: the check has NOT verified this role.
      row.status = "UNRESOLVED";
      row.resolvedTo = null;
      notes.push(
        `${role}: rendered FADED (chroma ${row.chroma} against a median of ${medianChroma}) — ` +
          `the control is present, but a faded glyph cannot be resolved to an asset, so its identity is UNVERIFIED`,
      );
      rows.push(row);
      continue;
    }
    const sig = discInkSignature(cap.png, disc);
    if (!sig) {
      row.status = "FAIL";
      row.resolvedTo = null;
      notes.push(`${role}: no ink inside the rendered control — the disc carries no glyph`);
      rows.push(row);
      continue;
    }
    const ranked = [...assets]
      .map(([k, a]) => [k, sigDistance(sig.sig, a.sig)])
      .sort((a, b) => a[1] - b[1]);
    if (!ranked.length) {
      row.status = "FAIL";
      row.resolvedTo = null;
      notes.push(`${role}: no declared asset could be loaded to resolve against`);
      rows.push(row);
      continue;
    }
    row.resolvedTo = ranked[0][0];
    row.decisive = ranked.length < 2 || ranked[1][1] - ranked[0][1] >= SIG_MARGIN;
    row.status = row.decisive && row.resolvedTo === row.declaredAsset ? "PASS" : "FAIL";
    if (!row.decisive)
      notes.push(`${role}: the rendered ink does not resolve decisively to any one declared asset`);
    else if (row.resolvedTo !== row.declaredAsset)
      notes.push(
        `${role}: rendered ink resolves to ${row.resolvedTo}, but the role declares ${row.declaredAsset}`,
      );
    resolvedTo.set(row.resolvedTo, [...(resolvedTo.get(row.resolvedTo) ?? []), role]);
    rows.push(row);
  }
  for (const [asset, roles] of resolvedTo)
    if (roles.length > 1)
      notes.push(`${roles.length} roles resolve to the same asset ${asset}: ${roles.join(", ")}`);
  // An UNRESOLVED role does not pass. The check could not verify it, and absent evidence is not
  // evidence — the same rule `layoutProvenance` applies to a missing declaration.
  return {
    status: notes.length === 0 && rows.every((r) => r.status === "PASS") ? "PASS" : "FAIL",
    roles: rows,
    discrepancies: notes,
  };
}

// --- measuring one image ----------------------------------------------------------------------

export function measureScreen(png, screen) {
  const exc = screen.exclusions ?? [];
  const bands = {};
  for (const b of screen.bands) bands[b.name] = measureBand(png, b, exc);
  const boardBand = bands[screen.board.band];
  const board = measureBoard(png, boardBand, exc);
  const palette = {};
  for (const f of screen.palette.families)
    palette[f.id] = measurePaletteFamily(
      png,
      f,
      f.region === "board" && !boardBand.empty
        ? { y0: boardBand.top, y1: boardBand.bottom }
        : { y0: 0, y1: png.height - 1 },
      exc,
    );
  return { png, bands, board, palette, discs: findDiscs(png, boardBand, exc) };
}

// --- evidence ---------------------------------------------------------------------------------

function drawBands(c, ox, oy, _side, m, screen) {
  for (const b of screen.bands) {
    const e = m.bands[b.name];
    if (e.empty) continue;
    const col = e.clipped ? INK.bad : INK.mark;
    for (const y of [e.top, e.bottom])
      for (let x = 0; x < screen.frame.width; x += 3) {
        const o = ((oy + y) * c.width + ox + x) * 4;
        c.data[o] = col[0];
        c.data[o + 1] = col[1];
        c.data[o + 2] = col[2];
      }
    text(c, b.name, ox + 6, oy + e.top + 4, col, 1);
  }
}

function writeEvidence(dir, name, canvasImg) {
  const file = join(dir, `${name}.png`);
  writeFileSync(file, toPng(canvasImg));
  return file;
}

// --- CLI --------------------------------------------------------------------------------------

export function parseArgs(argv) {
  const o = {
    capture: null,
    screen: null,
    frames: null,
    out: null,
    bindings: null,
    assetRoot: null,
    results: null,
    evidence: true,
  };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected argument "${argv[i]}"`);
    const [flag, inline] = argv[i].slice(2).split("=");
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    // --evidence=false skips the paired images. The images are the deliverable, so this is never
    // the default; it exists because a test that only reads the record should not pay for 5 MB of
    // PNG, and the readiness lint checks the bundle DIRECTORY, which is still written.
    if (flag === "evidence") {
      o.evidence = inline === undefined ? true : inline !== "false";
      continue;
    }
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  for (const need of ["capture", "screen", "frames", "out"])
    if (!o[need]) throw new Error(`--${need} is required`);
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  const pinPath = resolve(o.frames);
  const pin = JSON.parse(readFileSync(pinPath, "utf8"));
  const screen = pin.screens?.[o.screen];
  if (!screen)
    throw new Error(
      `--screen ${o.screen} is not in ${pinPath} (has: ${Object.keys(pin.screens ?? {}).join(", ")})`,
    );
  const tol = pin.tolerances;

  // THE PIN IS VERIFIED, NOT TRUSTED. A later run must compare against the same ground truth, so
  // the frame's own sha256 is checked before a single pixel is measured.
  const frameFile = isAbsolute(screen.frame.file)
    ? screen.frame.file
    : resolve(dirname(pinPath), screen.frame.file);
  const frameBuf = readFileSync(frameFile);
  const frameSha = sha256(frameBuf);
  if (frameSha !== screen.frame.sha256)
    throw new Error(
      `pinned frame ${frameFile} is sha256 ${frameSha}, the pin declares ${screen.frame.sha256}`,
    );
  const capBuf = readFileSync(resolve(o.capture));
  const refPng = decodePng(frameBuf),
    capPng = decodePng(capBuf);
  for (const [what, p] of [
    ["pinned frame", refPng],
    ["capture", capPng],
  ])
    if (p.width !== screen.frame.width || p.height !== screen.frame.height)
      throw new Error(
        `${what} is ${p.width}x${p.height}; the pin declares ${screen.frame.width}x${screen.frame.height}`,
      );

  const ref = measureScreen(refPng, screen),
    cap = measureScreen(capPng, screen);

  // The pin's validity is established BEFORE any structural invariant is allowed to report. Each
  // settle frame is sha-verified on the same terms as the anchor — a corroborator nobody pinned
  // could be swapped for a quieter frame, which is the failure this whole file exists to refuse.
  const anchor = verifyAnchor(refPng, ref.board, screen, tol, (s) => {
    const file = resolve(dirname(pinPath), s.file);
    const buf = readFileSync(file);
    const got = sha256(buf);
    if (got !== s.sha256)
      throw new Error(`settle frame ${file} is sha256 ${got}, the pin declares ${s.sha256}`);
    return decodePng(buf);
  });

  let bindings = null,
    assetRoot = null;
  if (o.bindings) {
    bindings = JSON.parse(readFileSync(resolve(o.bindings), "utf8"));
    assetRoot = o.assetRoot ? resolve(o.assetRoot) : dirname(resolve(o.bindings));
  }

  const layoutProvenance = compareLayoutProvenance(assetRoot, screen, refPng.width, refPng.height);
  const results = {
    layoutProvenance,
    bandGeometry: compareBands(ref, cap, screen, tol.bandEdgePctOfFrame, anchor.ok),
    boardSilhouette: compareSilhouette(ref, cap, screen, tol.bandEdgePctOfFrame, anchor.ok),
    tilePitchAspect: comparePitch(ref, cap, tol.pitchPct, anchor.ok),
    paletteFamilies: comparePalette(ref, cap, screen),
    iconRoleIdentity: compareIcons(cap, screen, bindings, assetRoot, Boolean(o.assetRoot)),
  };

  const outDir = resolve(o.out);
  mkdirSync(outDir, { recursive: true });
  copyFileSync(resolve(o.capture), join(outDir, "capture.png"));
  copyFileSync(frameFile, join(outDir, basename(frameFile)));
  writeFileSync(join(outDir, "pinned-frames.json"), `${JSON.stringify(pin, null, 1)}\n`);

  const evidence = {};
  const mk = (id, title, draw, notes) => {
    if (!o.evidence) return;
    evidence[id] = writeEvidence(
      outDir,
      id,
      pairedImage({
        title,
        verdict: results[id].status,
        left: refPng,
        right: capPng,
        leftLabel: `pinned ${basename(frameFile)} (${screen.frame.clip})`,
        rightLabel: `capture ${basename(o.capture)}`,
        notes: notes ?? results[id].discrepancies,
        draw,
      }),
    );
    results[id].evidenceImage = evidence[id];
  };
  mk("bandGeometry", "band geometry", (c, ox, oy, side) =>
    drawBands(c, ox, oy, side, side === "reference" ? ref : cap, screen),
  );
  mk("boardSilhouette", "board silhouette / occupancy", (c, ox, oy, side) => {
    const m = (side === "reference" ? ref : cap).board;
    if (m.bbox)
      rectOutline(
        c,
        ox + m.bbox.x0,
        oy + m.bbox.y0,
        m.bbox.x1 - m.bbox.x0 + 1,
        m.bbox.y1 - m.bbox.y0 + 1,
        INK.mark,
        2,
      );
    for (const cl of m.clusters ?? [])
      rectOutline(
        c,
        ox + cl.bbox.x0,
        oy + cl.bbox.y0,
        cl.bbox.x1 - cl.bbox.x0 + 1,
        cl.bbox.y1 - cl.bbox.y0 + 1,
        INK.mark2,
        3,
      );
    text(
      c,
      `${m.clusterCount ?? 0} CLUSTERS ${(m.clusters ?? []).map((x) => x.cells).join("/")} CELLS`,
      ox + 8,
      oy + 8,
      INK.mark,
      2,
    );
  });
  mk("tilePitchAspect", "tile pitch and aspect", (c, ox, oy, side) => {
    const m = (side === "reference" ? ref : cap).board;
    if (!m.pitch) return;
    const y = m.bbox.y0 + 10;
    for (let i = 0; i < 4; i++)
      rectOutline(
        c,
        ox + m.bbox.x0 + i * m.pitch.x,
        oy + m.bbox.y0,
        m.pitch.x,
        m.pitch.y,
        INK.mark2,
        2,
      );
    text(c, `PITCH ${m.pitch.x}X${m.pitch.y} ASPECT ${m.aspect}`, ox + 8, oy + y - 30, INK.mark, 2);
  });
  mk("paletteFamilies", "palette families", (c, ox, oy, side) => {
    const m = (side === "reference" ? ref : cap).palette;
    let sy = 8;
    for (const f of screen.palette.families) {
      const v = m[f.id];
      if (v.empty) continue;
      for (let j = 0; j < 40; j++)
        for (let i = 0; i < 40; i++) {
          const o = ((oy + sy + j) * c.width + ox + 8 + i) * 4;
          c.data[o] = v.rgb[0];
          c.data[o + 1] = v.rgb[1];
          c.data[o + 2] = v.rgb[2];
        }
      text(c, `${f.id} H${v.hsl.h} L${v.hsl.l}`, ox + 54, sy + oy + 12, INK.head, 2);
      sy += 48;
    }
  });
  mk(
    "iconRoleIdentity",
    "per-role icon identity",
    (c, ox, oy, side) => {
      if (side !== "capture") return;
      for (const r of results.iconRoleIdentity.roles ?? []) {
        rectOutline(
          c,
          ox + r.region.x - 3,
          oy + r.region.y - 3,
          r.region.w + 6,
          r.region.h + 6,
          r.status === "PASS" ? INK.good : INK.bad,
          2,
        );
        text(c, r.role, ox + r.region.x - 3, oy + r.region.y - 18, INK.head, 1);
      }
    },
    results.iconRoleIdentity.discrepancies,
  );

  const gradable = [...PRECONDITIONS, ...INVARIANTS];
  const { status, graded, of } = comparisonStatus(gradable.map((k) => ({ id: k, ...results[k] })));
  const record = {
    schemaVersion: SCHEMA_VERSION,
    generatedBy: "reference-compare.mjs",
    referenceComparison: {
      status,
      screen: o.screen,
      evidenceDir: outDir,
      capture: {
        path: resolve(o.capture),
        sha256: sha256(capBuf),
        width: capPng.width,
        height: capPng.height,
      },
      pinnedFrame: { ...screen.frame, path: frameFile, sha256: frameSha },
      anchor,
      tolerances: tol,
      preconditions: PRECONDITIONS.map((id) => ({ id, ...results[id] })),
      invariants: INVARIANTS.map((id) => ({ id, structural: STRUCTURAL.has(id), ...results[id] })),
    },
  };
  const resultsPath = resolve(o.results ?? join("results", "reference-comparison.json"));
  mkdirSync(dirname(resultsPath), { recursive: true });
  writeFileSync(resultsPath, `${JSON.stringify(record, null, 1)}\n`);

  log(
    `reference-compare  screen ${o.screen}  capture ${basename(o.capture)}  pinned ${basename(frameFile)} ` +
      `(${screen.frame.clip} frame ${screen.frame.frameIndex})`,
  );
  if (anchor.required)
    log(
      `  pin anchor: ${anchor.ok ? "ANCHORED + SETTLED" : "NOT USABLE FOR STRUCTURE"} — Matches zero-match ` +
        `${anchor.verdict.zeroMatch.toFixed(3)} [${anchor.calibration}], settle frames ` +
        `${anchor.settle.map((s) => `${s.frameIndex}${s.agrees ? "" : "!"}`).join(", ") || "none"}`,
    );
  for (const p of anchor.problems ?? []) log(`      - ${p}`);
  for (const id of [...PRECONDITIONS, ...INVARIANTS]) {
    log(`  ${id.padEnd(18)} ${results[id].status}`);
    for (const d of results[id].discrepancies ?? []) log(`      - ${d}`);
    if (results[id].reason) log(`      - ${results[id].reason}`);
  }
  log(`  evidence: ${outDir}`);
  log(`  results:  ${resultsPath}`);
  log(`referenceComparison: ${status}`);
  log(
    line(
      "reference-compare",
      status === "UNVERIFIED"
        ? unverifiable(
            "every gradable entry SKIPPED — the comparison had no measurable input and asserted nothing about resemblance",
            { of, unit: "invariant(s) graded" },
          )
        : verdict({
            status: status === "PASS" ? "pass" : "fail",
            checked: graded,
            of,
            unit: "invariant(s) graded",
            ...(status === "FAIL"
              ? { reason: "one or more invariants did not match the pinned frame" }
              : {}),
          }),
    ),
  );
  return { status, graded, of, record, resultsPath };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("reference-compare.mjs");
if (invokedDirectly) {
  try {
    // PASS 0 · FAIL 1 · UNVERIFIED 2. The third code is what stops "we could not look" being relayed
    // by the route as a resemblance verdict; a thrown run stays 2 for the same reason.
    const { status } = run(process.argv.slice(2));
    process.exit(
      status === "PASS" ? EXIT.pass : status === "UNVERIFIED" ? EXIT.unverifiable : EXIT.fail,
    );
  } catch (err) {
    process.stderr.write(`reference-compare: ${err.message}\n`);
    process.exit(EXIT.unverifiable);
  }
}
