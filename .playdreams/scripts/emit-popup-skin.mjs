#!/usr/bin/env node
// emit-popup-skin — DETERMINISTIC emitter: a per-skin SPEC (ui/skins/<id>/skin.spec.json) + the frozen
// slot contract (ui/popup_kit/popup-skin.contract.json) -> ONE `PopupSkin` Godot resource
// (ui/skins/<id>/skin.tres). It makes a PopupSkin a GENERATED artifact from a token/spec source,
// exactly the way emit-godot-theme.mjs compiles main.tres from docs/ui/tokens.json.
//
// The runtime PopupSkinComposer turns the emitted skin.tres into the live Popup* Theme; this emitter
// only produces the skin DATA (texture slots + palette + fonts + per-slot procedural metrics). It
// never composes styleboxes — that stays the single GDScript composer, so the two can't drift.
//
// Slots, palette keys and font roles are read from the CONTRACT (lib/popup-skin-fields.mjs); each
// skin resolves `$token` colours from its own token file (`tokens` in the spec, default
// docs/ui/tokens.json). An unknown slot or font role is an error naming the contract's list.
// For every contract slot it reports the tier the skin resolves to at runtime — explicit texture
// (tier 1) -> procedural fill (tier 2) -> framework emergency grey (tier 3) — and warns on tier 3.
//
// Same spec + contract in  ->  byte-identical .tres out (no LLM, golden-file testable, headless).
// `--check` normalises line endings first, so a CRLF checkout of a current skin reads as current.
//
//   node .playdreams/scripts/emit-popup-skin.mjs --skin brown       # one skin
//   node .playdreams/scripts/emit-popup-skin.mjs --all              # every skin in skins.json
//   node .playdreams/scripts/emit-popup-skin.mjs --skin green --check   # CI: fail if out-of-date
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { colorLine, f32str, parseColor } from "./lib/popup-skin-color.mjs";
import {
  assertKnownFonts,
  assertKnownSlots,
  loadSkinTokens,
  skinFields,
} from "./lib/popup-skin-fields.mjs";
import { EXIT, report, unverifiable, verdict } from "./verdict.mjs";

export { colorLine, f32str, parseColor };

const v4Line = (arr) => `Vector4i(${arr.map((n) => Math.trunc(n)).join(", ")})`;

// --- stable ext_resource ids (deterministic; no Math.random, golden-testable) ------------------------
function suffix(seed) {
  let h = 5381;
  for (const ch of `pd:${seed}`) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  return h.toString(36).slice(0, 5).padStart(5, "0");
}

const SCRIPT_PATH = "res://ui/popup_kit/popup_skin.gd";

