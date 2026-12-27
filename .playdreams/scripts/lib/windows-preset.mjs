// windows-preset — the "Windows Desktop" export preset of a Godot project, and the export template it
// needs. Used by preflight.mjs, export-smoke.mjs and export-windows.mjs.
//
// Presets are read as text and one is only ever APPENDED, so every byte of the others survives.
// Template names (windows_debug_x86_64.exe, windows_release_x86_64.exe) are the ones Godot 4.8 itself
// prints when they are missing. Godot loads only the folder that matches its own version.
import { existsSync } from "node:fs";
import path from "node:path";
import { sectionKeys, splitSections } from "../export-ios-preset.mjs";
import { lintExportPresets } from "../lint-export-presets.mjs";
import { pickPreset } from "./pick-preset.mjs";

export const WINDOWS_PLATFORM = "Windows Desktop";
export const DEFAULT_ARCH = "x86_64";
export const ADD_PRESET = "node .playdreams/scripts/export-windows.mjs --add-preset";

const unquoteEscapes = (s) => String(s ?? "").replace(/\\(["\\])/g, "$1");

/** Every preset in the file: { index, name, platform, runnable, keys, options }. */
export function readPresets(text) {
  const src = String(text ?? "");
  const sections = splitSections(src);
  return sections.flatMap((s) => {
    const index = /^preset\.(\d+)$/.exec(s.name)?.[1];
    if (index === undefined) return [];
    const opt = sections.find((o) => o.name === `${s.name}.options`);
    const keys = sectionKeys(src, s);
    return {
      index: Number(index),
      name: unquoteEscapes(keys.name),
      platform: keys.platform ?? "",
      runnable: keys.runnable === "true",
      keys,
      options: opt ? sectionKeys(src, opt) : {},
    };
  });
}

/**
 * The Windows preset to build: the one asked for, else the only or the obvious one (pick-preset.mjs).
 * A real tie is refused, never guessed.
 */
export function resolveWindowsPreset(text, wanted = null, { release = false } = {}) {
  const all = readPresets(text).filter((p) => p.platform === WINDOWS_PLATFORM);
  const names = all.map((p) => `"${p.name}"`).join(", ");
  if (wanted) {
    const hit = all.find((p) => p.name === wanted);
    return hit
      ? { ok: true, preset: hit }
      : { ok: false, reason: `no Windows preset named "${wanted}" (found: ${names || "none"})` };
  }
  if (!all.length)
    return {
      ok: false,
      missing: true,
      reason: `export_presets.cfg has no "${WINDOWS_PLATFORM}" preset. Add one with: ${ADD_PRESET}`,
    };
  const pick = pickPreset(all, { defaultName: WINDOWS_PLATFORM, release });
  return pick
    ? { ok: true, preset: pick, among: all.map((p) => p.name) }
    : {
        ok: false,
        reason: `${all.length} Windows presets (${names}). Name one "${WINDOWS_PLATFORM}", or pass --preset <name> to export-windows.mjs`,
      };
}

/**
 * Append a Windows preset when the project has none. Returns { ok, changed, text, name, exclude }.
 * It takes over the include and exclude filters of the first preset, so files the project already
 * keeps out of its other builds stay out of this one (a filter that would strip addons/ is not copied).
 */
export function addWindowsPreset(text) {
  const src = String(text ?? "");
  const presets = readPresets(src);
  const has = presets.find((p) => p.platform === WINDOWS_PLATFORM);
  if (has) return { ok: true, changed: false, text: src, name: has.name };
  // Godot reads preset.0, preset.1, ... and stops at the first gap.
  const index = presets.length;
  if (presets.some((p, i) => p.index !== i))
    return {
      ok: false,
      changed: false,
      text: src,
      reason:
        "the presets in export_presets.cfg are not numbered 0, 1, 2, … Fix that in Godot first",
    };
  const taken = new Set(presets.map((p) => p.name));
  const name = taken.has(WINDOWS_PLATFORM) ? "Windows" : WINDOWS_PLATFORM;
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const block = (include, exclude) =>
    [
      `[preset.${index}]`,
      "",
      `name="${name}"`,
      `platform="${WINDOWS_PLATFORM}"`,
      "runnable=true",
      'export_filter="all_resources"',
      `include_filter="${include}"`,
      `exclude_filter="${exclude}"`,
      "",
      `[preset.${index}.options]`,
      "",
      "debug/export_console_wrapper=1",
      "binary_format/embed_pck=false",
      `binary_format/architecture="${DEFAULT_ARCH}"`,
      "texture_format/s3tc_bptc=true",
      "",
    ].join(eol);
  const from = presets[0]?.keys ?? {};
  const include = from.include_filter ?? "";
  let exclude = from.exclude_filter ?? "";
  if (lintExportPresets(block(include, exclude)).level !== "ok") exclude = "";
  const head = src.trim() ? `${src.replace(/(\r?\n)*$/, "")}${eol}${eol}` : "";
  return { ok: true, changed: true, text: head + block(include, exclude), name, exclude };
}

export const presetArch = (preset) =>
  preset?.options?.["binary_format/architecture"] || DEFAULT_ARCH;

export const templateFile = (mode, arch = DEFAULT_ARCH) => `windows_${mode}_${arch}.exe`;

/**
 * The export template for `mode` ("debug" | "release"): the preset's own custom template when it names
 * one, else the official file for this exact Godot version (or its .NET build). { ok, path, reason }.
 */
export function windowsTemplate({
  mode,
  preset = null,
  templatesDir,
  version,
  projectDir = ".",
  existsFn = existsSync,
}) {
  const custom = unquoteEscapes(preset?.options?.[`custom_template/${mode}`]).trim();
  if (custom) {
    const p = path.resolve(projectDir, custom.replace(/^res:\/\//, ""));
    return existsFn(p)
      ? { ok: true, path: p, custom: true }
      : { ok: false, reason: `the preset's custom_template/${mode} is not there: ${p}` };
  }
  const file = templateFile(mode, presetArch(preset));
  if (!version)
    return {
      ok: false,
      reason: `Godot's version could not be read, so ${file} could not be looked up (check GODOT_BIN)`,
    };
  const dirs = [version, `${version}.mono`].map((v) => path.join(String(templatesDir ?? ""), v));
  const hit = templatesDir && dirs.find((d) => existsFn(path.join(d, file)));
  return hit
    ? { ok: true, path: path.join(hit, file) }
    : {
        ok: false,
        reason:
          `missing export template ${file} for Godot ${version} (looked in ${templatesDir ? dirs[0] : "no templates folder"}). ` +
          "In Godot: Editor > Manage Export Templates > Download",
      };
}
