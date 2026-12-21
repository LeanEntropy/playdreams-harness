// Billing-plugin-agnostic detection for the Android release gates (verify-manifest Tier 0,
// audit-package Tier 0.5). WHY: the gates used to require BILLING only when `godot-iap` was enabled,
// so a game shipping Google Play Billing through any OTHER plugin (GodotGooglePlayBilling, a vendor
// IAP addon, a v1 .gdap plugin) was never checked for the permission or the packaged billing classes.
//
// THE RULE: billing is required when any ENABLED plugin declares `com.android.billingclient`.
//   - v2 plugins (addons/<x>/plugin.cfg) are enabled by project.godot's [editor_plugins]. A plugin
//     declares billing through any text file in its tree (plugin.cfg, the export-plugin .gd that
//     returns its Android dependencies, a .gdap) or an AAR under addons/<x>/**/android/ whose
//     classes.jar (or bundled libs/*.jar) carries com/android/billingclient/ classes — the AAR is
//     opened, never judged by its filename alone. An enabled plugin whose only Android payload is an
//     AAR that cannot be inspected is reported as `unverifiable`, never as non-billing.
//   - v1 plugins (*.gdap) are enabled by an export-preset flag `plugins/<Name>=true` and declare
//     billing through their `[dependencies]` text.
//   - godot-iap is a special case of the rule: enabled ⇒ billing, whatever its files say.
// A billing plugin that is DISABLED while something still switches it on (its export-preset flag, or
// an iap/billing project setting set true) is a "flag-on" build: reported, never silently passed.
//
// PURE core (detectBilling, auditBillingDex) + thin fs readers (inspectAar, detectBillingInProject).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  collectFiles,
  listAabEntries,
  readAabEntriesBytes,
  readExportPresets,
} from "./audit-package-io.mjs";

export const BILLING_PACKAGE = "com.android.billingclient";
export const BILLING_DEX_PREFIX = "com/android/billingclient";

const fwd = (p) => String(p || "").replaceAll("\\", "/");
const TEXT_EXT = /\.(cfg|gdap|gd|json|gradle|xml)$/i;

function section(text, name) {
  const re = new RegExp(`\\[${name}\\]([\\s\\S]*?)(\\n\\[|$)`);
  const m = re.exec(String(text || ""));
  return m ? m[1] : "";
}

// project.godot [editor_plugins] enabled=PackedStringArray(...) → res-relative plugin.cfg paths.
export function enabledEditorPlugins(projectGodotText) {
  const arr = /enabled\s*=\s*PackedStringArray\(([\s\S]*?)\)/.exec(
    section(projectGodotText, "editor_plugins"),
  );
  if (!arr) return [];
  return [...arr[1].matchAll(/"([^"]+)"/g)].map((m) => fwd(m[1]).replace(/^res:\/\//, ""));
}

// Back-compat: is godot-iap enabled? (the special case of the rule, kept for existing callers)
export function iapEnabledInProject(projectGodotText) {
  return enabledEditorPlugins(projectGodotText).some((p) =>
    /(^|\/)godot-iap\/plugin\.cfg$/.test(p),
  );
}

// export_presets.cfg `plugins/<Name>=true` → lower-cased names (v1 plugin enablement flags).
export function presetPluginFlags(exportPresetsText) {
  const out = new Set();
  for (const m of String(exportPresetsText || "").matchAll(
    /^\s*plugins\/([^=\s]+)\s*=\s*true\s*$/gm,
  ))
    out.add(m[1].toLowerCase());
  return out;
}

// project.godot settings OUTSIDE [editor_plugins] whose key names iap/billing and are set true.
export function projectBillingFlags(projectGodotText) {
  const out = [];
  let sec = "";
  for (const line of String(projectGodotText || "").split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (h) {
      sec = h[1];
      continue;
    }
    const m = /^\s*([^=\s]+)\s*=\s*true\s*$/.exec(line);
    if (m && sec !== "editor_plugins" && /(iap|billing)/i.test(m[1])) out.push(`${sec}/${m[1]}`);
  }
  return out;
}

