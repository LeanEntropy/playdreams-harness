// Could a shell READ operand reach the user's PD key file? block-secret-reads asks this for every
// read operand. A literal name is judged by basename elsewhere; here an operand is matched against
// the real key paths: the default ~/.playdreams/auth/pd-key.json, the PLAYDREAMS_MCP_TOKEN_FILE
// override (keyFilePath), their `.pending` siblings and the writer's temp files. A glob is turned
// into a regex (`*`, `?`, `[...]`, `{a,b}`, `**`) after expanding the home spellings (`~`, `$HOME`,
// `${HOME}`, `%USERPROFILE%`, `$env:USERPROFILE`) and resolving a relative operand against cwd.
// Fail-closed on top: a glob that could match an ANCESTOR directory of a key file (`cp -r ~/.play*`)
// blocks, and so does any `<x>/.playdreams/auth/<pd-key.json…>` shape, whoever's home it is.
import { homedir } from "node:os";
import { keyFilePath, pendingPath } from "../../scripts/lib/pd-key-file.mjs";

// `(`: a bash extglob `@(a|b)` `!(x)` `+(x)`, a zsh group `(a|b)` or glob qualifier `x(.)`.
const GLOB = /[*?[{(]/;
export const hasGlob = (s) => GLOB.test(String(s));

const HOME_FORMS = [
  /^~(?=[\\/]|$)/,
  /^\$\{HOME\}/,
  /^\$HOME(?![\w])/,
  /^%USERPROFILE%/i,
  /^\$\{env:(?:USERPROFILE|HOME)\}/i,
  /^\$env:(?:USERPROFILE|HOME)(?![\w])/i,
];

function normalize(p) {
  const s = String(p)
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/");
  const out = [];
  for (const seg of s.split("/")) {
    if (seg === ".") continue;
    if (seg === ".." && out.length > 1 && out.at(-1) !== "..") out.pop();
    else out.push(seg);
  }
  const j = out.join("/");
  return j.length > 1 && j.endsWith("/") ? j.slice(0, -1) : j;
}

/** The operand as an absolute, `/`-separated path (home spellings expanded, cwd applied). */
export function absoluteOf(operand, { cwd = process.cwd(), home = homedir() } = {}) {
  let s = String(operand).replace(/^["']|["']$/g, "");
  for (const re of HOME_FORMS) if (re.test(s)) s = s.replace(re, () => home);
  const abs = /^(?:[A-Za-z]:)?[\\/]/.test(s) ? s : `${cwd}/${s}`;
  return normalize(abs);
}

function braceEnd(g, i) {
  let depth = 0;
  for (let j = i; j < g.length; j++) {
    if (g[j] === "{") depth++;
    else if (g[j] === "}" && --depth === 0) return j;
  }
  return -1;
}
function splitTop(body) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const c of body) {
    if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    if (c === "{") depth++;
    if (c === "}") depth--;
    cur += c;
  }
  parts.push(cur);
  return parts;
}
const esc = (c) => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function parenEnd(g, i) {
  let depth = 0;
  for (let j = i; j < g.length; j++) {
    if (g[j] === "(") depth++;
    else if (g[j] === ")" && --depth === 0) return j;
  }
  return -1;
}

function globSource(g) {
  let out = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    const op = "@!+*?".includes(c) && g[i + 1] === "(" ? 1 : 0;
    const end = c === "(" || op ? parenEnd(g, i + op) : -1;
    if (end !== -1) {
      // A paren group, extglob-led or not, matches as a SUPERSET: anything within one segment.
      out += "[^/]*";
      i = end;
    } else if (c === "*") {
      if (g[i + 1] === "*") {
        out += ".*";
        i++;
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = g.indexOf("]", i + 2);
      if (end === -1) out += "\\[";
      else {
        let body = g.slice(i + 1, end).replaceAll("\\", "\\\\");
        if (body.startsWith("!")) body = `^${body.slice(1)}`;
        out += `[${body}]`;
        i = end;
      }
    } else if (c === "{") {
      const end = braceEnd(g, i);
      if (end === -1) out += "\\{";
      else {
        out += `(?:${splitTop(g.slice(i + 1, end))
          .map(globSource)
          .join("|")})`;
        i = end;
      }
    } else out += esc(c);
  }
  return out;
}

/** An anchored regex for a `/`-separated glob; case-insensitive on Windows. */
export function globToRegex(glob, { platform = process.platform } = {}) {
  return new RegExp(`^${globSource(String(glob))}$`, platform === "win32" ? "i" : "");
}

const SAMPLE_TMP = ".1.0a0a0a0a.tmp";
const familyOf = (k) => [k, pendingPath(k), `${k}${SAMPLE_TMP}`, `${pendingPath(k)}${SAMPLE_TMP}`];
const KEY_NAMES = familyOf("pd-key.json");

export function keyPaths({ env = process.env, home = homedir() } = {}) {
  const set = new Set([
    normalize(keyFilePath({ env: {}, home })),
    normalize(keyFilePath({ env, home })),
  ]);
  return [...set];
}

// Each glob segment could match the corresponding name segment (a `**` matches anything).
const segMatches = (g, name, o) => g === "**" || globToRegex(g, o).test(name);
const couldBeKeyName = (g, o) => g === "**" || KEY_NAMES.some((n) => globToRegex(g, o).test(n));

/** True if read operand `operand` could read a PD key file (see the header). */
export function operandReachesKeyFile(operand, opts = {}) {
  const o = { platform: opts.platform ?? process.platform };
  const home = opts.home ?? homedir();
  const abs = absoluteOf(operand, { cwd: opts.cwd ?? process.cwd(), home });
  const glob = hasGlob(abs);
  const fold = (s) => (o.platform === "win32" ? s.toLowerCase() : s);
  const segs = abs.split("/");
  for (const k of keyPaths({ env: opts.env ?? process.env, home })) {
    const ks = k.split("/");
    if (!glob) {
      // A literal key-file directory (or its .playdreams parent) copied or read whole.
      const dir = ks.slice(0, -1).join("/");
      if (fold(abs) === fold(dir) || fold(abs) === fold(ks.slice(0, -2).join("/"))) return true;
      continue;
    }
    const re = globToRegex(abs, o);
    if (familyOf(k).some((p) => re.test(p))) return true;
    if (segs.includes("**")) {
      const lit = abs.slice(0, abs.search(GLOB));
      if (fold(k).startsWith(fold(lit))) return true;
    }
    // Ancestor-or-self: every segment matches the key path's segment at the same depth.
    if (
      segs.length <= ks.length &&
      segs.every((g, i) => (i === ks.length - 1 ? couldBeKeyName(g, o) : segMatches(g, ks[i], o)))
    )
      return true;
  }
  // Anyone's `.playdreams/auth` directory: the last 2 or 3 segments shaped like it.
  if (glob && segs.length >= 2) {
    const n = segs.length;
    const tail3 =
      n >= 3 &&
      segMatches(segs[n - 3], ".playdreams", o) &&
      segMatches(segs[n - 2], "auth", o) &&
      couldBeKeyName(segs[n - 1], o);
    const tail2 = segMatches(segs[n - 2], ".playdreams", o) && segMatches(segs[n - 1], "auth", o);
    if (tail3 || tail2) return true;
  }
  return false;
}
