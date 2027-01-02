// Pure emitters from the sprite record (plan 2026-11-20 §6.1-6.2, S4). The record stores direction
// and never bakes it; each emitter bakes only what its target lacks: Godot SpriteFrames has no
// direction (all four baked), Phaser has yoyo (reverse baked, pingpong → yoyo), Aseprite has all
// four (nothing baked). durationMs is the per-frame truth; the duration math agrees with the store
// emitters: Godot relative = ms × fps / 1000, Phaser duration = ms − 1000 / fps. Nothing here reads
// the disk or changes the record.
import { StoreError } from "./sprite-studio-ids.mjs";

export const RECORD_EMITTER_VERSION = 1;

const REVERSED = new Set(["reverse", "pingpong_reverse"]);
const PING = new Set(["pingpong", "pingpong_reverse"]);
const range = (n) => Array.from({ length: n }, (_, i) => i);

/**
 * Positions of a state's frames in play order. A ping-pong goes out and back; a looping one stops
 * short of its first frame (the loop plays it next), a one-shot comes back to it.
 */
function playPositions({ direction, loop, frames }) {
  const n = frames.length;
  const leg = REVERSED.has(direction) ? range(n).reverse() : range(n);
  if (!PING.has(direction) || n < 2) return leg;
  const back = leg.slice(loop ? 1 : 0, -1).reverse();
  return [...leg, ...back];
}

/** The state's frame entries ({ frame, durationMs }) in play order, every direction baked. */
export function bakeOrder(state) {
  return playPositions(state).map((p) => ({ ...state.frames[p] }));
}

/** [{ name, speed, loop, frames: [{ frame, duration }] }] — duration is relative to 1 / speed. */
export function toGodotAnimations(doc) {
  return doc.states.map((s) => ({
    name: s.name,
    speed: s.fps,
    loop: s.loop,
    frames: bakeOrder(s).map((e) => ({ frame: e.frame, duration: (e.durationMs * s.fps) / 1000 })),
  }));
}

/** Plays of a one-shot state (Aseprite's tag `repeat`): the record's repeat, at least once. */
const playsOf = (s) => (Number.isInteger(s.repeat) && s.repeat > 0 ? s.repeat : 1);

/**
 * { anims } for Phaser's load.animation(): atlas frames are named by pool frame id under
 * `atlasKey`. Reverse is baked, pingpong rides on yoyo, repeat -1 loops, a one-shot played n times
 * repeats n − 1 more. Events carry their play-order index after the bake.
 */
export function toPhaserAnims(doc, atlasKey) {
  const anims = doc.states.map((s) => {
    const n = s.frames.length;
    const rev = REVERSED.has(s.direction);
    const order = rev ? range(n).reverse() : range(n);
    const anim = {
      key: s.name,
      type: "frame",
      frames: order.map((p) => ({
        key: atlasKey,
        frame: s.frames[p].frame,
        duration: s.frames[p].durationMs - 1000 / s.fps,
      })),
      frameRate: s.fps,
      repeat: s.loop ? -1 : playsOf(s) - 1,
    };
    if (PING.has(s.direction)) anim.yoyo = true;
    if (s.events.length)
      anim.events = s.events.map((e) => ({ name: e.name, index: rev ? n - 1 - e.pos : e.pos }));
    return anim;
  });
  return { anims };
}

/**
 * A grid layout of the record's frame pool for one sheet image: every pool frame once, in pool
 * order, in cells as large as the largest frame. → { image, size: { w, h }, rects: { id: rect } }.
 */
export function recordPacking(doc, image) {
  const pool = Object.entries(doc.frames);
  const cellW = Math.max(1, ...pool.map(([, f]) => f.w));
  const cellH = Math.max(1, ...pool.map(([, f]) => f.h));
  const columns = Math.max(1, Math.ceil(Math.sqrt(pool.length)));
  const rows = Math.max(1, Math.ceil(pool.length / columns));
  const rects = {};
  for (const [i, [id, f]] of pool.entries())
    rects[id] = { x: (i % columns) * cellW, y: Math.floor(i / columns) * cellH, w: f.w, h: f.h };
  return { image, size: { w: columns * cellW, h: rows * cellH }, rects };
}

function asepriteFrame(doc, packing, entry, filename) {
  const rect = packing.rects[entry.frame];
  if (!rect) throw new StoreError("BAD_FIELD", `frame ${entry.frame} is not in the packing`);
  const t = doc.frames[entry.frame].trim;
  return {
    filename,
    frame: { ...rect },
    rotated: false,
    trimmed: Boolean(t),
    spriteSourceSize: t ? { x: t.x, y: t.y, w: t.w, h: t.h } : { x: 0, y: 0, w: rect.w, h: rect.h },
    sourceSize: t ? { w: t.sourceW, h: t.sourceH } : { w: rect.w, h: rect.h },
    duration: entry.durationMs,
  };
}

/**
 * Aseprite JSON (array frames): one frame per record entry, states in order, each state one
 * frameTag over its own frames with its direction as stored. A looping tag has no `repeat`
 * (Aseprite loops it); a one-shot names its plays. The pivot is one slice over the canvas.
 */
export function toAsepriteJson(doc, packing) {
  const frames = [];
  const frameTags = [];
  for (const s of doc.states) {
    const from = frames.length;
    for (const [j, e] of s.frames.entries())
      frames.push(asepriteFrame(doc, packing, e, `${doc.id} ${s.name} ${j}`));
    const tag = { name: s.name, from, to: frames.length - 1, direction: s.direction };
    tag.color = "#000000ff";
    if (!s.loop) tag.repeat = String(playsOf(s));
    frameTags.push(tag);
  }
  const { width, height } = doc.canvas;
  const pivot = { x: Math.round(doc.pivot.x * width), y: Math.round(doc.pivot.y * height) };
  return {
    frames,
    meta: {
      app: "playdreams-sprite-record",
      version: String(RECORD_EMITTER_VERSION),
      image: packing.image,
      format: "RGBA8888",
      size: { ...packing.size },
      scale: "1",
      frameTags,
      layers: [],
      slices: [
        {
          name: "pivot",
          color: "#0000ffff",
          keys: [{ frame: 0, bounds: { x: 0, y: 0, w: width, h: height }, pivot }],
        },
      ],
    },
  };
}