// spec + contract -> { text, warnings, tiers }. Pure & deterministic.
export function emitPopupSkin(spec, contract, { tokens = null } = {}) {
  const warnings = [];
  const { slotIds, palette, fonts: fontProps } = skinFields(contract);
  const specSlots = spec.slots || {};
  const textures = spec.textures || {};
  assertKnownSlots(spec, slotIds);
  assertKnownFonts(spec, fontProps);
  for (const k of Object.keys(spec.palette || {}))
    if (!(k in palette)) warnings.push(`unknown palette key "${k}" (not in contract skinFields)`);

  // --- ext_resource registry (deterministic order: fonts, icons, slot textures, script last) ---------
  const ext = []; // { type, path, id }
  const idByPath = new Map();
  let n = 0;
  const reg = (type, path) => {
    if (idByPath.has(path)) return idByPath.get(path);
    n += 1;
    const id = `${n}_${suffix(path)}`;
    idByPath.set(path, id);
    ext.push({ type, path, id });
    return id;
  };
  const fontType = (p) => (/\.(ttf|otf|woff2?|fnt)$/i.test(p) ? "FontFile" : "Resource");
  const fonts = spec.fonts || {};
  const fontIds = {};
  for (const role of Object.keys(fontProps))
    if (fonts[role]) fontIds[role] = reg(fontType(fonts[role]), fonts[role]);
  const iconIds = {};
  for (const [role, path] of Object.entries(spec.icons || {}))
    iconIds[role] = reg("Texture2D", path);
  const texIds = {};
  for (const slot of slotIds) if (textures[slot]) texIds[slot] = reg("Texture2D", textures[slot]);
  const scriptId = reg("Script", SCRIPT_PATH);

  // --- fallback-tier report (honor the fallback ladder) ----------------------------------------------
  const tiers = {};
  for (const slot of slotIds) {
    if (textures[slot]) tiers[slot] = "texture";
    else {
      const specSurface = specSlots[slot]?.surface;
      const procFill = contract.slots[slot]?.proc?.fill;
      tiers[slot] = specSurface
        ? "procedural(skin)"
        : procFill
          ? "procedural(contract)"
          : "emergency";
    }
    if (tiers[slot] === "emergency")
      warnings.push(
        `slot "${slot}" resolves to the EMERGENCY grey (no texture, no skin fill, no contract fill)`,
      );
  }

  // --- [resource] body -------------------------------------------------------------------------------
  const props = [];
  props.push(`script = ExtResource("${scriptId}")`);
  props.push(`id = &"${spec.id}"`);
  props.push(`title = ${JSON.stringify(spec.title || "")}`);
  for (const slot of slotIds)
    if (texIds[slot]) props.push(`${slot} = ExtResource("${texIds[slot]}")`);
  for (const key of Object.keys(palette)) {
    const raw = spec.palette && key in spec.palette ? spec.palette[key] : palette[key];
    props.push(`${key} = ${colorLine(raw, tokens)}`);
  }
  for (const role of Object.keys(fontProps))
    if (fontIds[role]) props.push(`${fontProps[role]} = ExtResource("${fontIds[role]}")`);

  // icon_overrides — alphabetical (matches Godot's dict save order in the hand-authored skins).
  const iconRoles = Object.keys(iconIds).sort();
  if (iconRoles.length)
    props.push(
      dictBlock(
        "icon_overrides",
        "StringName, Texture2D",
        iconRoles.map((r) => [r, `ExtResource("${iconIds[r]}")`]),
      ),
    );

  // Per-slot procedural metric dicts, fanned out from spec.slots. Each dict only lists the slots that
  // supply that field, alphabetically — reproducing the exact per-dict key sets of a hand-authored skin.
  const pick = (field, fmt) => {
    const rows = [];
    for (const slot of Object.keys(specSlots).sort()) {
      const s = specSlots[slot];
      if (s && field in s && s[field] != null) rows.push([slot, fmt(s[field])]);
    }
    return rows;
  };
  const dicts = [
    ["surface_tints", "StringName, Color", pick("surface", (v) => colorLine(v, tokens))],
    ["border_tints", "StringName, Color", pick("border", (v) => colorLine(v, tokens))],
    ["border_widths", "StringName, Vector4i", pick("borderW", v4Line)],
    ["corner_radii", "StringName, Vector4i", pick("radius", v4Line)],
    ["margins", "StringName, Vector4i", pick("margins", v4Line)],
    ["expand_margins", "StringName, Vector4i", pick("expand", v4Line)],
  ];
  for (const [name, typeArgs, rows] of dicts)
    if (rows.length) props.push(dictBlock(name, typeArgs, rows));

  // state_tints (rarely used) — top-level "state" -> colour.
  if (spec.stateTints && Object.keys(spec.stateTints).length) {
    const rows = Object.keys(spec.stateTints)
      .sort()
      .map((k) => [k, colorLine(spec.stateTints[k], tokens)]);
    props.push(dictBlock("state_tints", "StringName, Color", rows));
  }

  // --- header + assembly -----------------------------------------------------------------------------
  const loadSteps = ext.length + 1; // ext_resources + the [resource] itself (0 sub_resources)
  const uid = spec.uid || `uid://${stableUid(spec.id)}`;
  const header = `[gd_resource type="Resource" script_class="PopupSkin" load_steps=${loadSteps} format=3 uid="${uid}"]`;
  const gen = `; GENERATED by .playdreams/scripts/emit-popup-skin.mjs from ui/skins/${spec.id}/skin.spec.json — do not hand-edit.`;
  const extLines = ext.map((e) => `[ext_resource type="${e.type}" path="${e.path}" id="${e.id}"]`);
  const text = [header, gen, "", ...extLines, "", "[resource]", ...props, ""].join("\n");
  return { text, warnings, tiers };
}

