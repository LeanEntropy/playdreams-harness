// The PURE half of the iOS export: everything that reasons about `export_presets.cfg` text and about
// what a build must physically contain. Split from export-ios.mjs for the 300-line house limit and
// RE-EXPORTED there, so importers and tests keep one import site.
//
// Nothing here touches disk, spawns a process, or sees a credential — the whole module is text in,
// verdict out, which is why every rule below is unit-tested rather than argued about in a comment.
import path from "node:path";
import { pickPreset } from "./lib/pick-preset.mjs";

// Bundle ids that are a template's leftover rather than a decision. Shipping one is not a build
// failure — it is a build that cannot be uploaded at all, discovered after 20 minutes of CI.
const PLACEHOLDER_BUNDLE = [
  /(^|\.)example(\.|$)/i,
  /change[._-]?me/i,
  /^org\.godotengine\./i,
  /(^|\.)test(\.|$)/i,
];

// ── export_presets.cfg ───────────────────────────────────────────────────────
// Godot writes an INI-ish file of `[preset.N]` / `[preset.N.options]` section pairs. Everything below
// is pure text work on that shape so it is unit-testable with zero disk.

// Split the file into sections, keeping each one's byte range so a patch can be written back in place
// without re-serialising (and therefore without reordering or dropping keys Godot wrote).
export function splitSections(text) {
  const out = [];
  const heads = [...String(text).matchAll(/^\[([^\]\n]+)\]\s*$/gm)].map((m) => ({
    name: m[1],
    start: m.index,
    bodyStart: m.index + m[0].length,
  }));
  for (let i = 0; i < heads.length; i++) {
    const end = i + 1 < heads.length ? heads[i + 1].start : text.length;
    out.push({ name: heads[i].name, start: heads[i].start, bodyStart: heads[i].bodyStart, end });
  }
  return out;
}

// Key/value pairs of one section, quotes stripped. Only the keys we reason about matter, so an
// unparseable exotic value is simply carried as its raw text rather than rejected.
export function sectionKeys(text, section) {
  const body = text.slice(section.bodyStart, section.end);
  const keys = {};
  for (const m of body.matchAll(/^([A-Za-z0-9_/\\.]+)\s*=\s*(.*)$/gm)) {
    const raw = m[2].trim();
    keys[m[1]] = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  }
  return keys;
}

// The iOS preset: by name when the caller pinned one, else the only or the obvious one declaring
// platform="iOS" (lib/pick-preset.mjs). A real tie is never guessed: that exports the wrong bundle.
export function resolveIosPreset(text, wantedName = null) {
  const sections = splitSections(text);
  const presets = [];
  for (const s of sections) {
    if (!/^preset\.\d+$/.test(s.name)) continue;
    const k = sectionKeys(text, s);
    const opt = sections.find((o) => o.name === `${s.name}.options`) ?? null;
    presets.push({
      section: s,
      options: opt,
      name: k.name ?? "",
      platform: k.platform ?? "",
      runnable: k.runnable === "true",
    });
  }
  if (wantedName) {
    const hit = presets.find((p) => p.name === wantedName);
    return hit
      ? { ok: true, preset: hit }
      : {
          ok: false,
          reason: `no export preset named "${wantedName}" (found: ${presets.map((p) => p.name).join(", ") || "none"})`,
        };
  }
  const ios = presets.filter((p) => /^ios$/i.test(p.platform));
  const preset = pickPreset(ios, { defaultName: "iOS", release: true });
  if (preset) return { ok: true, preset, among: ios.map((p) => p.name) };
  if (!ios.length)
    return {
      ok: false,
      reason:
        'no export preset declares platform="iOS" — add one in the Godot editor (Project > Export > Add > iOS) and commit it',
    };
  return {
    ok: false,
    reason: `${ios.length} iOS presets (${ios.map((p) => p.name).join(", ")}) — pass --preset <name>; guessing would export the wrong bundle`,
  };
}