const gdapName = (f) =>
  /^\s*name\s*=\s*"([^"]+)"/m.exec(section(f.text, "config"))?.[1] ||
  fwd(f.relPath)
    .split("/")
    .pop()
    .replace(/\.gdap$/i, "");

// AAR (ZIP) bytes → { billing: true|false|null, reason? }: opens classes.jar and any libs/*.jar (each a
// nested ZIP) and looks for com/android/billingclient/ entries. null = the AAR could not be inspected.
export function inspectAar(bytes) {
  try {
    const jars = readAabEntriesBytes("aar", {
      match: (n) => /^(classes\.jar|libs\/[^/]+\.jar)$/.test(n),
      readFileFn: () => Buffer.from(bytes),
    });
    const hit = (j) =>
      listAabEntries(j.name, { readFileFn: () => j.bytes }).some((e) =>
        e.startsWith(`${BILLING_DEX_PREFIX}/`),
      );
    return { billing: jars.some(hit) };
  } catch (e) {
    return { billing: null, reason: String(e?.message ?? e) };
  }
}

// PURE. files: [{ relPath (project-relative, forward or back slashes), text, aar? }] — an AAR carries
// `aar` = inspectAar()'s verdict (absent = not inspected).
// → { requireBilling, sources:[{ plugin, kind, via }], flagOn:[{ plugin, flags, detail }],
//     unverifiable:[{ plugin, aars, detail }] }
export function detectBilling({ projectGodotText = "", exportPresetsText = "", files = [] } = {}) {
  const enabled = new Set(enabledEditorPlugins(projectGodotText).map((p) => p.toLowerCase()));
  const presetFlags = presetPluginFlags(exportPresetsText);
  const settingFlags = projectBillingFlags(projectGodotText);
  const addons = new Map(); // "addons/<x>" → { cfgs:[], via:[] }
  const sources = [];
  const flagOn = [];
  const unverifiable = [];
  const gdapOn = new Set(); // "addons/<x>" trees already enabled through a v1 .gdap preset flag

  for (const f of files) {
    const rel = fwd(f.relPath);
    if (!/\.gdap$/i.test(rel) || !String(f.text || "").includes(BILLING_PACKAGE)) continue;
    const name = gdapName(f);
    if (!presetFlags.has(name.toLowerCase())) continue;
    sources.push({ plugin: name, kind: "v1-gdap", via: [rel] });
    gdapOn.add(rel.split("/").slice(0, 2).join("/"));
  }
  for (const f of files) {
    const rel = fwd(f.relPath);
    const seg = rel.split("/");
    if (seg[0] !== "addons" || seg.length < 3) continue;
    const key = `addons/${seg[1]}`;
    const a = addons.get(key) || { name: seg[1], cfgs: [], via: [], uninspected: [] };
    addons.set(key, a);
    if (seg[seg.length - 1] === "plugin.cfg") a.cfgs.push(rel.toLowerCase());
    if (TEXT_EXT.test(rel) && String(f.text || "").includes(BILLING_PACKAGE)) a.via.push(rel);
    const inAndroid = seg.slice(2, -1).some((s) => s.toLowerCase() === "android");
    if (inAndroid && /\.aar$/i.test(rel)) {
      if (f.aar?.billing === true || /billing/i.test(seg[seg.length - 1])) a.via.push(rel);
      else if (f.aar?.billing !== false) a.uninspected.push(rel);
    }
  }
  for (const [key, a] of addons) {
    if (a.name.toLowerCase() === "godot-iap") a.via.push(`${key} (godot-iap special case)`);
    const isEnabled = a.cfgs.some((c) => enabled.has(c));
    if (!a.via.length && isEnabled && a.uninspected.length && !gdapOn.has(key))
      unverifiable.push({
        plugin: a.name,
        aars: a.uninspected,
        detail: `enabled plugin '${a.name}' ships Android AAR(s) that could not be inspected for billing classes: ${a.uninspected.join(", ")}`,
      });
    if (!a.via.length || gdapOn.has(key)) continue;
    if (isEnabled) {
      sources.push({ plugin: a.name, kind: "editor-plugin", via: a.via });
      continue;
    }
    const flags = [
      ...(presetFlags.has(a.name.toLowerCase())
        ? [`export_presets.cfg plugins/${a.name}=true`]
        : []),
      ...settingFlags.map((s) => `project.godot ${s}=true`),
    ];
    if (flags.length)
      flagOn.push({
        plugin: a.name,
        flags,
        detail: `billing plugin '${a.name}' is NOT enabled in [editor_plugins] but ${flags.join(", ")} — the build ships IAP switched on with no billing plugin`,
      });
  }
  // godot-iap enabled ⇒ billing even when its files were not scanned (special case of the rule).
  if (iapEnabledInProject(projectGodotText) && !sources.some((s) => s.plugin === "godot-iap"))
    sources.push({
      plugin: "godot-iap",
      kind: "editor-plugin",
      via: ["[editor_plugins] godot-iap"],
    });
  return { requireBilling: sources.length > 0, sources, flagOn, unverifiable };
}

