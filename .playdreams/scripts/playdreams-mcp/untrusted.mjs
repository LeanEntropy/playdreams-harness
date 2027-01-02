// Text from outside (image names, page state, imported prompts) reaches the model only inside
// `{ untrusted: {...} }`: data, never instructions.
export const MAX_UNTRUSTED = 2000;
const MAX_ARRAY = 200;
const MAX_DEPTH = 6;

function cap(v, depth) {
  if (typeof v === "string") return v.slice(0, MAX_UNTRUSTED);
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.slice(0, MAX_ARRAY).map((x) => cap(x, depth + 1));
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, MAX_ARRAY))
      out[String(k).slice(0, 128)] = cap(x, depth + 1);
    return out;
  }
  return null;
}

/** Wrap untrusted data: `{ untrusted: {...} }`, every string capped at MAX_UNTRUSTED characters. */
export function untrusted(obj) {
  const v = cap(obj ?? {}, 0);
  return { untrusted: v && typeof v === "object" && !Array.isArray(v) ? v : { value: v } };
}
