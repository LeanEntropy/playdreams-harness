// The sprite record (plan 2026-11-20 §6.2): the committed source of truth for one sprite. Pure — no
// fs. validateSprite checks the shape and the cross-references (states → pool → sources) and
// refuses anything it does not know: an unknown format or version is never silently converted.
import { assertId, StoreError } from "./sprite-studio-ids.mjs";

export const SPRITE_FORMAT = "pd-sprite";
export const SPRITE_VERSION = 1;
export const DIRECTIONS = ["forward", "reverse", "pingpong", "pingpong_reverse"];
export const SPRITE_KINDS = ["character", "effect", "prop"];
export const ANCHOR_TYPES = ["foot", "center", "custom"];
export const EXPORT_ENGINES = ["godot", "unity", "phaser", "aseprite"];
export const ADOPT_VIA = [
  "sheet-json",
  "aseprite",
  "spriteframes",
  "atlas",
  "grid-json",
  "config",
  "unity-meta",
  "manual",
];
export const MAX_DURATION_MS = 60_000;

const SHA_RE = /^[0-9a-f]{64}$/;
const FRAME_ID_RE = /^f-[0-9a-f]{16}$/;
const SOURCE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

const bad = (message) => {
  throw new StoreError("BAD_SPRITE", message);
};
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v, min, max = Number.MAX_SAFE_INTEGER) =>
  Number.isInteger(v) && v >= min && v <= max;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isPos = (v) => isNum(v) && v > 0;
const str = (v, what) => {
  if (typeof v !== "string") bad(`${what} must be a string`);
};
const obj = (v, what) => {
  if (!isObj(v)) bad(`${what} must be an object`);
};
const oneOf = (v, list, what) => {
  if (!list.includes(v)) bad(`${what} must be one of ${list.join(", ")}; got ${JSON.stringify(v)}`);
};
const sha = (v, what) => {
  if (typeof v !== "string" || !SHA_RE.test(v)) bad(`${what} must be a sha256 (64 lowercase hex)`);
};
const pathStr = (v, what) => {
  str(v, what);
  if (!v || v.includes("\\") || v.split("/").includes("..")) bad(`${what} is not a clean path`);
};

/** "f-" + the first 16 hex of a PNG's sha256: the pool key of that frame. */
export function frameIdOf(sha256) {
  sha(sha256, "a frame sha256");
  return `f-${sha256.slice(0, 16)}`;
}