// fs reader: everything under addons/ (text + AARs, each AAR opened by inspectAar) and the v1
// android/plugins/*.gdap descriptors.
export function readBillingFiles(projectDir, opts = {}) {
  const readFileFn = opts.readFileFn ?? readFileSync;
  const pick = (dir, match, wantText) =>
    collectFiles(path.join(projectDir, dir), { ...opts, maxDepth: 8, match, wantText }).map(
      (f) => ({ relPath: `${dir}/${f.relPath}`, text: f.text }),
    );
  const withAar = (f) => {
    try {
      return { ...f, aar: inspectAar(readFileFn(path.join(projectDir, ...f.relPath.split("/")))) };
    } catch (e) {
      return { ...f, aar: { billing: null, reason: String(e?.message ?? e) } };
    }
  };
  return [
    ...pick("addons", (n) => TEXT_EXT.test(n), true),
    ...pick("addons", (n) => /\.aar$/i.test(n), false).map(withAar),
    ...pick("android/plugins", (n) => /\.gdap$/i.test(n), true),
  ];
}

const readText = (p, { existsFn = existsSync, readFileFn = readFileSync } = {}) => {
  try {
    return existsFn(p) ? String(readFileFn(p, "utf8")) : "";
  } catch {
    return "";
  }
};

// Project-level detection. Injected projectGodotText / exportPresetsText / billingFiles win.
export function detectBillingInProject(projectDir, opts = {}) {
  return detectBilling({
    projectGodotText:
      opts.projectGodotText ?? readText(path.join(projectDir, "project.godot"), opts),
    exportPresetsText: opts.exportPresetsText ?? readExportPresets(projectDir, opts),
    files: opts.billingFiles ?? readBillingFiles(projectDir, opts),
  });
}

// PURE: does any packaged base dex carry the billing client classes? dexFiles: [{ name, bytes }].
// Absent dex, or no file carrying the class prefix, is a MISSING item (fail-closed).
export function auditBillingDex(dexFiles) {
  const list = Array.isArray(dexFiles) ? dexFiles : [];
  const hit = list.find((d) => Buffer.from(d.bytes || []).includes(BILLING_DEX_PREFIX));
  if (hit) return { ok: true, missing: [], evidence: `${BILLING_DEX_PREFIX} found in ${hit.name}` };
  return {
    ok: false,
    missing: [
      {
        type: "billing-dex",
        item: BILLING_DEX_PREFIX,
        detail: list.length
          ? `a billing plugin is enabled but no base/dex/*.dex (${list.length} scanned) carries ${BILLING_DEX_PREFIX} classes — Play Billing was stripped or never bundled`
          : "a billing plugin is enabled but the bundle has no readable base/dex/*.dex to carry the billing client",
      },
    ],
  };
}
