#!/usr/bin/env node
// ui-resolve — compile the engine-agnostic SEMANTIC design system (docs/ui/tokens.json +
// templates/<t>.template.json + instances/<s>.instance.json) down to a FLAT, engine-tailored
// ui-spec.json that an emitter (emit-godot / emit-unity-ugui / emit-unity-uitoolkit) turns into a
// scene. The ONLY place engine specifics enter is the engine map (engine-maps/<engine>.json). Pure
// fns are node:test-covered; the CLI resolves every instance under a project and validates each
// output against the ACTIVE ENGINE MAP's node set before writing.
//
// Contract: the root/overlay is NEVER an element — validation rejects any node_type not in the engine
// map's `nodes` VALUES (root types live in `rootByScreenType`, deliberately NOT in the validation set,
// so a CanvasLayer/Canvas leak still fails). The resolver emits a `screen_type`; the emitter owns root
// selection. Fonts are semantic ROLES resolved to engine font paths; per built-in-default policy an
// unconfigured role resolves to null (the engine built-in theme font), never a broken path. Unity is
// ONE engine map with both UI systems under `uiSystems` — activeEngineMap picks ugui|uitoolkit.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readJson } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(HERE, "..", "config.json");

// The valid ELEMENT node types for an engine = the engine map's semantic->engine `nodes` VALUES (the
// single source of truth, engine-agnostic). Deliberately EXCLUDES root types (engineMap.rootByScreenType):
// the root is never an element, so a CanvasLayer/Canvas/Document leaking into `elements` must still fail.
export function engineNodeTypes(engineMap) {
  return new Set(Object.values(engineMap?.nodes ?? {}));
}

// Resolve the ACTIVE engine map. Godot returns the flat map as-is. Unity is ONE file with both UI
// systems under `uiSystems`; pick `unityUiSystem` (or the map's defaultUiSystem), flattening the chosen
// system's nodes/styleType/fonts/defaultFont onto the shared engine/rootByScreenType metadata so the rest
// of the resolver treats it exactly like the Godot map.
export function activeEngineMap(engine = "godot", { unityUiSystem } = {}) {
  const map = readJson(join(HERE, "..", "engine-maps", `${engine}.json`));
  if (engine !== "unity") return map;
  const sys = unityUiSystem ?? map.defaultUiSystem ?? "uitoolkit";
  const sub = map.uiSystems?.[sys];
  if (!sub)
    throw new Error(
      `engine-maps/unity.json has no uiSystems.${sys} (engine=unity, ui-system=${sys})`,
    );
  return {
    engine: map.engine,
    engineVersion: map.engineVersion ?? null, // no default: the project version is config's, not the map's
    uiSystem: sys,
    rootByScreenType: map.rootByScreenType,
    ...sub,
  };
}

const clone = (x) => JSON.parse(JSON.stringify(x));
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);

// Deep-merge `src` onto `dst` in place (objects merge; arrays/scalars replace). Used for overrides.
function deepMerge(dst, src) {
  for (const [k, v] of Object.entries(src)) {
    if (isObj(v) && isObj(dst[k])) deepMerge(dst[k], v);
    else dst[k] = clone(v);
  }
  return dst;
}

function walk(elements, fn) {
  for (const e of elements) {
    fn(e);
    if (Array.isArray(e.children)) walk(e.children, fn);
  }
}
function dropWhere(elements, pred) {
  return elements
    .filter((e) => !pred(e))
    .map((e) => {
      if (Array.isArray(e.children)) e.children = dropWhere(e.children, pred);
      return e;
    });
}
function findById(elements, id) {
  for (const e of elements) {
    if (e.id === id) return e;
    if (Array.isArray(e.children)) {
      const f = findById(e.children, id);
      if (f) return f;
    }
  }
  return null;
}

// Compose a template + instance into a resolved SEMANTIC screen (still engine-agnostic): apply slot
// fills, drop unfilled optional slots, deep-merge overrides, and flag heavy/structural overrides as
// needs-variant. Returns { screen, type, viewport, elements, assets_needed, warnings }.
export function composeScreen(template, instance) {
  const warnings = [];
  let elements = clone(template.elements ?? []);
  const filledSlots = new Set(Object.keys(instance.slots ?? {}));

  // slot fills: merge the fill onto the element marked with that slot
  for (const [slot, fill] of Object.entries(instance.slots ?? {})) {
    let target = null;
    walk(elements, (e) => {
      if (e.slot === slot) target = e;
    });
    if (target) deepMerge(target, fill);
    else
      warnings.push(
        `unknown-slot: instance "${instance.screen}" fills slot "${slot}" not declared by template "${template.template}"`,
      );
  }

  // drop optional, unfilled slots
  elements = dropWhere(elements, (e) => e.optional && e.slot && !filledSlots.has(e.slot));

  // overrides: deep-merge by element id; count for the needs-variant heuristic
  let overridden = 0;
  let structural = false;
  for (const [id, props] of Object.entries(instance.overrides ?? {})) {
    const target = findById(elements, id);
    if (!target) {
      warnings.push(
        `unknown-override: instance "${instance.screen}" overrides missing element "${id}"`,
      );
      continue;
    }
    overridden++;
    if ("children" in props) structural = true;
    deepMerge(target, props);
  }
  if (overridden > 3)
    warnings.push(
      `needs-variant: "${instance.screen}" overrides ${overridden} elements — propose a template variant instead of a heavy override`,
    );
  if (structural)
    warnings.push(
      `needs-variant: "${instance.screen}" has a structural (children) override — propose a template variant`,
    );

  return {
    screen: instance.screen,
    type: template.type,
    viewport: template.viewport,
    elements,
    assets_needed: instance.assets_needed ?? [],
    warnings,
  };
}

