#!/usr/bin/env node
// ui-comparison — THE SKIN LEDGER, and the half of ui-fidelity that was entirely self-certified.
//
// WHAT IT USED TO ACCEPT. `capture` had only to be a non-empty string and was never opened.
// `captureResolution` was REQUIRED and never parsed, never used, never compared to anything —
// a column of nulls that reads as rigour. `rendered` was not required at all. So `deltaPx` was
// whatever the author typed, `worstPx` was checked only against that same typed number, and a
// record reading `capture: "c.png"` for a file that does not exist, with four zero deltas, passed.
//
// WHAT IT ACCEPTS NOW. The capture must EXIST and be a readable image whose OWN pixel dimensions
// equal the declared `captureResolution`. `rendered` is required and must lie inside that frame.
// And `deltaPx` is DERIVED — rendered scaled from capture pixels into the measurement's source
// pixels, minus the measured box — so a typed number is cross-checked against a computation rather
// than believed. The verdict downstream uses the DERIVED value, never the declared one.
//
// THE PIXEL SPACE, STATED. Every delta and every tolerance is in the MEASUREMENT's own SOURCE
// pixels — the frame its box was read out of. The capture is scaled INTO that space (sx = Ws/Wc),
// never the reverse, because the box is the reference and the render is the thing under test.
// Six source pixels on a 1170-wide source captured at 720 wide is ~3.7 capture pixels; the
// transform is now performed rather than assumed.
//
// THE GAP, STATED PLAINLY. `rendered` is still a number the author writes down. Nothing here opens
// the capture's PIXELS and finds the element's rectangle in them — that needs a capture-time
// node-rect dump the runner does not yet emit. So this ledger proves the delta is CONSISTENT with a
// real capture at the declared resolution; it does not prove the rendered rect is where the element
// actually landed. That is the honest ceiling of this file today.
import { join } from "node:path";
import { norm } from "./name-match.mjs";
import { resolveRendered } from "./ui-node-rects.mjs";
import { boxOutsideFrame, imageDimensions, parseResolution } from "./ui-scene.mjs";

// ── per-element tolerance ────────────────────────────────────────────────────
// A COMPARISON TOLERANCE MUST NEVER BE TIGHTER THAN THE DECLARED UNCERTAINTY OF THE THING BEING
// COMPARED. The two S7 particle bursts carry a MEASURED bloom plateau whose extent wanders ~30 px
// across its own stable interval, and they were being judged at 6 px — five times finer than the
// reference can hold still. A green tick there would mean the comparison sampled a lucky frame, not
// that the build matches: a false pass with a number attached, which is the "column of nulls that
// reads as rigour" failure one level down. The uncertainty would have migrated out of a declared
// field and into the tolerance, where nothing states it.
//
// THE UNCERTAINTY DOES NOT GO AWAY BY BEING MEASURED — measuring it BOUNDS it and makes it
// STATABLE, which is the whole reason it can now set the tolerance.
//
// IT IS A FLOOR, NEVER AN OVERRIDE. It may only LOOSEN a check, never tighten one below the global
// default, and it is read from MEASURED fields rather than from a number an author may set to
// whatever makes a comparison pass.
export const UNCERTAINTY_FIELDS = ["boxUncertaintyPx", "plateau.stabilityPx"];

/** The largest uncertainty a ui-element record DECLARES about its own box, or null. */
export function declaredUncertainty(m) {
  const cands = [];
  if (finite(m?.boxUncertaintyPx) && m.boxUncertaintyPx > 0)
    cands.push({
      px: m.boxUncertaintyPx,
      field: "boxUncertaintyPx",
      provenance: m.boxUncertaintyProvenance ?? "measured",
    });
  if (finite(m?.plateau?.stabilityPx) && m.plateau.stabilityPx > 0)
    cands.push({
      px: m.plateau.stabilityPx,
      field: "plateau.stabilityPx",
      provenance: m.plateau.provenance ?? "assumed",
    });
  // The WIDEST declared uncertainty wins: two fields disagreeing about what is knowable are not
  // averaged, and the narrower one cannot be used to buy back precision the other says is absent.
  return cands.length ? cands.reduce((a, b) => (b.px > a.px ? b : a)) : null;
}

