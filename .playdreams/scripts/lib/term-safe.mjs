// Terminal-safe text for strings that come from somewhere we do not control (the central telemetry
// collector: any install holding the baked write-only ingest key can write them). Strips ESC/CSI/
// OSC/DCS sequences, C0/C1 control bytes and bidi overrides, collapses whitespace, caps the length.
// A code-point scanner, not regexes: control bytes in a regex literal are a lint error, and a
// scanner states the escape grammar (ECMA-48) directly.

const ESC = 0x1b;
const BEL = 0x07;
const ST = 0x9c;
const CSI_C1 = 0x9b;
// String-introducers: OSC / DCS / SOS / PM / APC — 7-bit as ESC + char, 8-bit as one C1 byte.
const STRING_7BIT = new Set([0x5d, 0x50, 0x58, 0x5e, 0x5f]); // ] P X ^ _
const STRING_C1 = new Set([0x9d, 0x90, 0x98, 0x9e, 0x9f]);
const BIDI = (c) =>
  c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
const isControl = (c) => c < 0x20 || (c >= 0x7f && c <= 0x9f) || BIDI(c);
const inRange = (c, lo, hi) => c !== undefined && c >= lo && c <= hi;

// Index just past a string sequence body starting at i: ended by BEL, ST or ESC \, or end of input.
function skipString(cps, i) {
  while (i < cps.length) {
    const c = cps[i];
    if (c === BEL || c === ST) return i + 1;
    if (c === ESC && cps[i + 1] === 0x5c) return i + 2;
    i++;
  }
  return i;
}

// Index just past a CSI body starting at i: parameter bytes, intermediates, one final byte.
function skipCsi(cps, i) {
  while (inRange(cps[i], 0x30, 0x3f)) i++;
  while (inRange(cps[i], 0x20, 0x2f)) i++;
  return inRange(cps[i], 0x40, 0x7e) ? i + 1 : i;
}

export function termSafe(s, max = 200) {
  const cps = Array.from(String(s ?? ""), (ch) => ch.codePointAt(0));
  let out = "";
  let i = 0;
  while (i < cps.length) {
    const c = cps[i];
    if (c === ESC) {
      const n = cps[i + 1];
      if (STRING_7BIT.has(n)) i = skipString(cps, i + 2);
      else if (n === 0x5b) i = skipCsi(cps, i + 2);
      else {
        i++;
        while (inRange(cps[i], 0x20, 0x2f)) i++;
        if (inRange(cps[i], 0x30, 0x7e)) i++;
      }
      out += " ";
    } else if (c === CSI_C1) {
      i = skipCsi(cps, i + 1);
      out += " ";
    } else if (STRING_C1.has(c)) {
      i = skipString(cps, i + 1);
      out += " ";
    } else {
      out += isControl(c) ? " " : String.fromCodePoint(c);
      i++;
    }
  }
  const t = out.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

// Deep copy of a remote JSON payload with every string (keys included) passed through termSafe.
export function termSafeDeep(v, max = 200) {
  if (typeof v === "string") return termSafe(v, max);
  if (Array.isArray(v)) return v.map((x) => termSafeDeep(x, max));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [termSafe(k, max), termSafeDeep(x, max)]),
    );
  return v;
}
