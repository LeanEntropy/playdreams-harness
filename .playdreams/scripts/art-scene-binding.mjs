// art-scene-binding — does the ENGINE actually load the art, or is it just declared?
//
// THE HOLE THIS CLOSES. art-wired.mjs proved that every image slot names a real file on a real
// cost-ladder rung. That is a statement about a MANIFEST. It is not a statement about the game:
// a build can hold genuine extracted art, carry a fully correct provenance manifest, pass at
// 74/74 — and render greybox, because nothing in any scene references the slot. Measured on the
// proof build by a peer: 18 of 74 declared slots are unreferenced orphans, so ~24% of that art
// could not change a single pixel on screen. A gate that certifies "declared" while the player
// sees grey rectangles is an instrument that measures nothing.
//
// So this module answers the engine-side question, from the engine's own files:
//   1. Which `@export var … : Texture2D` property does each slot own? (art-slot-inventory.mjs —
//      already the anti-gaming source of truth: an annotation with no declaration under it is an
//      ERROR, so a slot cannot be talked into existing.)
//   2. Does anything ASSIGN that property — a `.tscn` node assignment, or a `preload()` default on
//      the export itself? A property nothing assigns is an ORPHAN, and an orphan is a DIFFERENT
//      defect from a greybox: the fix is to connect the slot or delete it, not to make art.
//   3. WHICH FILE does the assignment actually resolve to? This is the load-bearing part — the
//      file the SCENE loads is what the player sees, and it need not be the file the manifest
//      names. Judging the scene's file instead of the manifest's is what makes the gate about the
//      game rather than about the paperwork.
//
// Pure parsers + one I/O wrapper, so the binding is reproducible from the project tree alone.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { inventory } from "./art-slot-inventory.mjs";
import { loadPathsIn, resolveLoadPaths } from "./gdscript-symbols.mjs";

// The symbol resolver is SHARED (gdscript-symbols.mjs), not private to this file: two matchers
// with two private hops resolve the same constant differently, which is how one script reads
// clean to one gate and defective to the next. Re-exported because this module's own tests and
// callers name it here.
export { identifiersIn, symbolInitializer } from "./gdscript-symbols.mjs";

const EXT_RESOURCE_RE = /^\[ext_resource\s+([^\]]+)\]/;
const ATTR_RE = /(\w+)="([^"]*)"/g;
// A node property assignment: `tile_body = ExtResource("1_abc")` or an array of them.
const ASSIGN_RE = /^\s*([A-Za-z_]\w*)\s*=\s*(.+)$/;
const RESOURCE_REF_RE = /ExtResource\(\s*"([^"]+)"\s*\)/g;
// `@export var x: Texture2D = preload("res://…")` — a default that IS a real binding.
const PRELOAD_EXPORT_RE =
  /@export\s+var\s+([A-Za-z_]\w*)\s*:\s*(?:Array\[Texture2D\]|Texture2D)\s*=\s*([\s\S]*?)(?:\n|$)/g;

// id -> { path, type } for every [ext_resource] line in a scene.
export function parseExtResources(tscnText) {
  const map = new Map();
  for (const line of String(tscnText ?? "").split(/\r?\n/)) {
    const m = line.match(EXT_RESOURCE_RE);
    if (!m) continue;
    const attrs = {};
    for (const a of m[1].matchAll(ATTR_RE)) attrs[a[1]] = a[2];
    if (attrs.id) map.set(attrs.id, { path: attrs.path ?? null, type: attrs.type ?? null });
  }
  return map;
}

// Every property assignment that references at least one ExtResource, with the resource PATHS it
// resolves to. Assignments to SubResource/inline values resolve to no path and are reported with
// an empty `resourcePaths` — bound, but to something this module cannot name.
export function parseAssignments(tscnText) {
  const res = parseExtResources(tscnText);
  const out = [];
  for (const raw of String(tscnText ?? "").split(/\r?\n/)) {
    if (raw.startsWith("[")) continue; // section header, not an assignment
    const m = raw.match(ASSIGN_RE);
    if (!m) continue;
    const ids = [...m[2].matchAll(RESOURCE_REF_RE)].map((x) => x[1]);
    if (ids.length === 0) continue;
    out.push({
      property: m[1],
      resourcePaths: ids.map((id) => res.get(id)?.path ?? null).filter(Boolean),
    });
  }
  return out;
}

// `@export var … : Texture2D = preload("res://…")` in a script — a binding with no scene involved.
export function parsePreloadDefaults(gdText) {
  const out = new Map();
  const text = String(gdText ?? "");
  for (const m of text.matchAll(PRELOAD_EXPORT_RE)) {
    const paths = loadPathsIn(m[2]);
    if (paths.length) out.set(m[1], paths);
  }
  return out;
}

// ── Code assignment: the third, and most common, way art reaches a slot ──────
//
// FOUND AS A FALSE POSITIVE ON A REAL BUILD. `hud.gd` holds a const dictionary of preloads and
// assigns it at runtime — `btn.icon_texture = ICON_TEXTURES.get(icon_key, null)` — which is a
// normal, correct Godot pattern (five buttons sharing one component, three files). The resolver saw
// no `.tscn` assignment and no export default and called a live, on-screen slot an ORPHAN.
// It is the same const-indirection that beat the static audit's first matcher: a name stood where a
// literal was expected. Resolving one hop through the symbol is the fix in both places.