// Semantic font role -> engine font path. `fonts` maps role -> path; falls back to the engine default.
// Built-in-default policy: when nothing is configured, return null (the engine built-in theme font),
// NEVER a hardcoded/broken path.
function resolveFont(role, entry, fonts, engineMap) {
  const wanted = entry?.font ?? role;
  return fonts?.[wanted] ?? fonts?.[role] ?? fonts?.default ?? engineMap.defaultFont ?? null;
}

// A semantic token style -> a Godot ui-spec style_definition. palette-name refs become hex.
function tokenStyleToDef(style, palette, styleType) {
  const hex = (name) => palette[name] ?? name;
  const def = { type: styleType };
  if (style.fill != null) def.bg_color = hex(style.fill);
  if (style.corner_radius != null) def.corner_radius = style.corner_radius;
  if (style.border) {
    def.border_color = hex(style.border.color);
    def.border_width = style.border.width ?? 0;
  }
  if (style.content_margin) def.content_margin = style.content_margin;
  if (style.font_color != null) def.font_color = hex(style.font_color);
  if (style.shadow) {
    if (style.shadow.color != null) def.shadow_color = hex(style.shadow.color);
    if (style.shadow.size != null) def.shadow_size = style.shadow.size;
    if (style.shadow.offset != null) def.shadow_offset = clone(style.shadow.offset);
  }
  for (const state of ["hover", "pressed", "disabled"]) {
    if (style.states?.[state])
      def[state] = tokenStyleToDef(style.states[state], palette, styleType);
  }
  return def;
}

export const PASSTHROUGH = [
  "text",
  "asset",
  "anchor_preset",
  "anchor",
  "min_size",
  "font_size",
  "separation",
  "columns",
  "stretch_mode",
  "h_align",
  "v_align",
  "style",
];

// One semantic element -> a Godot ui-spec element. node -> node_type (engine map); font/color refs
// become font_key/color_key; semantic-only fields (node/slot/optional) are dropped.
function mapElement(el, engineMap) {
  const node_type = engineMap.nodes[el.node];
  if (!node_type)
    throw new Error(
      `unknown semantic node "${el.node}" (element "${el.id}") — not in engine-maps/${engineMap.engine}.json nodes`,
    );
  const out = { id: el.id, node_type, sem_node: el.node };
  for (const k of PASSTHROUGH) if (el[k] !== undefined) out[k] = clone(el[k]);
  if (el.font !== undefined) out.font_key = el.font;
  if (el.color !== undefined) out.color_key = el.color;
  if (Array.isArray(el.children)) out.children = el.children.map((c) => mapElement(c, engineMap));
  return out;
}

// Composed semantic screen + tokens -> FLAT Godot ui-spec (with provenance).
export function mapToUiSpec(composed, tokens, engineMap, { fonts = {} } = {}) {
  const palette = clone(tokens.palette ?? {});
  const typography = {};
  for (const [role, entry] of Object.entries(tokens.typography ?? {})) {
    typography[role] = { font: resolveFont(role, entry, fonts, engineMap), size: entry.size };
  }
  const styles = {};
  for (const [name, st] of Object.entries(tokens.styles ?? {})) {
    styles[name] = tokenStyleToDef(st, palette, engineMap.styleType ?? "StyleBoxFlat");
  }
  const spec = {
    screen: composed.screen,
    screen_type: composed.type,
    viewport: composed.viewport,
    palette,
    typography,
    styles,
    elements: (composed.elements ?? []).map((e) => mapElement(e, engineMap)),
  };
  if (Array.isArray(composed.assets_needed) && composed.assets_needed.length)
    spec.assets_needed = composed.assets_needed;
  return spec;
}

