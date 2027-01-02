// Pure Godot export scope: does one export preset pack a given res-relative file into the game?
// No fs. Callers supply the per-file facts (gdignore, `.import` importer, dependency edges).
//
// Godot's order per preset: start set from `export_filter`, add `include_filter` matches, remove
// `exclude_filter` matches (exclude wins). Filter tokens use Godot's anchored, case-insensitive,
// `*`-spans-`/` matching: the one shared implementation lives in lint-export-presets.mjs.
// Never in game, whatever the filters: under a `.gdignore` directory, under `.godot/`, an
// `importer="skip"` file, a path outside `res://`.

import {
  godotGlobMatches,
  normalizeGlobToken,
  parsePresets,
  splitExcludeFilter,
  stripQuotes,
} from "./lint-export-presets.mjs";

// Media with a Godot importer (texture importers + Theora video). mp4/webm/mov/gif have none.
export const GODOT_IMPORTABLE = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "svg",
  "bmp",
  "tga",
  "exr",
  "hdr",
  "ktx",
  "dds",
  "ogv",
]);

// Non-media files `all_resources` also packs (resource formats and other importers). A caller with
// better knowledge passes the `importable` fact instead.
const RESOURCE_EXT = new Set([
  "tscn",
  "scn",
  "tres",
  "res",
  "gd",
  "cs",
  "gdshader",
  "gdshaderinc",
  "gdextension",
  "json",
  "wav",
  "ogg",
  "mp3",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "fnt",
  "glb",
  "gltf",
  "obj",
  "fbx",
  "dae",
  "blend",
  "csv",
  "translation",
]);

export const PLATFORM_TARGET = { Web: "web", Android: "android", iOS: "ios" };

function exportFiles(value) {
  if (value == null) return [];
  const out = [];
  for (const m of String(value).matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    const rel = normalizeGlobToken(m[1]);
    if (rel) out.push(rel);
  }
  return out;
}

// [{ name, platform, exportFilter, include, exclude, files }] in preset index order.
export function parseExportPresets(text) {
  try {
    const { presets } = parsePresets(String(text ?? ""));
    return [...presets.entries()]
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([, map]) => ({
        name: stripQuotes(map.name ?? ""),
        platform: stripQuotes(map.platform ?? ""),
        exportFilter: stripQuotes(map.export_filter ?? "all_resources") || "all_resources",
        include: splitExcludeFilter(map.include_filter),
        exclude: splitExcludeFilter(map.exclude_filter),
        files: exportFiles(map.export_files),
      }));
  } catch {
    return [];
  }
}

// Presets whose platform maps to a declared target; every preset when none is declared or none maps.
export function selectPresets(presets, targets) {
  const list = Array.isArray(presets) ? presets : [];
  const wanted = new Set(
    (Array.isArray(targets) ? targets : []).map((t) => String(t).toLowerCase()),
  );
  if (!wanted.size) return list;
  const picked = list.filter((p) => wanted.has(PLATFORM_TARGET[p.platform]));
  return picked.length ? picked : list;
}

function extOf(rel) {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function outsideRes(raw) {
  const s = String(raw ?? "").replace(/\\/g, "/");
  if (/^[a-zA-Z]:/.test(s) || s.startsWith("/") || /^[a-z]+:\/\//i.test(s.replace(/^res:\/\//, "")))
    return true;
  return normalizeGlobToken(s).split("/").includes("..");
}

function neverReason(raw, rel, facts) {
  if (outsideRes(raw)) return "outside res://";
  if (rel.toLowerCase() === ".godot" || rel.toLowerCase().startsWith(".godot/"))
    return "under res://.godot/";
  if (facts.gdignored) return "under a directory holding .gdignore";
  if (facts.importer === "skip") return 'importer="skip" in its .import file';
  return null;
}

function firstMatch(tokens, rel) {
  return tokens.find((t) => godotGlobMatches(t, rel)) ?? null;
}

function closure(roots, deps) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const rel = normalizeGlobToken(stack.pop());
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    if (typeof deps === "function") for (const d of deps(rel) ?? []) stack.push(d);
  }
  return seen;
}

