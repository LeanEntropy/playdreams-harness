// The PURE detectors behind godot-decidable-rules.mjs — the engine-API family (split from
// godot-rule-detectors.mjs, which holds the RTL/locale family). Each rule here is an engine API
// whose obvious use is silently wrong, proven in a real project; each is ADVISORY and fails open.
//
//   reduce-animation-int-truthiness   `not DisplayServer.accessibility_should_reduce_animation()`
//   tscn-node-export-without-node_paths  a Node-typed @export wired to a NodePath in a .tscn whose
//                                      node header has no node_paths=PackedStringArray(...)
//   json-parse-string-tolerant-loader static JSON.parse_string in a loader that tolerates bad input
import nodeFs from "node:fs";
import { join } from "node:path";

const slash = (p) => String(p ?? "").replaceAll("\\", "/");
const lineAt = (src, index) => src.slice(0, index).split("\n").length;

// ── accessibility_should_reduce_animation() returns an INT ────────────────────────────────
// 1 = reduce, 0 = don't, -1 = unknown (headless, or an OS that does not report it). Truthiness
// reads -1 as "reduce" through `not`, so motion is silently off headless and on unknown OSes.
// Fed stripNonCode source, so a mention in a comment or string is never a finding.
const REDUCE_NEG =
  /(?:\bnot\s+|!\s*)DisplayServer\s*\.\s*accessibility_should_reduce_animation\s*\(/g;
export function reduceAnimationFindings(path, code) {
  if (!slash(path).endsWith(".gd")) return [];
  return [...String(code).matchAll(REDUCE_NEG)].map((m) => ({ line: lineAt(code, m.index) }));
}

// ── static JSON.parse_string in a tolerant loader ─────────────────────────────────────────
// JSON.parse_string() pushes an engine error on malformed input; GUT 9.6 counts it as an
// Unexpected Error and fails the test even though the loader handled the null. A loader that
// must survive a broken file uses JSON.new().parse() and reads get_error_message() instead.
// "Tolerant" = the parse result is null/type-checked in the same function. Fed stripNonCode.
const PARSE_ASSIGN = /\b(\w+)\s*(?::=|:\s*\w+\s*=|=)\s*JSON\s*\.\s*parse_string\s*\(/g;
const PARSE_INLINE = /JSON\s*\.\s*parse_string\s*\(.*\)\s*(?:[!=]=\s*null|is\s+\w)/;
export function jsonParseStringFindings(path, code) {
  if (!slash(path).endsWith(".gd")) return [];
  const src = String(code);
  const out = [];
  // Function bodies: a top-level (or indented, for inner classes) `func` line starts a block.
  const starts = [...src.matchAll(/^[ \t]*(?:static\s+)?func\b/gm)].map((m) => m.index);
  starts.push(src.length);
  for (let i = 0; i < starts.length - 1; i++) {
    const body = src.slice(starts[i], starts[i + 1]);
    for (const m of body.matchAll(PARSE_ASSIGN)) {
      const v = m[1];
      const tolerant = new RegExp(
        `\\b${v}\\s*[!=]=\\s*null|\\b${v}\\s+is\\s|typeof\\s*\\(\\s*${v}\\s*\\)|\\bnot\\s+${v}\\b`,
      );
      if (tolerant.test(body.slice(m.index + m[0].length)))
        out.push({ line: lineAt(src, starts[i] + m.index) });
    }
    for (const m of body.matchAll(new RegExp(PARSE_INLINE.source, "g")))
      out.push({ line: lineAt(src, starts[i] + m.index) });
  }
  return out;
}

// ── a Node-typed @export wired in a .tscn without node_paths ──────────────────────────────
// Godot stores a Node-typed export as `prop = NodePath("...")` AND lists `prop` in the node
// header's node_paths=PackedStringArray(...); without that list the NodePath is never resolved
// to a Node and the export is silently null at runtime. A NodePath-typed export legitimately has
// no node_paths entry, so the property's DECLARED type is read from the node's script.
// `readScript(resPath)` returns the script source or throws; anything unresolvable stays silent.
export function tscnNodePathFindings(path, text, { readScript = () => null } = {}) {
  if (!slash(path).endsWith(".tscn")) return [];
  const src = String(text ?? "");
  const ext = new Map();
  for (const m of src.matchAll(/^\[ext_resource\b([^\]\n]*)\]/gm)) {
    const id = /\bid="([^"]+)"/.exec(m[1]);
    const p = /\bpath="([^"]+)"/.exec(m[1]);
    if (id && p) ext.set(id[1], p[1]);
  }
  const out = [];
  const blocks = [...src.matchAll(/^\[node\b([^\n]*)\]\s*$/gm)];
  blocks.forEach((b, i) => {
    const end = i + 1 < blocks.length ? blocks[i + 1].index : src.length;
    const body = src.slice(b.index + b[0].length, end).split(/^\[/m)[0];
    const listed = /\bnode_paths=PackedStringArray\(([^)]*)\)/.exec(b[1]);
    const declared = new Set(listed ? [...listed[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : []);
    const scriptId = /^script\s*=\s*ExtResource\(\s*"([^"]+)"\s*\)/m.exec(body);
    const scriptPath = scriptId ? ext.get(scriptId[1]) : null;
    if (!scriptPath) return;
    let script = null;
    try {
      script = readScript(scriptPath);
    } catch {
      script = null;
    }
    if (typeof script !== "string") return;
    for (const p of body.matchAll(/^(\w+)\s*=\s*NodePath\(/gm)) {
      if (declared.has(p[1])) continue;
      const decl = new RegExp(`@export[^\\n]*\\bvar\\s+${p[1]}\\s*:\\s*([\\w.]+)`).exec(script);
      if (!decl || decl[1] === "NodePath") continue; // untyped / NodePath / not ours: silent
      out.push({ line: lineAt(src, b.index + b[0].length + p.index), prop: p[1], type: decl[1] });
    }
  });
  return out;
}

// Every .tscn under the game root, for the CLI scan (same skip set as the .gd walk).
const SKIP = new Set([".git", ".godot", ".playdreams", "_bmad", "addons", "harness-dev"]);
export function walkTscn(dir, fsLike = nodeFs, out = [], budget = 2000) {
  let entries = [];
  try {
    entries = fsLike.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= budget) break;
    if (e.isDirectory()) {
      if (!SKIP.has(e.name) && e.name !== "node_modules") walkTscn(join(dir, e.name), fsLike, out);
    } else if (e.name.endsWith(".tscn")) out.push(join(dir, e.name));
  }
  return out;
}

