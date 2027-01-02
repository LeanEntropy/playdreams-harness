#!/usr/bin/env node
// Deterministic palette-swap for TEXT-based assets (SVG, CSS, HTML, hex-bearing JSON).
// No image decoding, no deps, no LLM — the "vary cheaply" half of the template->vary->verify
// pipeline. Raster/generative art is OUT OF SCOPE (a new palette there can change the whole
// composition unless the seed is pinned — see _agent-operating-model.md). Godot theme .tres uses
// float Color(...) not hex, so swap the theme palette separately.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { pathToFileURL } from "node:url";

const HEX_RE = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;

// "#FFF" / "#aAbBcC" / "abcdef" -> "#rrggbb" lowercase.
export function normalizeHex(hex) {
  let h = String(hex).replace(/^#/, "").toLowerCase();
  if (h.length === 3)
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  return "#" + h;
}

// Replace every WHOLE hex token matching a key with its mapped value, case-insensitively.
// colorMap keys/values may be #rgb or #rrggbb, any case. Unmapped tokens are left as-is.
export function paletteSwap(content, colorMap) {
  const map = new Map(Object.entries(colorMap).map(([k, v]) => [normalizeHex(k), normalizeHex(v)]));
  return String(content).replace(HEX_RE, (tok) => map.get(normalizeHex(tok)) ?? tok);
}

// Parse "#aabbcc=#112233,#fff=#000" -> { "#aabbcc": "#112233", "#fff": "#000" }.
export function parseMapArg(arg) {
  const map = {};
  for (const pair of String(arg)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [from, to] = pair.split("=").map((s) => s.trim());
    if (!from || !to) throw new Error(`bad --map pair: "${pair}" (expected #from=#to)`);
    map[from] = to;
  }
  return map;
}

// --- CLI ---
//   recolor.mjs <file> --map '#aabbcc=#112233,#ffffff=#000000' [--out <file>]
//   recolor.mjs <file> --variants variants.json   (JSON: { "<name>": { "#from": "#to", ... }, ... })
//     -> writes one sibling per variant: <base>.<name>.<ext>
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const file = argv.find((a) => !a.startsWith("--"));
  const opt = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!file) {
    console.error(
      "usage: recolor.mjs <file> --map '#from=#to,...' [--out <file>] | --variants <variants.json>",
    );
    process.exit(2);
  }
  const src = nodeFs.readFileSync(file, "utf8");
  const variantsPath = opt("--variants");
  if (variantsPath) {
    const variants = JSON.parse(nodeFs.readFileSync(variantsPath, "utf8"));
    const dot = file.lastIndexOf(".");
    const base = dot >= 0 ? file.slice(0, dot) : file;
    const ext = dot >= 0 ? file.slice(dot) : "";
    const written = [];
    for (const [name, map] of Object.entries(variants)) {
      const out = `${base}.${name}${ext}`;
      nodeFs.writeFileSync(out, paletteSwap(src, map));
      written.push(out);
    }
    console.log(`[recolor] wrote ${written.length} variant(s): ${written.join(", ")}`);
  } else {
    const map = parseMapArg(opt("--map") || "");
    const out = paletteSwap(src, map);
    const dst = opt("--out");
    if (dst) {
      nodeFs.writeFileSync(dst, out);
      console.log(`[recolor] wrote ${dst}`);
    } else process.stdout.write(out);
  }
}
