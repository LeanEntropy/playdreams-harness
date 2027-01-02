// PURE Phaser 4 emitter for ONE neutral sheet — deterministic, byte-stable (same sheet in →
// byte-identical JSON out; no timestamps, no host paths). Two artifacts:
//   phaserAtlas(meta) → a JSON Hash atlas whose frames ARE the sheet's rects, keyed <action>_<index>.
//   phaserAnim(meta)  → one animation config whose frame list follows the sheet's play `order`
//                       (holds preserved), frameRate = fps, repeat = -1 for a loop else 0.
// Phaser texture space is top-left origin, exactly like the neutral sheet, so a frame rect is the
// sheet rect verbatim (no Y-flip) and the pivot is the sheet's normalized pivot as-is.
export const PHASER_EMITTER_VERSION = 1;

/** The atlas texture key a sheet loads under (`this.load.atlas(<action>, png, json)`). */
export const phaserTextureKey = (meta) => meta.name;
export const frameName = (meta, index) => `${meta.name}_${index}`;

export function phaserAtlas(meta) {
  const frames = {};
  for (const f of meta.frames)
    frames[frameName(meta, f.index)] = {
      frame: { x: f.x, y: f.y, w: f.w, h: f.h },
      rotated: false,
      trimmed: false,
      sourceSize: { w: f.w, h: f.h },
      spriteSourceSize: { x: 0, y: 0, w: f.w, h: f.h },
      pivot: { x: meta.pivot.x, y: meta.pivot.y },
    };
  return {
    frames,
    meta: {
      app: "playdreams-sprite-studio",
      version: String(PHASER_EMITTER_VERSION),
      image: meta.page.image,
      format: "RGBA8888",
      size: { w: meta.sheetWidth, h: meta.sheetHeight },
      scale: "1",
    },
  };
}

// Phaser plays a frame for 1000 / frameRate PLUS its own `duration`, so a position lasting ms gets
// duration = ms − 1000 / fps. Only a sheet with `durationsMs` adds the key (untimed is byte-identical).
function frameEntry(meta, key, i, pos) {
  const entry = { key, frame: frameName(meta, i) };
  const d = meta.durationsMs;
  if (Array.isArray(d) && d.length === meta.order.length) entry.duration = d[pos] - 1000 / meta.fps;
  return entry;
}

export function phaserAnim(meta) {
  const key = phaserTextureKey(meta);
  const anim = {
    key: meta.name,
    type: "frame",
    frames: meta.order.map((i, pos) => frameEntry(meta, key, i, pos)),
    frameRate: meta.fps,
    repeat: meta.loop ? -1 : 0,
  };
  // Events ride as an `events` array on the anim config — { name, index } where index is the play-
  // order position the marker fires on. Phaser ignores config keys it does not know, so this is inert
  // for playback and read by game code; it is added ONLY when the sheet has events, so an eventless
  // anim (and the whole anims file) is byte-identical to before this existed.
  if (Array.isArray(meta.events) && meta.events.length)
    anim.events = meta.events.map((e) => ({ name: e.name, index: e.pos }));
  return anim;
}

/** The character's whole animation file: `{ anims: [...] }`, one entry per sheet, sorted by key so
 *  the file is stable across export order. Phaser's `load.animation()` consumes this shape. */
export function phaserAnimsFile(metas) {
  const anims = [...metas]
    .map(phaserAnim)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { anims };
}