// ── messages (merged into RULES by godot-decidable-rules.mjs) ─────────────────────────────
const lines = (f) =>
  f
    .slice(0, 4)
    .map((x) => `line ${x.line}`)
    .join(", ");
export const API_RULES = {
  "reduce-animation-int-truthiness": (f) =>
    `WARN (reduce-animation-int-truthiness): \`not DisplayServer.accessibility_should_reduce_animation()\` — ${lines(f)}.\n` +
    "  It returns an INT (1 reduce, 0 don't, -1 unknown); truthiness turns -1 into 'reduce', so motion is\n" +
    "  silently off headless and on any OS that does not report it. Compare explicitly: `== 1`.",
  "tscn-node-export-without-node_paths": (f) =>
    `WARN (tscn-node-export-without-node_paths): ${f
      .slice(0, 4)
      .map((x) => `${x.prop}: ${x.type} (line ${x.line})`)
      .join(", ")} set to a NodePath with no node_paths entry.\n` +
    "  Without node_paths=PackedStringArray(...) in the [node] header the path is never resolved and the\n" +
    '  export is silently null. Add `node_paths=PackedStringArray("<prop>")` to that node header.',
  "json-parse-string-tolerant-loader": (f) =>
    `WARN (json-parse-string-tolerant-loader): static JSON.parse_string in a loader that tolerates bad input — ${lines(f)}.\n` +
    "  On malformed input it pushes an engine error that GUT 9.6 fails the test on, even though the\n" +
    "  loader handles the null. Use `var json := JSON.new()` + `json.parse(text)` and check its error.",
};