/**
 * The box tolerance this element is actually judged at, and WHY — a floor over the global default.
 * `assumed` provenance still loosens (refusing it would judge a wandering reference at 6 px, which
 * is the defect) but it makes the verdict UNDETERMINED: the tolerance rests on an assumption, and a
 * pass earned at an assumed tolerance is not the same fact as one earned at a measured one.
 */
export function effectiveBoxTolerance(m, globalPx) {
  const u = declaredUncertainty(m);
  if (!u || u.px <= globalPx) return { px: globalPx, basis: "global", assumed: false, declared: u };
  return {
    px: u.px,
    basis: u.field,
    provenance: u.provenance,
    assumed: u.provenance !== "measured",
    declared: u,
  };
}

// A derived and a declared number may disagree by less than half a pixel — that is rounding. More
// is a hand-written figure standing where a computation belongs.
export const AGREEMENT_PX = 0.5;

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const named = (v) => typeof v === "string" && v.trim() !== "";
const rect = (b) =>
  b &&
  typeof b === "object" &&
  !Array.isArray(b) &&
  ["x", "y", "w", "h"].every((k) => finite(b[k]));

/**
 * The deltas this comparison IMPLIES, in the measurement's source pixels — or null when the record
 * lacks what the derivation needs. This is the number the verdict uses.
 */
export function derivedDelta(c, m) {
  const src = parseResolution(m?.resolution);
  const cap = parseResolution(c?.captureResolution);
  if (!src || !cap || !rect(c?.rendered) || !rect(m?.box)) return null;
  const sx = src.w / cap.w;
  const sy = src.h / cap.h;
  const deltaPx = {
    x: c.rendered.x * sx - m.box.x,
    y: c.rendered.y * sy - m.box.y,
    w: c.rendered.w * sx - m.box.w,
    h: c.rendered.h * sy - m.box.h,
  };
  return {
    deltaPx,
    worstPx: Math.max(...["x", "y", "w", "h"].map((k) => Math.abs(deltaPx[k]))),
    scale: { sx, sy },
  };
}

const round = (n) => Math.round(n * 100) / 100;

