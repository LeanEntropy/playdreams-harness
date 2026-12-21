// shell-brace-globs — bash brace expansion for the guards' SUSPECT judgement: an operand an unseen
// command may write is expanded as the shell would (`hooks/{a,b}*.mjs`, `x/{a,b}.js`) before its
// glob is judged by where it can reach (globReaches). Split out of shell-copy-targets.mjs (line cap).
// Pure, no spawn, no fs.
import { globReaches, hasGlob } from "./shell-copy-targets.mjs";

/**
 * Bash brace expansion of one word, as the shell does it before globbing: `a/{b,c{d,e}}.js` ->
 * a/b.js, a/cd.js, a/ce.js; `x{1..3}` -> x1, x2, x3 (number or single-letter ranges). null when the
 * word expands to more than `max` words or holds a group this does not model (a variable inside a
 * group): the caller then keeps its fail-closed reading of the whole word.
 */
export function expandBraces(p, max = 64) {
  let out = [String(p)];
  for (let round = 0; round < 32; round++) {
    let changed = false;
    const next = [];
    for (const w of out) {
      // The first innermost group holding a comma or a range (`${x}` is a variable, not a group).
      const masked = w.replace(/\$\{[^{}]*\}/g, (x) => "\0".repeat(x.length));
      let m = null;
      let range = null;
      for (const g of masked.matchAll(/\{([^{}]*)\}/g)) {
        range = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])$/.exec(g[1]);
        if (g[1].includes(",") || range) {
          m = g;
          break;
        }
      }
      const inner = m && w.slice(m.index + 1, m.index + m[0].length - 1);
      if (!m) {
        next.push(w);
        continue;
      }
      if (/[$`]/.test(inner)) return null;
      let alts = inner.split(",");
      if (range) {
        const num = /\d/.test(range[1]);
        const [a, b] = num
          ? [Number(range[1]), Number(range[2])]
          : [range[1].charCodeAt(0), range[2].charCodeAt(0)];
        if (Math.abs(b - a) >= max) return null;
        alts = [];
        for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? 1 : -1)
          alts.push(num ? String(i) : String.fromCharCode(i));
      }
      const pre = w.slice(0, m.index);
      const post = w.slice(m.index + m[0].length);
      for (const a of alts) next.push(pre + a + post);
      changed = true;
      if (next.length > max) return null;
    }
    out = next;
    if (!changed) return out;
  }
  return null;
}

/**
 * A SUSPECT (an operand an unseen command may write) hits: a plain word where `literal` says; a glob
 * after brace expansion, word by word (`hooks/{a,b}*.mjs` is two globs under hooks/, `x/{a,b}.js`
 * two plain paths), each remaining glob where globReaches says or the directory was lost.
 */
export function suspectHits(p, cwd, dirs, { lost = false, globs = [], literal }) {
  const globbed = (w) => globReaches(w, cwd, dirs, false, globs) || lost;
  if (!hasGlob(p, globs)) return literal(p);
  const words = expandBraces(p);
  if (!words) return globbed(p);
  return words.some((w) => (hasGlob(w, globs) ? globbed(w) : literal(w)));
}
