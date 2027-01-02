// Write-time lint for a Godot `export_presets.cfg`.
//
// The defect it prevents: a broad addons exclude — `exclude_filter="addons/*"`
// (or any equally broad `addons/`-covering pattern) — strips autoloaded addon
// scripts AND `.gdextension` descriptors + `.godot/extension_list.cfg` out of
// the packed PCK/AAB. On device the autoloads fail to load (`Unrecognized UID`
// / `No loader found`) and GDExtensions never register — a SILENT dead feature
// (e.g. IAP) that the editor hides because the files are still on disk. This is
// exactly one of the defects that shipped three broken Android builds.
//
// Severity: BLOCK when the offending preset is a RELEASE/AAB export (that is the
// artifact that reaches devices/stores); advisory WARN otherwise. Pure and
// FAIL-OPEN — it parses the incoming content (never touches disk) and returns
// `ok` on anything it cannot parse, so a lint never breaks a write.

export function stripQuotes(value) {
  const s = String(value).trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
  return s;
}

// ── Godot exclude_filter glob semantics (shared, so nothing re-derives them) ──
// Godot matches each filter token against the RES-RELATIVE path (`res://` stripped) with
// `String::matchn`: WHOLE-STRING, case-insensitive, `*` matching any run of characters INCLUDING `/`,
// `?` matching exactly one. The consequence that shipped a desktop level editor to players for
// several releases: the token is ANCHORED AT THE FIRST PATH SEGMENT. `tools/*` excludes a TOP-LEVEL
// `tools/`, and silently matches nothing at all when the tree actually lives at `dev/tools/` or
// `src/tools/` — while the filter string still reads as if it covers "tools".
//
// This is why the real check must read the BUILT package (audit-package.mjs's forbidden-absent half)
// rather than inspect the filter string. These helpers exist so that check can say precisely WHY a
// filter failed to cover a tree, and so the anchoring rule lives in ONE place instead of only inside
// the addons special case it was first written for.

