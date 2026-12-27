import { readFileSync, writeFileSync } from "node:fs";

// The SLOT CONTRACT (plan v2 I3). A slot is a replaceable semantic asset on one
// screen: a size, a pivot, content bounds, a representation, and — the part the
// adversarial review added — an explicit LIFECYCLE STATE.
//
// Why the state exists: template geometry and reference-measured geometry are
// both "a number in a JSON file" and are NOT the same evidence. v1's failure was
// presenting the first as the second. A slot only counts toward the structural
// requirement at `measured-reference` or later, and promotion to that state is
// refused unless a reference claim id actually backs it.
//
// Validation covers SEMANTIC properties (size, pivot, content bounds, optical
// alignment, states, duration) SEPARATELY from engine packaging (atlas rects,
// import metadata), which is generated and may change freely.

export const SLOT_STATES = [
  "provisional-template", // geometry from the template — NOT from the reference
  "measured-reference", // a reference measurement backs it
  "implemented", // wired into the build
  "replacement-locked", // real art landed and validated; geometry frozen
];

// Representation is a FIRST-CLASS CHOICE, not a deviation. Frame count is locked
// only when frame animation is deliberately chosen; a tween has no frame count
// to violate, so asserting one against it is a category error.
export const REPRESENTATIONS = ["static", "frames", "tween", "skeletal", "shader"];

// WHAT A SLOT CAN RECEIVE — the field the art stage added, and the one that
// catches the failure the whole stage exists to prevent. A tile whose symbol is
// drawn with `draw_string` has a symbol, a size and a pivot, and looks for all
// the world like a slot; but no file can be dropped into it. Recording what a
// slot ACCEPTS makes "you would have to rewrite the entity" a decidable check
// instead of something a reader has to notice.
export const ACCEPTS = ["image", "text", "code-drawn"];

// The KIND of asset a slot receives. A 9-slice needs slice insets, an atlas
// region needs a rect, a tiled fill needs a repeat mode — none of which a plain
// texture reference carries. Treating them all as "a PNG" is how a real asset
// arrives and does not fit.
export const ASSET_KINDS = [
  "plain-sprite",
  "nine-slice",
  "tiled",
  "atlas-region",
  "mesh-texture",
  "none",
];

export const stateRank = (s) => SLOT_STATES.indexOf(s);

// The whole point of the lifecycle: a provisional slot is not evidence.
export function satisfiesStructuralRequirement(slot) {
  return stateRank(slot?.state) >= stateRank("measured-reference");
}

const isInt = (n) => Number.isInteger(n);
const isPosInt = (n) => isInt(n) && n > 0;
const isFrac = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;

function validateGeometry(slot, errors) {
  const c = slot.canvas;
  if (!c || !isPosInt(c.w) || !isPosInt(c.h)) {
    errors.push(`${slot.id}: canvas must be {w,h} positive integers`);
  }
  const p = slot.pivot;
  if (!p || !isFrac(p.x) || !isFrac(p.y)) {
    errors.push(`${slot.id}: pivot must be {x,y} normalized to 0..1`);
  }
  const b = slot.contentBounds;
  if (b !== undefined) {
    if (!isInt(b.x) || !isInt(b.y) || !isPosInt(b.w) || !isPosInt(b.h)) {
      errors.push(`${slot.id}: contentBounds must be integer {x,y,w,h} with positive extent`);
    } else if (c && isPosInt(c.w) && isPosInt(c.h)) {
      if (b.x < 0 || b.y < 0 || b.x + b.w > c.w || b.y + b.h > c.h) {
        errors.push(
          `${slot.id}: contentBounds ${b.x},${b.y},${b.w},${b.h} escapes canvas ${c.w}x${c.h}`,
        );
      }
    }
  }
}

