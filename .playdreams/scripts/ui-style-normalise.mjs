// ui-style-normalise — the shapes a resolved ui-spec style_definition is allowed to take,
// normalised ONCE for every emitter.
//
// THE DEFECT THIS EXISTS FOR. `content_margin` is written both ways in real specs: a scalar
// (`8` — the same padding on all four sides) and a 4-tuple (`[l, t, r, b]`). Both emitters
// guarded it with `Array.isArray(def.content_margin)`, so a scalar was SILENTLY DROPPED — the
// Godot theme lost its padding and the HTML mockup under-represented the real panel inset, with
// no error anywhere. Two emitters, one assumption, the same bug twice; the fix is not two more
// `typeof` branches but one normaliser they both import, so a third emitter cannot re-derive a
// third answer. (`border_width` and `corner_radius` already accept both shapes — this brings
// `content_margin` in line with its neighbours.)
//
// Normalisers are TOTAL and pure: any input, a `{left,top,right,bottom}` object or null. Null
// means "the spec did not set this", which is the only case an emitter may skip.

// Deliberately NOT a bare `Number(v)` test: `Number([])` is 0 and `Number(true)` is 1, so a
// permissive check reads an empty array as "margin 0 on all sides" — a silent wrong answer of
// exactly the kind this module exists to stop. Numbers and numeric strings only.
const num = (v) => (typeof v === "number" ? v : Number(v));
const finite = (v) =>
  (typeof v === "number" || typeof v === "string") && Number.isFinite(num(v)) && v !== "";

/**
 * `content_margin` -> `{ left, top, right, bottom }`, or null when unset/uninterpretable.
 * Accepts a scalar (all four sides), a `[l, t, r, b]` array (Godot's own order, which is what
 * the spec files use), and a per-side object. A short array fills missing sides from the first
 * value rather than emitting NaN — a partially-written spec loses no padding it did declare.
 */
export function contentMargin(value) {
  if (value == null) return null;
  if (finite(value)) {
    const n = num(value);
    return { left: n, top: n, right: n, bottom: n };
  }
  if (Array.isArray(value)) {
    const [l, t, r, b] = value;
    if (!finite(l)) return null;
    const fill = num(l);
    const at = (v) => (finite(v) ? num(v) : fill);
    return { left: fill, top: at(t), right: at(r), bottom: at(b) };
  }
  if (typeof value === "object") {
    const sides = ["left", "top", "right", "bottom"];
    if (!sides.some((s) => finite(value[s]))) return null;
    const out = {};
    for (const s of sides) out[s] = finite(value[s]) ? num(value[s]) : 0;
    return out;
  }
  return null;
}