// Every assignment site of each named property in this script, resolved to concrete files.
// `property -> { paths, resolvable, sites }`.
//
// A property is BOUND when AT LEAST ONE assignment site resolves to real files. That rule exists
// because a Godot setter body assigns the backing variable from `value` — an inherently
// unresolvable site that sits in the same file as the real one. Requiring every site to resolve
// would report `binding-unresolvable` on essentially every setter-backed export. The cost is a mild
// optimism (one resolvable site vouches for the property) and it is stated in the report.
export function scriptPropertyBindings(gdText, propertyNames) {
  const text = String(gdText ?? "");
  const out = new Map();
  for (const prop of propertyNames) {
    // An assignment, not a declaration: `x.prop = …` or bare `prop = …`, never `var prop …`.
    const re = new RegExp(
      `(?:^|[^\\w.])(?:[A-Za-z_]\\w*\\s*\\.\\s*)?${prop}\\s*=\\s*([^\\n]+)`,
      "g",
    );
    const sites = [];
    const paths = new Set();
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, m.index - 40), m.index + m[0].indexOf(prop));
      if (/\b(?:const|var)\s+$/.test(before) || /@export\s+var\s+$/.test(before)) continue;
      const rhs = m[1].replace(/#.*$/, "").trim();
      const found = resolveLoadPaths(text, rhs);
      sites.push({ rhs, resolved: found.length > 0 });
      for (const p of found) paths.add(p);
    }
    if (sites.length === 0) continue;
    out.set(prop, { paths: [...paths], resolvable: paths.size > 0, sites });
  }
  return out;
}

export function listFiles(root, ext, readDir = readdirSync, stat = statSync) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readDir(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === ".godot" || name === ".git" || name === "addons") continue;
      const full = join(dir, name);
      try {
        if (stat(full).isDirectory()) walk(full);
        else if (name.endsWith(ext)) out.push(full);
      } catch {
        /* unreadable entry — skip */
      }
    }
  };
  walk(root);
  return out.sort();
}

// The whole binding, from the project tree: slotId -> { property, boundBy, from, resourcePaths }.
// `boundBy` is "scene" | "preload" | null (null = ORPHAN, nothing assigns it).
export function bindProject(projectRoot, { read = readFileSync } = {}) {
  const inv = inventory(projectRoot, { read });
  const slots = inv.entities.flatMap((e) => e.slots.map((s) => ({ ...s, entity: e.id })));

  // property -> { from, resourcePaths } from every scene assignment in the project.
  const byProperty = new Map();
  for (const scene of listFiles(projectRoot, ".tscn")) {
    let text;
    try {
      text = read(scene, "utf8");
    } catch {
      continue;
    }
    for (const a of parseAssignments(text)) {
      if (byProperty.has(a.property)) {
        // Two scenes assigning one property is legal (an instanced scene per screen); keep the
        // first and record that more exist, so a reader is not told there is exactly one.
        byProperty.get(a.property).alsoIn.push(relative(projectRoot, scene));
        continue;
      }
      byProperty.set(a.property, {
        boundBy: "scene",
        from: relative(projectRoot, scene),
        resourcePaths: a.resourcePaths,
        alsoIn: [],
      });
    }
  }
  // A preload default binds without a scene. Scene assignment WINS — it is what actually renders.
  for (const gd of listFiles(projectRoot, ".gd")) {
    let text;
    try {
      text = read(gd, "utf8");
    } catch {
      continue;
    }
    for (const [prop, paths] of parsePreloadDefaults(text)) {
      if (byProperty.has(prop)) continue;
      byProperty.set(prop, {
        boundBy: "preload",
        from: relative(projectRoot, gd),
        resourcePaths: paths,
        alsoIn: [],
      });
    }
  }

  // THIRD PASS: code assignment. A scene assignment still wins (it is the initial, inspectable
  // state), then an export preload default, then a runtime assignment from a script. Only
  // properties still unaccounted for are searched, so this never overrides a concrete scene wire.
  const wanted = slots.filter((s) => s.accepts === "image" && s.property).map((s) => s.property);
  const unresolved = wanted.filter((p) => !byProperty.has(p));
  if (unresolved.length) {
    for (const gd of listFiles(projectRoot, ".gd")) {
      let text;
      try {
        text = read(gd, "utf8");
      } catch {
        continue;
      }
      for (const [prop, info] of scriptPropertyBindings(text, unresolved)) {
        const prev = byProperty.get(prop);
        if (prev && prev.boundBy !== "script") continue;
        if (prev) {
          // Assigned from more than one script: union the files, keep the first site named.
          for (const p of info.paths)
            if (!prev.resourcePaths.includes(p)) prev.resourcePaths.push(p);
          prev.alsoIn.push(relative(projectRoot, gd));
          prev.resolvable = prev.resolvable || info.resolvable;
          continue;
        }
        byProperty.set(prop, {
          boundBy: "script",
          from: relative(projectRoot, gd),
          resourcePaths: info.paths,
          resolvable: info.resolvable,
          alsoIn: [],
        });
      }
    }
  }

  const bindings = {};
  for (const s of slots) {
    if (s.accepts !== "image") continue; // only image slots can be wired to a file
    const b = s.property ? byProperty.get(s.property) : null;
    bindings[s.id] = {
      property: s.property ?? null,
      boundBy: b?.boundBy ?? null,
      from: b?.from ?? null,
      resourcePaths: b?.resourcePaths ?? [],
      alsoIn: b?.alsoIn ?? [],
      // A code assignment whose right-hand side resolved to no literal (a computed path, a
      // texture built at runtime). Carried through so art-wired reports `binding-unresolvable`
      // rather than guessing bound — a guess is how a gate becomes decoration.
      resolvable: b ? b.resolvable !== false : null,
      declaredAt: s.source ?? null,
    };
  }
  return { bindings, slotCount: Object.keys(bindings).length };
}

// res:// -> a project-relative path, so a scene's resource can be read off disk.
export const resPathToFile = (p) => String(p ?? "").replace(/^res:\/\//, "");