// Full resolve: compose -> map -> stamp provenance. Returns { uiSpec, warnings }.
export function resolveScreen({ tokens, template, instance, engineMap, fonts = {} }) {
  const composed = composeScreen(template, instance);
  const uiSpec = mapToUiSpec(composed, tokens, engineMap, { fonts });
  uiSpec.resolved_from = { template: template.template, instance: instance.screen };
  return { uiSpec, warnings: composed.warnings };
}

const HEX = /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

// Deps-free validation of the load-bearing ui-spec invariants (we have no ajv): required top-level
// keys, every element id+node_type with node_type in the schema enum (catches a CanvasLayer leak or a
// bad mapping), hex palette/bg colors, and typography font(string)+size(int). Returns error strings.
export function validateUiSpec(spec, { nodeTypes } = {}) {
  const errors = [];
  const types = nodeTypes; // engine-map node set; when absent, skip the enum check (presence still required)
  for (const k of ["screen", "viewport", "elements"])
    if (spec[k] == null) errors.push(`missing required "${k}"`);
  const checkEl = (e, path) => {
    if (!e.id) errors.push(`${path}: element missing id`);
    if (!e.node_type) errors.push(`${path} (${e.id}): missing node_type`);
    else if (types && !types.has(e.node_type))
      errors.push(`${path} (${e.id}): node_type "${e.node_type}" not in engine-map nodes`);
    (e.children ?? []).forEach((c, i) => {
      checkEl(c, `${path}/${e.id}[${i}]`);
    });
  };
  (spec.elements ?? []).forEach((e, i) => {
    checkEl(e, `elements[${i}]`);
  });
  for (const [name, hex] of Object.entries(spec.palette ?? {}))
    if (!HEX.test(hex)) errors.push(`palette.${name} "${hex}" is not a hex color`);
  for (const [role, t] of Object.entries(spec.typography ?? {})) {
    // Built-in-default policy: font may be null/absent (engine built-in theme font); only a non-string,
    // non-null value is an error.
    if (t.font != null && typeof t.font !== "string")
      errors.push(
        `typography.${role}: font must be a string or null (got ${JSON.stringify(t.font)})`,
      );
    if (!Number.isInteger(t.size)) errors.push(`typography.${role}: size must be an integer`);
  }
  return errors;
}

// --- CLI: resolve every instance under a project's docs/ui/ into ui-spec files ---
export function resolveProject({
  root = ".",
  uiDir = "docs/ui",
  outDir = "docs/ui/specs",
  engine = "godot",
  unityUiSystem,
  fonts = {},
  dryRun = false,
} = {}) {
  const J = (...p) => join(root, ...p);
  const tokens = existsSync(J(uiDir, "tokens.json")) ? readJson(J(uiDir, "tokens.json")) : {};
  const engineMap = activeEngineMap(engine, { unityUiSystem });
  const tmplDir = J(uiDir, "templates");
  const templates = {};
  if (existsSync(tmplDir))
    for (const f of readdirSync(tmplDir).filter((f) => f.endsWith(".template.json"))) {
      const t = readJson(join(tmplDir, f));
      templates[t.template] = t;
    }
  const instDir = J(uiDir, "instances");
  const types = engineNodeTypes(engineMap);
  const results = [];
  if (existsSync(instDir))
    for (const f of readdirSync(instDir).filter((f) => f.endsWith(".instance.json"))) {
      const instance = readJson(join(instDir, f));
      const template = templates[instance.extends];
      if (!template) {
        results.push({
          screen: instance.screen,
          errors: [`unknown template "${instance.extends}"`],
          warnings: [],
        });
        continue;
      }
      const { uiSpec, warnings } = resolveScreen({ tokens, template, instance, engineMap, fonts });
      const errors = validateUiSpec(uiSpec, { nodeTypes: types });
      if (!errors.length && !dryRun) {
        mkdirSync(J(outDir), { recursive: true });
        writeFileSync(J(outDir, `${instance.screen}.json`), JSON.stringify(uiSpec, null, 2) + "\n");
      }
      results.push({
        screen: instance.screen,
        errors,
        warnings,
        written: !errors.length && !dryRun,
      });
    }
  return results;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const cfg = existsSync(CONFIG_PATH) ? readJson(CONFIG_PATH) : {};
  const results = resolveProject({
    root: opt("--root", "."),
    engine: opt("--engine", cfg.engine ?? "godot"),
    unityUiSystem: opt("--ui-system", cfg.unityUiSystem),
    dryRun: argv.includes("--dry-run"),
  });
  let bad = 0;
  for (const r of results) {
    for (const w of r.warnings) console.warn(`[ui-resolve] WARN ${r.screen}: ${w}`);
    if (r.errors.length) {
      bad++;
      for (const e of r.errors) console.error(`[ui-resolve] ERROR ${r.screen}: ${e}`);
    } else console.log(`[ui-resolve] ${r.written ? "wrote" : "ok"} ${r.screen}`);
  }
  process.exit(bad ? 1 : 0);
}
