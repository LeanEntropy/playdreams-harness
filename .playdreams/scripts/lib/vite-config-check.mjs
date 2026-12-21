// FALLBACK inspection of a vite.config.* when the prototype's own Vite cannot be loaded to resolve
// the real config (lib/vite-resolve.mjs is the primary layer). Text cannot prove a config safe —
// a quoted, computed or spread property renames anything — so this FAILS CLOSED: a config that
// mentions envPrefix / envDir / define / loadEnv in ANY form (identifier, quoted, template, part
// of a computed key), or uses a spread, a computed key, or dynamic object assembly, is refused,
// unless it is exactly the shape of a harness-shipped template (comments and whitespace aside).
import nodeFs from "node:fs";
import { fileURLToPath } from "node:url";

// Source with comments removed (string contents kept), so a comment never trips a check.
export function stripComments(src) {
  let out = "";
  let q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      out += c;
      if (c === "\\") out += src[++i] ?? "";
      else if (c === q) q = null;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && src[i + 1] === "*") {
      i = src.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else {
      if (c === '"' || c === "'" || c === "`") q = c;
      out += c;
    }
  }
  return out;
}

const shape = (src) => stripComments(src).replace(/\s+/g, "");

const TEMPLATE_DIR = new URL("../../engines/web/templates/", import.meta.url);
function shippedShapes(fs) {
  try {
    return fs
      .readdirSync(fileURLToPath(TEMPLATE_DIR))
      .map((t) => {
        try {
          return shape(
            fs.readFileSync(fileURLToPath(new URL(`${t}/vite.config.ts`, TEMPLATE_DIR)), "utf8"),
          );
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

const GUARDED = ["envPrefix", "envDir", "define", "loadEnv"];
const DYNAMIC = [
  [/\.\.\./, "spread", "a spread can inject any config key"],
  [/[{,]\s*\[/, "computed-key", "a computed key can spell any config key"],
  [
    /\bObject\s*\.\s*(?:assign|defineProperty|fromEntries)\b|\bReflect\s*\./,
    "dynamic",
    "dynamic object assembly",
  ],
];

export function checkViteConfigFallback(source, file, { fs = nodeFs, safeShapes } = {}) {
  if ((safeShapes ?? shippedShapes(fs)).includes(shape(source))) return [];
  const src = stripComments(source);
  const findings = [];
  const why = "Vite is not resolvable for this prototype, so the config cannot be inspected";
  for (const w of GUARDED)
    if (new RegExp(`\\b${w}\\b`).test(src))
      findings.push({ key: w, file, reason: `${why}; it mentions ${w} — refused (fail-closed)` });
  for (const [re, key, what] of DYNAMIC)
    if (re.test(src))
      findings.push({ key, file, reason: `${why}; ${what} — refused (fail-closed)` });
  return findings;
}