// Listed files plus the dependencies only they use (every dependent is itself removed).
function excludedSet(files, deps, dependents) {
  const removed = new Set(files.map((f) => normalizeGlobToken(f)));
  if (typeof dependents !== "function") return removed;
  const candidates = [...closure(files, deps)].filter((r) => !removed.has(r));
  let changed = true;
  while (changed) {
    changed = false;
    for (const rel of candidates) {
      if (removed.has(rel)) continue;
      const users = [...(dependents(rel) ?? [])].map((u) => normalizeGlobToken(u));
      if (users.length && users.every((u) => removed.has(u))) {
        removed.add(rel);
        changed = true;
      }
    }
  }
  return removed;
}

function isImportable(rel, facts) {
  if (typeof facts.importable === "boolean") return facts.importable;
  const ext = extOf(rel);
  return GODOT_IMPORTABLE.has(ext) || RESOURCE_EXT.has(ext);
}

function allResources(rel, facts, label) {
  if (isImportable(rel, facts))
    return { included: true, reason: `${label}: importable or resource file` };
  const ext = extOf(rel);
  return {
    included: false,
    reason: `${label}: no importer for ${ext ? `.${ext}` : "this file"} and no include_filter match`,
  };
}

function baseSet(preset, rel, facts) {
  const mode = preset.exportFilter || "all_resources";
  const files = Array.isArray(preset.files) ? preset.files : [];
  if (mode === "scenes" || mode === "resources") {
    const listed = new Set(files.map((f) => normalizeGlobToken(f)));
    if (listed.has(rel)) return { included: true, reason: `${mode}: listed in export_files` };
    if (closure(files, facts.deps).has(rel))
      return { included: true, reason: `${mode}: dependency of a listed file` };
    return { included: false, reason: `${mode}: not a listed file or its dependency` };
  }
  if (mode === "exclude") {
    const listed = new Set(files.map((f) => normalizeGlobToken(f)));
    if (listed.has(rel)) return { included: false, reason: "exclude: listed in export_files" };
    if (excludedSet(files, facts.deps, facts.dependents).has(rel))
      return { included: false, reason: "exclude: used only by excluded files" };
    return allResources(rel, facts, "exclude");
  }
  // all_resources, and any mode this parser does not know (the safe side: counted in game).
  return allResources(
    rel,
    facts,
    mode === "all_resources" ? "all_resources" : `${mode} (treated as all_resources)`,
  );
}

// One preset's verdict for one res-relative path.
// facts: { importable?: boolean, gdignored?: boolean, importer?: string, deps?: rel => rel[],
//          dependents?: rel => rel[] }   (deps/dependents: direct edges from the usage graph)
export function godotIncluded(preset, resRel, facts = {}) {
  const f = facts ?? {};
  const rel = normalizeGlobToken(resRel);
  const never = neverReason(resRel, rel, f);
  if (never) return { included: false, reason: never };
  const ex = firstMatch(preset?.exclude ?? [], rel);
  if (ex) return { included: false, reason: `exclude_filter token "${ex}"` };
  const inc = firstMatch(preset?.include ?? [], rel);
  if (inc) return { included: true, reason: `include_filter token "${inc}"` };
  return baseSet(preset ?? {}, rel, f);
}

// In game when ANY preset packs it; names the presets that do and each preset's reason.
export function godotIncludedAny(presets, resRel, facts = {}) {
  const names = [];
  const reasons = {};
  for (const p of Array.isArray(presets) ? presets : []) {
    const r = godotIncluded(p, resRel, facts);
    reasons[p.name] = r.reason;
    if (r.included) names.push(p.name);
  }
  return { included: names.length > 0, presets: names, reasons };
}