function checkPivot(p, what) {
  obj(p, what);
  if (!isNum(p.x) || !isNum(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1)
    bad(`${what}.x and .y must be numbers in 0..1`);
  oneOf(p.anchorType, ANCHOR_TYPES, `${what}.anchorType`);
}

function checkSource(id, s) {
  const w = `sources.${id}`;
  if (!SOURCE_ID_RE.test(id)) bad(`${w}: a source id must match ${SOURCE_ID_RE.source}`);
  obj(s, w);
  oneOf(s.kind, ["video"], `${w}.kind`);
  pathStr(s.path, `${w}.path`);
  sha(s.sha256, `${w}.sha256`);
  if ("local" in s && typeof s.local !== "boolean") bad(`${w}.local must be a boolean`);
  if (s.artId != null) str(s.artId, `${w}.artId`);
  if (s.generation != null) obj(s.generation, `${w}.generation`);
}

function checkFrame(id, f, sources) {
  const w = `frames.${id}`;
  if (!FRAME_ID_RE.test(id)) bad(`${w}: a frame id is f- plus 16 hex`);
  obj(f, w);
  sha(f.sha256, `${w}.sha256`);
  if (frameIdOf(f.sha256) !== id) bad(`${w}: the frame id is not the frame id of its sha256`);
  if (f.file !== `frames/${id}.png`) bad(`${w}.file must be frames/${id}.png`);
  if (!isInt(f.w, 1) || !isInt(f.h, 1)) bad(`${w}.w and .h must be positive integers`);
  if (f.from != null) {
    obj(f.from, `${w}.from`);
    if (!(f.from.source in sources)) bad(`${w}.from.source names no source`);
    if (!isInt(f.from.index, 0)) bad(`${w}.from.index must be a non-negative integer`);
  }
  if (f.trim != null) {
    obj(f.trim, `${w}.trim`);
    for (const k of ["x", "y", "w", "h", "sourceW", "sourceH"])
      if (!isInt(f.trim[k], 0)) bad(`${w}.trim.${k} must be a non-negative integer`);
  }
}

function checkState(s, i, pool, sources) {
  const w = `states[${i}]`;
  obj(s, w);
  str(s.name, `${w}.name`);
  if (!s.name.trim()) bad(`${w}.name is empty`);
  if (typeof s.loop !== "boolean") bad(`${w}.loop must be a boolean`);
  if (s.repeat != null && !isInt(s.repeat, 0)) bad(`${w}.repeat must be null or an integer`);
  oneOf(s.direction, DIRECTIONS, `${w}.direction`);
  if (!isPos(s.fps)) bad(`${w}.fps must be a positive number`);
  if (s.source != null) {
    obj(s.source, `${w}.source`);
    if (!(s.source.ref in sources)) bad(`${w}.source.ref names no source`);
    for (const k of ["inSec", "outSec"])
      if (!isNum(s.source[k]) || s.source[k] < 0) bad(`${w}.source.${k} must be seconds`);
    if (s.source.outSec < s.source.inSec) bad(`${w}.source.outSec is before inSec`);
    if (!isPos(s.source.sampledFps)) bad(`${w}.source.sampledFps must be positive`);
  }
  if (!Array.isArray(s.frames) || s.frames.length === 0)
    bad(`${w}.frames must be a non-empty list`);
  for (const [j, e] of s.frames.entries()) {
    obj(e, `${w}.frames[${j}]`);
    if (!Object.hasOwn(pool, e.frame)) bad(`${w}.frames[${j}].frame is not in the pool`);
    if (!isInt(e.durationMs, 1, MAX_DURATION_MS))
      bad(`${w}.frames[${j}].durationMs must be an integer 1..${MAX_DURATION_MS}`);
  }
  if (!Array.isArray(s.events)) bad(`${w}.events must be a list`);
  for (const [j, ev] of s.events.entries()) {
    obj(ev, `${w}.events[${j}]`);
    str(ev.name, `${w}.events[${j}].name`);
    if (!isInt(ev.pos, 0, s.frames.length - 1)) bad(`${w}.events[${j}].pos is outside the state`);
  }
  if (s.pivot != null) checkPivot(s.pivot, `${w}.pivot`);
}

function checkLists(doc) {
  if (!Array.isArray(doc.exports)) bad("exports must be a list");
  for (const [i, x] of doc.exports.entries()) {
    obj(x, `exports[${i}]`);
    oneOf(x.engine, EXPORT_ENGINES, `exports[${i}].engine`);
    if (!Array.isArray(x.files)) bad(`exports[${i}].files must be a list`);
  }
  if (!Array.isArray(doc.adoptedFrom)) bad("adoptedFrom must be a list");
  for (const [i, a] of doc.adoptedFrom.entries()) {
    obj(a, `adoptedFrom[${i}]`);
    pathStr(a.path, `adoptedFrom[${i}].path`);
    sha(a.sha256, `adoptedFrom[${i}].sha256`);
    oneOf(a.via, ADOPT_VIA, `adoptedFrom[${i}].via`);
  }
}

/** `doc` when it is a valid version-1 pd-sprite record; StoreError("BAD_SPRITE") otherwise. */
export function validateSprite(doc) {
  obj(doc, "the sprite record");
  if (doc.format !== SPRITE_FORMAT) bad(`unknown sprite format ${JSON.stringify(doc.format)}`);
  if (doc.version !== SPRITE_VERSION) bad(`unknown sprite version ${JSON.stringify(doc.version)}`);
  try {
    assertId(doc.id, "the sprite id");
  } catch (e) {
    bad(e.message);
  }
  if (!isInt(doc.rev, 0)) bad("rev must be a non-negative integer");
  str(doc.displayName, "displayName");
  oneOf(doc.kind, SPRITE_KINDS, "kind");
  obj(doc.canvas, "canvas");
  if (!isInt(doc.canvas.width, 1) || !isInt(doc.canvas.height, 1))
    bad("canvas width and height must be positive integers");
  checkPivot(doc.pivot, "pivot");
  if (doc.pixelsPerUnit != null && !isPos(doc.pixelsPerUnit))
    bad("pixelsPerUnit must be null or a positive number");
  obj(doc.identity, "identity");
  if (doc.identity.reference != null) {
    obj(doc.identity.reference, "identity.reference");
    pathStr(doc.identity.reference.path, "identity.reference.path");
    sha(doc.identity.reference.sha256, "identity.reference.sha256");
  }
  obj(doc.sources, "sources");
  for (const [id, s] of Object.entries(doc.sources)) checkSource(id, s);
  obj(doc.frames, "frames");
  for (const [id, f] of Object.entries(doc.frames)) checkFrame(id, f, doc.sources);
  if (!Array.isArray(doc.states)) bad("states must be a list");
  const names = new Set();
  for (const [i, s] of doc.states.entries()) {
    checkState(s, i, doc.frames, doc.sources);
    if (names.has(s.name)) bad(`two states are named "${s.name}"`);
    names.add(s.name);
  }
  checkLists(doc);
  obj(doc.lineage, "lineage");
  if (!Array.isArray(doc.lineage.parents)) bad("lineage.parents must be a list");
  if (doc.cost != null) obj(doc.cost, "cost");
  return doc;
}
