// leakage-canary-decl — the declaration-harvest half of leakage-canary-terms.mjs, split out for the
// 300-line cap. It answers one question: what DECLARED NAMES does a reference tree contain that survive
// a copy-paste and cannot be re-derived from footage? `candidates` walks the tree, notes every file
// stem, and applies the per-extension declaration patterns; `STOPLIST` drops engine/language vocabulary
// that is never distinctive of a project. The selection policy, the corpus/observed exclusion and the
// fragment emission stay in leakage-canary-terms.mjs and import `candidates`/`walkSource` from here.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { words } from "./leakage-canary.mjs";
import { adapterFor, skipDirRe } from "./reference-engine-adapter.mjs";

// Engine + language vocabulary that is never distinctive of a project.
export const STOPLIST = new Set([
  "func",
  "var",
  "const",
  "signal",
  "class",
  "name",
  "extends",
  "enum",
  "static",
  "export",
  "node",
  "node2d",
  "control",
  "sprite",
  "sprite2d",
  "texture",
  "texture2d",
  "resource",
  "scene",
  "packed",
  "packedscene",
  "ready",
  "process",
  "physics",
  "input",
  "draw",
  "init",
  "get",
  "set",
  "position",
  "rotation",
  "scale",
  "size",
  "color",
  "value",
  "index",
  "count",
  "data",
  "type",
  "id",
  "on",
  "off",
  "new",
  "delta",
  "event",
  "self",
  "true",
  "false",
  "null",
  "res",
  "uid",
  "gd",
  "tscn",
  "tres",
  "png",
  "import",
  "godot",
  "cfg",
  "json",
  "md",
  "script",
  "sub",
  "ext",
  "format",
  "load",
  "add",
  "child",
  "queue",
  "free",
  "emit",
  "connect",
  "signal",
  "timer",
  // C# / Unity generic vocabulary — modifiers, primitives, lifecycle callbacks and the base engine
  // types. Never distinctive of a project, exactly as the Godot engine words above. A term survives
  // only when NOT every one of its words is here, so `quick start` or `float island` still passes.
  "void",
  "public",
  "private",
  "protected",
  "internal",
  "abstract",
  "virtual",
  "override",
  "sealed",
  "readonly",
  "partial",
  "async",
  "using",
  "namespace",
  "return",
  "this",
  "base",
  "monobehaviour",
  "gameobject",
  "component",
  "transform",
  "serializefield",
  "serialized",
  "field",
  "awake",
  "start",
  "update",
  "fixedupdate",
  "lateupdate",
  "enable",
  "disable",
  "destroy",
  "instantiate",
  "int",
  "float",
  "double",
  "bool",
  "byte",
  "char",
  "object",
  "string",
  "vector2",
  "vector3",
  "quaternion",
]);

// Declared-name patterns, keyed on file extension. Each pattern's capture group 1 is one candidate,
// tagged with the KIND that severity and selection read. GDScript, engine YAML/scenes and C# each
// declare names differently, so the harvest is per-extension rather than one flat pattern list.
const GD_DECL = [
  { re: /^\s*class_name\s+([A-Za-z_][A-Za-z0-9_]*)/gm, kind: "resource-class" },
  { re: /^\s*(?:static\s+)?func\s+([A-Za-z_][A-Za-z0-9_]*)/gm, kind: "symbol" },
  { re: /^\s*signal\s+([A-Za-z_][A-Za-z0-9_]*)/gm, kind: "symbol" },
  { re: /^\s*(?:@export\s+)?(?:const|var)\s+([A-Za-z_][A-Za-z0-9_]*)/gm, kind: "symbol" },
  { re: /\bname\s*=\s*"([^"]+)"/gm, kind: "symbol" }, // .tscn node names / .tres resource_name
];

// C#: type declarations are the project's most distinctive names (resource-class); method names and
// [SerializeField] fields are symbols. The method pattern requires at least one access/modifier
// keyword and a return type before the name, so a call site or the class line itself never matches.
const CS_DECL = [
  { re: /\b(?:class|struct|enum|interface)\s+([A-Za-z_]\w*)/g, kind: "resource-class" },
  {
    re: /^\s*(?:\[[^\]]*\]\s*)*(?:(?:public|private|protected|internal|static|virtual|override|sealed|abstract|async|readonly|unsafe|extern|new|partial)\s+)+[A-Za-z_][\w<>[\],.\s]*?\s+([A-Za-z_]\w*)\s*\(/gm,
    kind: "symbol",
  },
  { re: /\[SerializeField\][^;{}\n]*?\b([A-Za-z_]\w*)\s*[;=]/g, kind: "symbol" },
];

// Unity YAML (scenes, prefabs, assets): the human-readable object name is the `m_Name` field.
const YAML_NAME = [{ re: /^\s+m_Name:\s*(\S.*?)\s*$/gm, kind: "symbol" }];

const DECL_BY_EXT = {
  ".gd": GD_DECL,
  ".gdshader": GD_DECL,
  ".tscn": GD_DECL,
  ".tres": GD_DECL,
  ".cs": CS_DECL,
  ".unity": YAML_NAME,
  ".prefab": YAML_NAME,
  ".asset": YAML_NAME,
};

// Skipped when no engine is named (the Godot-default caller): VCS, engine caches and deps. With an
// engine, the adapter's skip set (COMMON_SKIP_DIRS ∪ the engine's caches — Library/Temp/obj, …) is
// used instead, so a Unity or web tree's build dirs never enter the harvest.
const DEFAULT_SKIP = new Set([".git", ".godot", ".import", "node_modules", ".export"]);

export function walkSource(root, { engine } = {}) {
  const skipRe = engine ? skipDirRe(adapterFor(engine)) : null;
  const skip = (name) => (skipRe ? skipRe.test(name) : DEFAULT_SKIP.has(name));
  const out = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try {
      st = statSync(cur);
    } catch {
      continue;
    }
    if (st.isFile()) {
      out.push(cur);
      continue;
    }
    if (!st.isDirectory()) continue;
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      if (e.isDirectory() && skip(e.name)) continue;
      stack.push(join(cur, e.name));
    }
  }
  return out;
}

// Candidate tokens in one tree: declared names from source files plus every file stem. The engine (when
// given) only steers which build dirs are skipped; which declaration patterns fire is decided by the
// file's extension, so a C# or Unity-YAML file is harvested correctly whatever engine owns the project.
export function candidates(root, { engine } = {}) {
  const seen = new Map(); // normalized word key -> {token, kinds:Set}
  const note = (token, kind) => {
    const ws = words(token);
    if (ws.length === 0) return;
    if (ws.every((w) => STOPLIST.has(w))) return;
    const key = ws.join(" ");
    if (!seen.has(key)) seen.set(key, { token, wordCount: ws.length, kinds: new Set() });
    seen.get(key).kinds.add(kind);
  };
  for (const f of walkSource(root, { engine })) {
    const ext = extname(f).toLowerCase();
    note(basename(f, ext), "file-stem");
    const decls = DECL_BY_EXT[ext];
    if (!decls) continue;
    let text;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const { re, kind } of decls) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) note(m[1], kind);
    }
  }
  return seen;
}
