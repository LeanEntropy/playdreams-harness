// prototype-biome-vcs — post-copy step for prototype-registry's `new`: the web templates ship
// Biome with git integration on (vcs.useIgnoreFile), and Biome refuses to lint when that is on
// and there is no git repository. When the project root has no `.git`, flip `vcs.enabled` off in
// the SCAFFOLDED biome.json only; the template itself keeps vcs on.
// The edit is a narrow TEXT edit of the one `true` token, never a parse-and-reserialize: Biome reads
// biome.json as JSONC (comments, trailing commas), and the templates ship a hand-formatted layout
// (one-line objects) that a JSON.stringify round-trip would rewrite. Comments, strings and nested
// blocks are skipped by a small scanner, so only the TOP-LEVEL vcs block's own `enabled` key counts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function hasGit(root) {
  return existsSync(path.join(root, ".git"));
}

// Tokens of a JSONC text with their offsets: strings, punctuation and bare words (true/false/...).
// Comments and whitespace are dropped. Returns null on an unterminated string or comment.
function tokenize(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) i++;
    else if (c === "/" && text[i + 1] === "/") {
      const e = text.indexOf("\n", i);
      i = e === -1 ? text.length : e + 1;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      if (e === -1) return null;
      i = e + 2;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (j >= text.length) return null;
      out.push({ t: "str", v: JSON.parse(text.slice(i, j + 1)), at: i });
      i = j + 1;
    } else if ("{}[]:,".includes(c)) {
      out.push({ t: c, at: i });
      i++;
    } else {
      const m = /^[^\s{}[\]:,"/]+/.exec(text.slice(i));
      if (!m) return null;
      out.push({ t: "word", v: m[0], at: i });
      i += m[0].length;
    }
  }
  return out;
}

// Offset of the `true` that is the value of top-level vcs.enabled, or -1 when there is none.
export function findVcsEnabledTrue(text) {
  const toks = tokenize(text);
  if (!toks) return -1;
  let depth = 0;
  let inVcs = false;
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if (tk.t === "{" || tk.t === "[") {
      if (depth === 1 && toks[k - 1]?.t === ":" && toks[k - 2]?.v === "vcs" && tk.t === "{")
        inVcs = true;
      depth++;
    } else if (tk.t === "}" || tk.t === "]") {
      depth--;
      if (depth === 1) inVcs = false;
    } else if (
      inVcs &&
      depth === 2 &&
      tk.t === "str" &&
      tk.v === "enabled" &&
      toks[k + 1]?.t === ":" &&
      toks[k - 1]?.t !== ":"
    ) {
      const val = toks[k + 2];
      return val?.t === "word" && val.v === "true" ? val.at : -1;
    }
  }
  return -1;
}

// Returns true when the file was changed. A missing, malformed or vcs-less biome.json, or one whose
// vcs.enabled is already false, is left alone.
export function disableBiomeVcsWithoutGit(projectRoot, destDir) {
  if (hasGit(projectRoot)) return false;
  const p = path.join(destDir, "biome.json");
  if (!existsSync(p)) return false;
  const text = readFileSync(p, "utf8");
  let at;
  try {
    at = findVcsEnabledTrue(text);
  } catch {
    return false; // a string the scanner cannot decode: malformed, leave it alone
  }
  if (at === -1) return false;
  writeFileSync(p, `${text.slice(0, at)}false${text.slice(at + 4)}`);
  return true;
}
