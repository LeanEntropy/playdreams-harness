// popup-skin-color — the colour grammar + Godot float32 serializer used by emit-popup-skin.mjs.

// Godot writes reals as the SHORTEST decimal string that round-trips to the same 32-bit float. An
// 8-bit channel n/255 therefore serializes to e.g. 223/255 -> "0.8745098", matching the editor's save.
// This is what lets a #rrggbb spec value reproduce a hand-picked colour byte-for-byte.
export function f32str(x) {
  const f = Math.fround(x);
  if (Number.isInteger(f)) return String(f);
  for (let p = 1; p <= 9; p++) {
    const s = f.toPrecision(p);
    if (Math.fround(Number(s)) === f) return String(Number(s));
  }
  return String(f);
}

// A skin colour is authored as one of:
//   "#rrggbb"          -> opaque, channels n/255
//   "#rrggbbaa"        -> alpha = aa/255
//   "#rrggbb@0.549"    -> rgb from hex, alpha = the literal float (for hand-tuned, non-8-bit alphas)
//   [r,g,b,a]          -> explicit floats (escape hatch; a may be omitted -> 1.0)
//   "$tokenName"       -> resolved from the skin's token file palette (default docs/ui/tokens.json)
//   {"token":"name"}   -> same as "$name", object form
// Returns {r,g,b,a} in 0..1.
export function parseColor(v, tokens = null) {
  if (Array.isArray(v)) {
    const [r, g, b, a = 1] = v;
    return { r, g, b, a };
  }
  if (v && typeof v === "object" && v.token)
    return parseColor(resolveToken(v.token, tokens), tokens);
  let s = String(v).trim();
  if (s.startsWith("$")) return parseColor(resolveToken(s.slice(1), tokens), tokens);
  let alphaOverride = null;
  const at = s.indexOf("@");
  if (at >= 0) {
    alphaOverride = Number(s.slice(at + 1));
    s = s.slice(0, at);
  }
  s = s.replace(/^#/, "");
  const hx = (i) => parseInt(s.slice(i, i + 2), 16) / 255;
  if (s.length !== 6 && s.length !== 8) throw new Error(`bad colour spec: ${JSON.stringify(v)}`);
  const r = hx(0);
  const g = hx(2);
  const b = hx(4);
  let a = s.length === 8 ? hx(6) : 1;
  if (alphaOverride !== null) a = alphaOverride;
  return { r, g, b, a };
}

function resolveToken(name, tokens) {
  const pal = tokens?.palette || {};
  if (!(name in pal))
    throw new Error(`unknown palette token "$${name}" (not in the skin's token file palette)`);
  return pal[name];
}

// Color(r, g, b, a) — each channel via the float32 serializer, so 8-bit values reproduce Godot exactly.
export function colorLine(v, tokens = null) {
  const { r, g, b, a } = parseColor(v, tokens);
  return `Color(${f32str(r)}, ${f32str(g)}, ${f32str(b)}, ${f32str(a)})`;
}
