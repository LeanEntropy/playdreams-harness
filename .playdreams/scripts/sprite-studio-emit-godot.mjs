// Pure: `sprite-studio-neutral` metadata → a Godot 4 SpriteFrames resource (spec 5.11). One AtlasTexture per
// cell, one frame entry per play-order position (a hold repeats a texture, never pixels), speed from
// fps, loop from the sheet. Deterministic: animations sorted by name, integer rects, float speed,
// forward-slash res:// paths, no timestamps, no host paths.
export const GODOT_EMITTER_VERSION = 1;
export const godotSpritesRel = (characterId) => `art/sprites/${characterId}`;

const float = (n) => (Number.isInteger(n) ? `${n}.0` : Number(n).toFixed(6));
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
// A sheet's optional `durationsMs` (one per play-order position). Godot's frame duration is RELATIVE
// to 1 / speed, so a position lasting ms becomes ms × fps / 1000; no durations keeps every 1.0.
const timedOrder = (meta) =>
  Array.isArray(meta.durationsMs) && meta.durationsMs.length === meta.order.length
    ? meta.durationsMs
    : null;

// SpriteFrames has no native per-frame event slot, so events ride as one resource metadata entry:
// `metadata/sprite_studio_events`, a Dictionary keyed by animation name → an Array of
// { "name", "position" } dicts (position is the play-order index). A game reads it with
// `sprite_frames.get_meta("sprite_studio_events")` and fires the named event when the
// AnimatedSprite2D reaches that frame. Only animations WITH events appear; no events anywhere →
// no metadata line at all, so an eventless resource is byte-identical to before this existed.
export function godotEventsMeta(sortedSheets) {
  const withEvents = sortedSheets.filter((m) => Array.isArray(m.events) && m.events.length);
  if (!withEvents.length) return null;
  const entries = withEvents.map((m) => {
    const evs = m.events.map((e) => `{\n"name": "${e.name}",\n"position": ${e.pos}\n}`).join(", ");
    return `"${m.name}": [${evs}]`;
  });
  return `metadata/sprite_studio_events = {\n${entries.join(",\n")}\n}`;
}

// `spritesRel` is the destination folder the sheet PNGs are written to, relative to the game root;
// the res:// paths in the emitted resource must match it. It defaults to the per-character default so
// existing callers (and byte-stability) are unchanged.
export function spriteFramesTres({
  characterId,
  sheets,
  spritesRel = godotSpritesRel(characterId),
}) {
  const ext = [];
  const subs = [];
  const anims = [];
  const sorted = [...sheets].sort(byName);
  for (let s = 0; s < sorted.length; s++) {
    const meta = sorted[s];
    const extId = `${s + 1}_${meta.name}`;
    ext.push(
      `[ext_resource type="Texture2D" path="res://${spritesRel}/${meta.page.image}" id="${extId}"]`,
    );
    for (const f of meta.frames)
      subs.push(
        `[sub_resource type="AtlasTexture" id="AtlasTexture_${meta.name}_${f.index}"]\natlas = ExtResource("${extId}")\nregion = Rect2(${f.x}, ${f.y}, ${f.w}, ${f.h})\nfilter_clip = true`,
      );
    const timed = timedOrder(meta);
    const refs = meta.order.map(
      (i, p) =>
        `{\n"duration": ${timed ? float((timed[p] * meta.fps) / 1000) : "1.0"},\n"texture": SubResource("AtlasTexture_${meta.name}_${i}")\n}`,
    );
    anims.push(
      `{\n"frames": [${refs.join(", ")}],\n"loop": ${meta.loop ? "true" : "false"},\n"name": &"${meta.name}",\n"speed": ${float(meta.fps)}\n}`,
    );
  }
  const blocks = [...ext, ...subs].flatMap((b) => [b, ""]);
  const eventsMeta = godotEventsMeta(sorted);
  return [
    `[gd_resource type="SpriteFrames" load_steps=${ext.length + subs.length + 1} format=3]`,
    "",
    ...blocks,
    "[resource]",
    `animations = [${anims.join(", ")}]`,
    ...(eventsMeta ? [eventsMeta] : []),
    "",
  ].join("\n");
}

/** Frame entries an animation has in a .tres — read from the text, independent of Godot. */
export function tresFrameCount(tres, animation) {
  return (
    String(tres).match(
      new RegExp(`"texture": SubResource\\("AtlasTexture_${animation}_\\d+"\\)`, "g"),
    ) ?? []
  ).length;
}

/** AnimatedSprite2D is centered by default; this offset puts the measured anchor on its origin. */
export const nodeOffset = (meta) => ({
  x: meta.cellWidth / 2 - meta.canvas.anchorX,
  y: meta.cellHeight / 2 - meta.canvas.anchorY,
});