// The Xcode PRODUCT name, which is also the scheme `xcodebuild` will be asked for. Godot derives the
// emitted `.xcodeproj` name from the export path's basename, so this has to be decided here and handed
// to the archive step — a mismatch is the difference between "scheme not found" and a build.
export function productNameFor({
  options = {},
  projectGodotText = "",
  presetName = "",
  override = null,
} = {}) {
  const fromProject = /^\s*config\/name\s*=\s*"([^"]*)"/m.exec(projectGodotText)?.[1] ?? "";
  const raw = String(
    override || options["application/name"] || fromProject || presetName || "Game",
  );
  const cleaned = raw
    .replace(/[^A-Za-z0-9 _-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "Game";
}

// ── the blocking preflight ───────────────────────────────────────────────────
// Every check here is decidable from committed project source plus the team id. Anything that needs a
// credential is deliberately absent: this script cannot and must not know whether a certificate is
// valid. Returns BLOCKERS (exit non-zero) and WARNINGS (printed, never fatal).
export function presetBlockers({ options = {}, teamId = null, presetName = "" }) {
  const blockers = [];
  const warnings = [];
  const bundle = String(options["application/bundle_identifier"] ?? "").trim();
  if (!bundle)
    blockers.push(
      "application/bundle_identifier is empty — App Store Connect rejects the upload, and the failure surfaces only after signing",
    );
  else if (PLACEHOLDER_BUNDLE.some((rx) => rx.test(bundle)))
    blockers.push(
      `application/bundle_identifier "${bundle}" is a template placeholder — set the real registered id in the committed preset`,
    );
  // The two-stage split is the whole design. With export_project_only=false Godot tries the
  // .xcarchive codepath, which is compiled out of the exporting editor build, and fails in a way that
  // reads like a template problem.
  if (String(options["application/export_project_only"] ?? "") !== "true")
    blockers.push(
      "application/export_project_only is not true: export-ios.mjs sets it for its own run, because Xcode makes the .ipa; set it in the committed preset",
    );
  if (!String(teamId ?? "").trim())
    blockers.push(
      "no Apple team id — pass --team-id or set APPLE_TEAM_ID (a public team identifier, not a credential)",
    );
  if (!String(options["icons/app_store_1024x1024"] ?? "").trim())
    blockers.push(
      "icons/app_store_1024x1024 is empty — a build with no App Store icon cannot be submitted",
    );
  const short = String(options["application/short_version"] ?? "").trim();
  if (!short)
    warnings.push(
      "application/short_version is empty in the preset (pass --short-version, or the build inherits whatever is committed)",
    );
  if (!String(options["application/min_ios_version"] ?? "").trim())
    warnings.push(
      "application/min_ios_version is empty — the export falls back to Godot's default deployment target",
    );
  return { blockers, warnings, bundle, presetName };
}

// ── preset patch / restore ───────────────────────────────────────────────────
// The team id and the per-build version numbers are CI inputs, not committed values, so they are
// written into the preset for the duration of the export and restored afterwards. Pure: set (or
// insert) a key inside exactly one section's byte range, leaving every other byte untouched.
export function setPresetKey(text, section, key, value) {
  const body = text.slice(section.bodyStart, section.end);
  const line = value === true ? `${key}=true` : `${key}="${value}"`;
  const rx = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s*=.*$`, "m");
  const nextBody = rx.test(body)
    ? body.replace(rx, line)
    : `${body.replace(/\s*$/, "")}\n${line}\n`;
  return text.slice(0, section.bodyStart) + nextBody + text.slice(section.end);
}

// Apply every CI-supplied value at once. Re-resolves the section after each write because a key
// INSERT changes the byte offsets of everything after it.
export function patchPresetText(
  text,
  presetName,
  { teamId = null, version = null, shortVersion = null, projectOnly = false } = {},
) {
  const patch = [
    ["application/app_store_team_id", teamId],
    ["application/version", version],
    ["application/short_version", shortVersion],
  ].filter(([, v]) => v != null && String(v).trim() !== "");
  let out = text;
  // Bare: Godot reads a quoted "true" as text. Without it Godot tries to make the .ipa itself.
  if (projectOnly) patch.push(["application/export_project_only", true]);
  for (const [key, value] of patch) {
    const r = resolveIosPreset(out, presetName);
    if (!r.ok) throw new Error(`patchPresetText: ${r.reason}`);
    const target = r.preset.options ?? r.preset.section;
    out = setPresetKey(out, target, key, value === true ? value : String(value));
  }
  return out;
}

// ── what must have physically landed ─────────────────────────────────────────
// The generalization of the source pipeline's hardcoded framework list. Expectations are DERIVED, and
// when nothing can be derived the result says so — an assertion that covered nothing must never read
// as a pass. `plugins/<Name>=true` in the preset names an enabled iOS plugin; the matching `.gdip`
// under `<gameDir>/ios/plugins/` names the binary it ships, which is the exact thing that goes
// missing when a headless export skips the deferred wiring the editor does interactively.
export function expectedFrameworks({ options = {}, gdips = [], explicit = [] }) {
  const items = [];
  const seen = new Set();
  const add = (name, source, weak) => {
    const key = String(name).toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    items.push({ name, source, weak });
  };
  for (const n of explicit) add(n, "explicit", false);
  const byPlugin = new Map();
  for (const g of gdips) {
    const bin = /^\s*binary\s*=\s*"([^"]+)"/m.exec(g.text ?? "");
    if (bin) byPlugin.set(String(g.plugin ?? "").toLowerCase(), path.basename(bin[1]));
  }
  for (const [k, v] of Object.entries(options)) {
    const m = /^plugins\/(.+)$/.exec(k);
    if (!m || String(v) !== "true") continue;
    const declared = byPlugin.get(m[1].toLowerCase());
    if (declared) add(declared, `gdip:${m[1]}`, false);
    // No .gdip found: the plugin NAME is the only handle we have. Matching on it is a genuinely
    // weaker assertion and is labelled as one rather than presented as equivalent.
    else add(m[1], `plugin-name:${m[1]}`, true);
  }
  return items;
}

// Which expectations are absent from the exported tree. Matching is basename-insensitive and
// suffix-tolerant because Godot embeds `Foo.xcframework`, `Foo.framework` and bare `Foo` depending on
// the plugin's own packaging.
export function missingFrameworks(expected, exportedPaths) {
  const hay = exportedPaths.map((p) => String(p).replaceAll("\\", "/").toLowerCase());
  return expected.filter((e) => {
    const stem = String(e.name)
      .toLowerCase()
      .replace(/\.(xc)?framework$/, "");
    return !hay.some((p) =>
      p.split("/").some((seg) => seg.replace(/\.(xc)?framework$/, "") === stem),
    );
  });
}