/** Everything wrong with one comparison record. Empty means the record may back a verdict. */
export function comparisonProblems(c, i, byId, { root = "." } = {}) {
  const where = `comparisons[${i}]${c?.measurement ? ` (${c.measurement})` : ""}`;
  const p = [];
  if (!named(c?.measurement))
    return [
      `${where}: no \`measurement\` id — a comparison that names no measurement compares against nothing`,
    ];
  const m = byId.get(c.measurement);
  if (!m)
    return [
      `${where}: measurement "${c.measurement}" is not a VALID ui-element record in the ledger — a comparison may not stand on an id the ledger does not carry`,
    ];
  if (norm(c.screen ?? "") !== norm(m.screen) && norm(c.screen ?? "") !== "")
    p.push(
      `${where}: screen "${c.screen}" disagrees with measurement ${m.id}'s screen "${m.screen}"`,
    );
  if (named(c.element) && norm(c.element) !== norm(m.element))
    p.push(
      `${where}: element "${c.element}" disagrees with measurement ${m.id}'s element "${m.element}"`,
    );

  // ── the capture, OPENED ────────────────────────────────────────────────────
  const cap = parseResolution(c.captureResolution);
  if (!named(c.captureResolution))
    p.push(
      `${where}: no \`captureResolution\` — deltas are in the MEASUREMENT's source pixels, so the capture's own resolution is the scale the whole comparison is computed in and cannot be left implicit`,
    );
  else if (!cap)
    p.push(`${where}: captureResolution "${c.captureResolution}" is not a WxH resolution`);
  if (!named(c.capture))
    p.push(
      `${where}: no \`capture\` — a delta with no render behind it is an assertion, not a measurement`,
    );
  else {
    const dim = imageDimensions(join(root, c.capture));
    if (!dim.ok)
      p.push(
        `${where}: \`capture\` "${c.capture}" ${dim.why} — a capture that is not on disk cannot have been compared against, and a named-but-absent file is the shape of every self-certified pass this ledger exists downstream of`,
      );
    else if (cap && (dim.w !== cap.w || dim.h !== cap.h))
      p.push(
        `${where}: \`capture\` "${c.capture}" is ${dim.w}x${dim.h} but captureResolution declares ${cap.w}x${cap.h} — the declared scale is not the scale of the file, so every delta below it is computed in the wrong pixel space`,
      );
  }

  // ── the rendered rect, WHICH THE AUTHOR DOES NOT GET TO TYPE ───────────────
  // It is read out of the capture-time node-rect dump (`ui-node-rects.mjs`) — the same frame as
  // the PNG, in the same pixel space. `rendered` may still be stated, but only as a restatement:
  // it is checked against the dump and never used in its place. That is what makes `deltaPx`
  // DERIVED all the way down instead of derived from an assertion.
  const resolved = resolveRendered(c, { root, captureResolution: cap });
  if (!resolved.ok) p.push(`${where}: ${resolved.why}`);
  const rendered = resolved.ok ? resolved.rect : null;
  if (rendered && cap) {
    const bad = boxOutsideFrame(rendered, c.captureResolution);
    if (bad) p.push(`${where}: the dumped rect for "${c.node}" ${bad}`);
  }
  if (rect(c.rendered) && rendered) {
    const off = ["x", "y", "w", "h"].filter(
      (k) => Math.abs(c.rendered[k] - rendered[k]) > AGREEMENT_PX,
    );
    if (off.length)
      p.push(
        `${where}: the declared \`rendered\`.${off.join("/")} disagrees with the rect the capture's own node-rect dump recorded for "${c.node}" ` +
          `(declared {${["x", "y", "w", "h"].map((k) => `${k}:${round(c.rendered[k])}`).join(", ")}}, dumped {${["x", "y", "w", "h"].map((k) => `${k}:${round(rendered[k])}`).join(", ")}}) — the dump is the measurement and the declaration is a restatement, so a disagreement is the declaration being wrong`,
      );
  } else if (c.rendered !== undefined && c.rendered !== null && !rect(c.rendered)) {
    p.push(
      `${where}: \`rendered\` is present but is not a finite {x,y,w,h} — omit it (the dump supplies it) or state it correctly`,
    );
  }

  // ── the deltas: COMPUTED, and no longer required of the author at all ──────
  // With the rendered rect coming from the dump, `deltaPx` and `worstPx` are fully determined by
  // (measurement box, dumped rect, the two resolutions). So they are no longer REQUIRED fields —
  // there is nothing left for a person to supply, and a field a person cannot get wrong is better
  // than a field that must be checked. They may still be stated, and a statement that disagrees
  // with the computation is refused: restating is allowed, contradicting is not.
  const d = c.deltaPx;
  const derived = rendered ? derivedDelta({ ...c, rendered }, m) : null;
  if (d !== undefined && d !== null) {
    const bad = !rect(d) ? ["x", "y", "w", "h"].filter((k) => !finite(d?.[k])) : [];
    if (bad.length)
      p.push(`${where}: deltaPx.${bad.join("/")} must be finite number(s) of source pixels`);
    else if (derived) {
      const off = ["x", "y", "w", "h"].filter(
        (k) => Math.abs(d[k] - derived.deltaPx[k]) > AGREEMENT_PX,
      );
      if (off.length)
        p.push(
          `${where}: deltaPx.${off.join("/")} disagrees with the delta the CAPTURE's own rect implies ` +
            `(declared {${["x", "y", "w", "h"].map((k) => `${k}:${round(d[k])}`).join(", ")}}, computed {${["x", "y", "w", "h"].map((k) => `${k}:${round(derived.deltaPx[k])}`).join(", ")}} at scale ${round(derived.scale.sx)}x/${round(derived.scale.sy)}y) — the computation is the measurement; omit the field rather than restating it wrongly`,
        );
    }
  }
  if (c.worstPx !== undefined && c.worstPx !== null) {
    if (!finite(c.worstPx))
      p.push(`${where}: \`worstPx\` must be a finite number of source pixels`);
    else if (derived && Math.abs(c.worstPx - derived.worstPx) > AGREEMENT_PX)
      p.push(
        `${where}: worstPx=${c.worstPx} disagrees with the deltas the capture's own rect implies (max |delta| = ${round(derived.worstPx)}) — a hand-written worst case is not a measurement`,
      );
  }

  // A RECORD AND A COMPARISON MUST NOT DISAGREE ABOUT WHAT IS KNOWABLE. The comparison need not
  // restate the reference's uncertainty — the gate derives it — but if it DOES state one it must be
  // the same number. A comparison computed against a narrower uncertainty than the record declares
  // was computed without knowing what the reference could support, and the pass it produces means
  // something different from the one it appears to mean.
  const u = declaredUncertainty(m);
  if (c.referenceUncertaintyPx !== undefined && c.referenceUncertaintyPx !== null) {
    if (!finite(c.referenceUncertaintyPx))
      p.push(`${where}: \`referenceUncertaintyPx\` must be a finite number of source pixels`);
    else if (!u)
      p.push(
        `${where}: declares referenceUncertaintyPx=${c.referenceUncertaintyPx} while measurement ${m.id} declares NO uncertainty (${UNCERTAINTY_FIELDS.join(" / ")}) — a comparison may not invent slack the record does not claim`,
      );
    else if (Math.abs(c.referenceUncertaintyPx - u.px) > AGREEMENT_PX)
      p.push(
        `${where}: declares referenceUncertaintyPx=${c.referenceUncertaintyPx} while measurement ${m.id} declares ${u.px} (${u.field}) — the record and the comparison disagree about what is knowable, and the comparison does not get to pick`,
      );
  }
  if (m.colour != null && !finite(c.colourDeltaMax))
    p.push(
      `${where}: measurement ${m.id} declares a colour, so the comparison must report \`colourDeltaMax\` (per channel, 0-255) — a declared property that nothing checks is a column of nulls that reads as rigour`,
    );
  if (m.fontSizePx != null && !finite(c.fontSizeDeltaPx))
    p.push(
      `${where}: measurement ${m.id} declares a font size, so the comparison must report \`fontSizeDeltaPx\``,
    );
  return p;
}