function validateRepresentation(slot, errors) {
  if (!REPRESENTATIONS.includes(slot.representation)) {
    errors.push(`${slot.id}: representation must be one of ${REPRESENTATIONS.join(" | ")}`);
  }
  if (slot.frameCount !== undefined) {
    if (slot.representation !== "frames") {
      errors.push(
        `${slot.id}: frameCount is declared but representation is "${slot.representation}" — ` +
          `frame count is locked ONLY when frame animation is deliberately chosen`,
      );
    } else if (!isPosInt(slot.frameCount)) {
      errors.push(`${slot.id}: frameCount must be a positive integer`);
    }
  }
  if (slot.durationS !== undefined && !(typeof slot.durationS === "number" && slot.durationS > 0)) {
    errors.push(`${slot.id}: durationS must be a positive number when declared`);
  }
}

// Evidence discipline. `measuredFrom` names the reference claim ids the geometry
// came from; `derivation` states any assumption the measurement needed. A claim
// that the trace refused (`unknown: true`) may NOT back a promotion — that is
// precisely the fabrication the refusal exists to prevent.
function validateEvidence(slot, errors, claimIndex) {
  const promoted = stateRank(slot.state) >= stateRank("measured-reference");
  const from = slot.measuredFrom;
  if (from !== undefined && !Array.isArray(from)) {
    errors.push(`${slot.id}: measuredFrom must be an array of claim ids`);
    return;
  }
  if (!promoted) return;
  if (!from?.length) {
    errors.push(
      `${slot.id}: state "${slot.state}" requires measuredFrom[] — a slot cannot be promoted ` +
        `past provisional-template without a reference claim backing its geometry`,
    );
    return;
  }
  if (!slot.contentBounds) {
    errors.push(
      `${slot.id}: state "${slot.state}" requires contentBounds (matching canvas dimensions alone do not guarantee an unshifted game)`,
    );
  }
  if (!claimIndex) return;
  for (const id of from) {
    const claim = claimIndex.get(id);
    if (!claim)
      errors.push(`${slot.id}: measuredFrom cites "${id}", absent from the reference trace`);
    else if (claim.unknown) {
      errors.push(
        `${slot.id}: measuredFrom cites "${id}", which the trace REFUSED (${claim.reason ?? "unknown"}) — ` +
          `a refusal is not a measurement`,
      );
    }
  }
}

// Composition: which entity this slot is a piece of, where it sits in that
// entity's draw order, what it accepts and what kind of asset it is. Required
// from `measured-reference` on, because a slot promoted on reference evidence is
// claiming to be replaceable — and replaceability is exactly these four facts.
function validateComposition(slot, errors) {
  const promoted = stateRank(slot.state) >= stateRank("measured-reference");
  if (slot.accepts !== undefined && !ACCEPTS.includes(slot.accepts)) {
    errors.push(`${slot.id}: accepts must be one of ${ACCEPTS.join(" | ")}`);
  }
  if (slot.assetKind !== undefined && !ASSET_KINDS.includes(slot.assetKind)) {
    errors.push(`${slot.id}: assetKind must be one of ${ASSET_KINDS.join(" | ")}`);
  }
  if (slot.layer !== undefined && !Number.isInteger(slot.layer)) {
    errors.push(`${slot.id}: layer must be an integer draw order`);
  }
  if (
    slot.variantCount !== undefined &&
    !(Number.isInteger(slot.variantCount) && slot.variantCount > 0)
  ) {
    errors.push(
      `${slot.id}: variantCount must be a positive integer (how many DISTINCT files this one slot takes)`,
    );
  }
  if (slot.assetKind === "nine-slice") {
    const m = slot.sliceInsets;
    const ok =
      m && ["left", "top", "right", "bottom"].every((k) => Number.isInteger(m[k]) && m[k] >= 0);
    if (!ok) {
      errors.push(
        `${slot.id}: assetKind "nine-slice" requires integer sliceInsets {left,top,right,bottom} — ` +
          `a sliced asset dropped into a flat texture reference stretches its corners`,
      );
    }
  } else if (slot.sliceInsets !== undefined) {
    errors.push(`${slot.id}: sliceInsets are declared but assetKind is "${slot.assetKind}"`);
  }
  if (!promoted) return;
  if (slot.accepts === undefined) {
    errors.push(
      `${slot.id}: state "${slot.state}" requires accepts — a slot that does not say whether a FILE ` +
        `can be dropped into it is not evidence of replaceability`,
    );
  }
  if (slot.assetKind === undefined) {
    errors.push(`${slot.id}: state "${slot.state}" requires assetKind`);
  }
}