// Strip the decorations Godot ignores, so a token is comparable to a res-relative path.
export function normalizeGlobToken(token) {
  return String(token ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^res:\/\//, "")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

// Does `pattern` match `resPath` under Godot's anchored, case-insensitive, `*`-spans-slashes rules?
export function godotGlobMatches(pattern, resPath) {
  const p = normalizeGlobToken(pattern);
  const target = normalizeGlobToken(resPath);
  if (!p) return false;
  const rx = p
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  try {
    return new RegExp(`^${rx}$`, "i").test(target);
  } catch {
    return false; // an untranslatable token matches nothing — never a false "covered"
  }
}

// The literal leading segments of a token, i.e. what it is ANCHORED to. `tools/*` → ["tools"];
// `*/tools/*` → [] (leading wildcard, so it floats and can match at any depth). A token with no
// literal anchor cannot suffer the first-segment trap; a token WITH one only ever matches a path that
// starts with it.
export function globAnchor(token) {
  const parts = normalizeGlobToken(token).split("/");
  const anchor = [];
  for (const seg of parts) {
    if (!seg || /[*?]/.test(seg)) break;
    anchor.push(seg);
  }
  return anchor;
}

// A single exclude_filter glob token that would strip the addons/ tree wholesale.
// Broad: `addons`, `addons/`, `addons/*`, `addons/**`, `addons/*.*`, `res://addons/*`,
// plus a whole-tree catch-all (`*` / `**`) that takes addons/ down with everything.
// Narrow (NOT flagged): a by-name exclude like `addons/gut` or `addons/gut/*`.
function isBroadAddons(token) {
  const t = normalizeGlobToken(token);
  if (!t) return false;
  const parts = t.split("/");
  const first = parts[0];
  // Whole-tree catch-all strips addons/ along with everything else.
  if (parts.length === 1 && /^\*{1,2}$/.test(first)) return true;
  // First segment targets the addons directory as a whole.
  if (first === "addons" || /^addons\*{1,2}$/.test(first)) {
    if (parts.length === 1) return true; // addons  addons*  addons**
    if (parts[1] === "" || parts[1].startsWith("*")) return true; // addons/  addons/*  addons/**  addons/*.*
    return false; // addons/gut  addons/gut/*  → by-name, keep
  }
  return false;
}

// Does this preset's key/value map indicate a RELEASE / store artifact?
function isReleasePreset(map) {
  for (const [key, value] of Object.entries(map)) {
    // Android AAB store format: gradle_build/export_format=1 (0 = APK). AAB is store-only.
    if (/(^|\/)export_format$/.test(key) && stripQuotes(value) === "1") return true;
  }
  // A configured release keystore/user is a store-signing signal.
  for (const key of ["keystore/release", "keystore/release_user"]) {
    if (map[key] != null && stripQuotes(map[key]) !== "") return true;
  }
  // Preset name explicitly marks it release/store/production.
  if (/\b(release|store|production|prod)\b/i.test(stripQuotes(map.name ?? ""))) return true;
  return false;
}

// Parse the .cfg text into one flat key/value map per preset index (merging the
// `[preset.N]` and `[preset.N.options]` sections — their keys never collide).
// Keys seen outside any preset section (an Edit `new_string` fragment) collect
// in `orphan`. Purely structural; unknown/garbage lines are ignored.
export function parsePresets(text) {
  const presets = new Map();
  const orphan = {};
  let bucket = orphan;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const section = line.match(/^\[preset\.(\d+)(?:\.options)?\]$/);
    if (section) {
      const index = section[1];
      if (!presets.has(index)) presets.set(index, {});
      bucket = presets.get(index);
      continue;
    }
    if (/^\[.*\]$/.test(line)) {
      bucket = orphan; // an unrelated section — stop attributing keys to a preset
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (key) bucket[key] = line.slice(eq + 1).trim();
  }
  return { presets, orphan };
}

// Split an `exclude_filter` value into its tokens (Godot splits on commas and trims).
export function splitExcludeFilter(value) {
  return stripQuotes(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// Every preset's exclude tokens, so a consumer that HAS the built package (audit-package.mjs) can ask
// whether a filter actually covers what it claims to. Pure; tolerant of anything it cannot parse.
export function parseExcludeFilters(content) {
  try {
    const { presets, orphan } = parsePresets(String(content ?? ""));
    const out = [];
    for (const [index, map] of presets) {
      if (map.exclude_filter == null) continue;
      out.push({
        preset: `preset.${index}`,
        release: isReleasePreset(map),
        patterns: splitExcludeFilter(map.exclude_filter),
      });
    }
    if (!out.length && orphan.exclude_filter != null)
      out.push({
        preset: null,
        release: false,
        patterns: splitExcludeFilter(orphan.exclude_filter),
      });
    return out;
  } catch {
    return [];
  }
}

// Evaluate one preset map. Returns a finding or null.
function evalPreset(map, label) {
  if (map.exclude_filter == null) return null;
  const excludeFilter = stripQuotes(map.exclude_filter);
  const patterns = splitExcludeFilter(map.exclude_filter).filter(isBroadAddons);
  if (patterns.length === 0) return null;
  return { preset: label, excludeFilter, patterns, release: isReleasePreset(map) };
}

/**
 * Lint the text of an `export_presets.cfg` (the content being written).
 * @param {string} content
 * @returns {{ level: "block"|"warn"|"ok", findings: Array<{preset: string|null, excludeFilter: string, patterns: string[], release: boolean}> }}
 */
export function lintExportPresets(content) {
  try {
    const text = String(content ?? "");
    if (!text.includes("exclude_filter")) return { level: "ok", findings: [] };
    const { presets, orphan } = parsePresets(text);
    const findings = [];
    for (const [index, map] of presets) {
      const finding = evalPreset(map, `preset.${index}`);
      if (finding) findings.push(finding);
    }
    // Fragment path: an Edit new_string with no `[preset.N]` header — evaluate the
    // orphan bucket. Without a preset context we cannot confirm release, so it
    // warns rather than blocks (the full-file Write path carries the section).
    if (findings.length === 0) {
      const finding = evalPreset(orphan, null);
      if (finding) findings.push(finding);
    }
    if (findings.length === 0) return { level: "ok", findings: [] };
    const level = findings.some((f) => f.release) ? "block" : "warn";
    return { level, findings };
  } catch {
    return { level: "ok", findings: [] }; // fail open — a lint must never break a write
  }
}