/**
 * Every comparison keyed by the measurement it is of, carrying its DERIVED deltas.
 * Malformed records are NOT indexed. A DUPLICATE is not indexed either: two records for one
 * measurement used to overwrite in a Map, so the last one silently decided the verdict and the
 * first was neither used nor reported.
 */
export function comparisonIndex(doc, byId, { root = "." } = {}) {
  const list = Array.isArray(doc?.comparisons) ? doc.comparisons : [];
  const problems = [];
  const byMeasurement = new Map();
  const firstAt = new Map();
  for (const [i, c] of list.entries()) {
    if (named(c?.measurement) && firstAt.has(c.measurement)) {
      problems.push(
        `comparisons[${i}] (${c.measurement}): duplicate comparison for a measurement already compared at comparisons[${firstAt.get(c.measurement)}] — two records for one element cannot both be the comparison, and the later one used to silently overwrite the earlier`,
      );
      byMeasurement.delete(c.measurement);
      continue;
    }
    if (named(c?.measurement)) firstAt.set(c.measurement, i);
    const p = comparisonProblems(c, i, byId, { root });
    if (p.length) {
      problems.push(...p);
      continue;
    }
    // The indexed record carries the DUMPED rect and the deltas computed from it — never whatever
    // the file happened to say. A verdict downstream reads `derived`, so there is no path by which
    // a typed number reaches a tolerance check.
    const m = byId.get(c.measurement);
    const rendered = resolveRendered(c, {
      root,
      captureResolution: parseResolution(c.captureResolution),
    }).rect;
    byMeasurement.set(c.measurement, {
      ...c,
      rendered,
      derived: derivedDelta({ ...c, rendered }, m),
    });
  }
  return { byMeasurement, problems, total: list.length };
}

export const TEMPLATE = {
  schemaVersion: 1,
  note: "One record per element, naming the ui-element measurement it is a comparison OF. NOTHING HERE IS A NUMBER YOU TYPE. `capture` must exist and its own pixel dimensions must equal `captureResolution`; `renderedFrom` is the node-rect dump written beside that PNG at capture time (run-capture.mjs emits it), and `node` says which node in it. The rendered rect is READ from that dump, and deltaPx/worstPx are COMPUTED from it against the measurement's box, scaled per-axis by source/capture resolution. deltaPx and worstPx are optional restatements — state them and they are checked, omit them and nothing is lost. Every delta and every tolerance is in the MEASUREMENT's SOURCE pixels.",
  comparisons: [
    {
      screen: "P1",
      element: "Refill button",
      measurement: "M-002",
      capture: "Game/screenshots/p1-more-lives.png",
      captureResolution: "720x1280",
      renderedFrom: "Game/screenshots/p1-more-lives.rects.json",
      node: "RefillButton",
    },
  ],
};