export function indexClaims(trace) {
  return new Map((trace?.claims ?? []).map((c) => [c.id, c]));
}

export function validateSlot(slot, { claimIndex } = {}) {
  const errors = [];
  if (!slot || typeof slot !== "object") return { ok: false, errors: ["slot must be an object"] };
  if (typeof slot.id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slot.id)) {
    errors.push(`slot id must be kebab-case: ${JSON.stringify(slot.id)}`);
  }
  if (typeof slot.screen !== "string" || !slot.screen)
    errors.push(`${slot.id}: screen is required`);
  if (!SLOT_STATES.includes(slot.state)) {
    errors.push(`${slot.id}: state must be one of ${SLOT_STATES.join(" | ")}`);
  }
  validateGeometry(slot, errors);
  validateRepresentation(slot, errors);
  validateComposition(slot, errors);
  validateEvidence(slot, errors, claimIndex);
  return { ok: errors.length === 0, errors };
}

export function validateSlots(doc, { trace } = {}) {
  const errors = [];
  const slots = doc?.slots;
  if (!Array.isArray(slots))
    return { ok: false, errors: ["slots document must carry a slots[] array"] };
  const seen = new Set();
  const claimIndex = trace ? indexClaims(trace) : undefined;
  for (const s of slots) {
    if (seen.has(s?.id)) errors.push(`duplicate slot id: ${s.id}`);
    seen.add(s?.id);
    errors.push(...validateSlot(s, { claimIndex }).errors);
  }
  return { ok: errors.length === 0, errors };
}

// Promotion is the one place the lifecycle bites, so it refuses rather than
// coerces: no skipping states forward, no silent demotion, no promotion past
// provisional-template without evidence.
export function promote(slot, toState, { claimIndex } = {}) {
  const from = stateRank(slot.state);
  const to = stateRank(toState);
  if (to === -1) throw new Error(`unknown slot state "${toState}"`);
  if (to < from) throw new Error(`${slot.id}: refusing to demote ${slot.state} -> ${toState}`);
  if (to > from + 1) {
    throw new Error(
      `${slot.id}: refusing to skip ${SLOT_STATES.slice(from + 1, to).join(", ")} (${slot.state} -> ${toState})`,
    );
  }
  const next = { ...slot, state: toState };
  const { ok, errors } = validateSlot(next, { claimIndex });
  if (!ok) throw new Error(`${slot.id}: cannot promote to ${toState}: ${errors.join("; ")}`);
  return next;
}

export function slotReport(doc) {
  const slots = doc?.slots ?? [];
  const byState = Object.fromEntries(SLOT_STATES.map((s) => [s, 0]));
  for (const s of slots) if (byState[s.state] !== undefined) byState[s.state] += 1;
  const structural = slots.filter(satisfiesStructuralRequirement).map((s) => s.id);
  const provisional = slots.filter((s) => !satisfiesStructuralRequirement(s)).map((s) => s.id);
  // How many DISTINCT FILES the contract can absorb without a code change: a
  // symbol slot that takes 42 images is one slot and forty-two droppable assets,
  // and reporting only the slot count hides the difference.
  const imageSlots = slots.filter((s) => s.accepts === "image");
  return {
    total: slots.length,
    byState,
    satisfyStructuralRequirement: structural,
    // Reported separately and by name: these are NOT evidence about the reference.
    provisionalOnly: provisional,
    imageSlots: imageSlots.length,
    nonImageSlots: slots.filter((s) => s.accepts && s.accepts !== "image").map((s) => s.id),
    droppableAssets: imageSlots.reduce((a, s) => a + (s.variantCount ?? 1), 0),
    entities: [...new Set(slots.map((s) => s.entity).filter(Boolean))],
  };
}

export const loadSlots = (path, readFn = readFileSync) => JSON.parse(readFn(path, "utf8"));
export const saveSlots = (path, doc, writeFn = writeFileSync) =>
  writeFn(path, `${JSON.stringify(doc, null, 2)}\n`);