function dictBlock(name, typeArgs, rows) {
  const body = rows.map(([k, v]) => `&"${k}": ${v}`).join(",\n");
  return `${name} = Dictionary[${typeArgs}]({\n${body}\n})`;
}
function stableUid(seed) {
  let h = 5381;
  for (const ch of `pd:skin:${seed}`) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  return `c${h.toString(36)}`;
}

// --- IO ----------------------------------------------------------------------------------------------
function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}
const normEol = (s) => s.replace(/\r\n?/g, "\n");

function registrySkins(gameRoot) {
  const p = join(gameRoot, "ui/skins/skins.json");
  if (!existsSync(p)) return [];
  const reg = readJson(p);
  return (reg.skins || []).map((s) => s.id);
}

// THE `--all --check` VACUOUS PASS, as a pure function so it is testable without a skin tree.
// No registered skins (or none with a spec) used to exit 0 — "every skin is up to date" on a project
// with no skins. `of` is the population the registry named; `checked` the number actually compared.
// A registry entry with no `skin.spec.json` is still SKIPPED under `--all`, but appears in `of`.
export function checkVerdict({ ids = [], results = [], changed = 0, all = false } = {}) {
  if (results.length === 0)
    return unverifiable(
      ids.length === 0
        ? all
          ? "no skin is registered in ui/skins/skins.json — `--all --check` compared nothing, which is not the same as every skin being current"
          : "no --skin was named and --all was not passed, so this check had no subject"
        : `all ${ids.length} registered skin(s) lack a skin.spec.json — nothing was compared`,
      { of: ids.length, unit: "skin(s) compared" },
    );
  const stale = results.filter((r) => !r.isSame).map((r) => r.id);
  return verdict({
    status: changed ? "fail" : "pass",
    checked: results.length,
    of: ids.length,
    unit: "skin(s) compared",
    ...(changed
      ? { reason: `${changed} skin .tres file(s) are out of date: ${stale.join(", ")}` }
      : {}),
    detail:
      results.length < ids.length
        ? `${ids.length - results.length} registered skin(s) have no skin.spec.json and were skipped`
        : undefined,
  });
}

export function run({ root = ".", skin, all = false, out, check = false, quiet = false } = {}) {
  const gameRoot = resolveGameRoot(root);
  const contract = readJson(join(gameRoot, "ui/popup_kit/popup-skin.contract.json"));
  const ids = all ? registrySkins(gameRoot) : [skin];
  let changed = 0,
    wrote = 0;
  const results = [];
  for (const id of ids) {
    const specPath = join(gameRoot, "ui/skins", id, "skin.spec.json");
    if (!existsSync(specPath)) {
      if (all) {
        if (!quiet) console.log(`[emit-popup-skin] ${id}: no skin.spec.json — skipped`);
        continue;
      }
      throw new Error(`no spec: ${specPath}`);
    }
    const spec = readJson(specPath);
    const tokens = loadSkinTokens(root, spec);
    const { text, warnings, tiers } = emitPopupSkin(spec, contract, { tokens });
    const outPath = out || join(gameRoot, "ui/skins", id, "skin.tres");
    const prev = existsSync(outPath) ? readFileSync(outPath, "utf8") : null;
    const isSame = prev !== null && normEol(prev) === text;
    results.push({ id, outPath, isSame, warnings, tiers });
    if (!quiet) {
      for (const w of warnings) console.log(`[emit-popup-skin] ${id}: WARN ${w}`);
    }
    if (check) {
      if (!isSame) {
        changed += 1;
        if (!quiet) console.log(`[emit-popup-skin] ${id}: OUT OF DATE (${outPath})`);
      } else if (!quiet) console.log(`[emit-popup-skin] ${id}: up to date`);
      continue;
    }
    writeFileSync(outPath, text);
    wrote += 1;
    if (!quiet) console.log(`[emit-popup-skin] wrote ${outPath}${isSame ? " (no change)" : ""}`);
  }
  const v = check ? checkVerdict({ ids, results, changed, all }) : null;
  if (v) {
    if (!quiet) report("emit-popup-skin", v, console);
    process.exitCode = EXIT[v.status];
  }
  return { results, changed, wrote, verdict: v };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const has = (k) => argv.includes(k);
  run({
    root: opt("--root", "."),
    skin: opt("--skin", undefined),
    all: has("--all"),
    out: opt("--out", undefined),
    check: has("--check"),
  });
}
