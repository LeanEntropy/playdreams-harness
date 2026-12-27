// Deeper-coverage PURE logic for the Tier-0.5 package audit (audit-package.mjs). No fs/zip/network —
// the fs+zip readers live in audit-package-io.mjs; this module only transforms already-read inputs.
// Two families:
//   1. uid:// AUTOLOAD RESOLUTION — decode Godot's `.godot/uid_cache.bin` (shipped inside the AAB) to
//      turn a `uid://…` autoload target into its `res://…` path, so it can be checked for real instead
//      of skipped. Format CONFIRMED against a real shipped AAB + Godot's resource_uid.cpp:
//        u32 count · per entry { u64 uid · u32 path_len · path_len UTF-8 bytes }  (all little-endian).
//      The `uid://…` text ↔ int64 mapping is Godot's base-34 scheme (text_to_id): char_count = 'z'-'a'
//      = 25, base = 25 + ('9'-'0') = 34; letters a-z → 0-25, digits 0-9 → +25. Verified: 490/490 cache
//      ids round-tripped and 28/28 real resource-header uids decoded to the exact cached int64.
//   2. STRUCTURE DETECTION — asset packs / dynamic-feature modules (declared-vs-present), OBB/APK
//      expansion, and R8/ProGuard/resource-shrink risk. DETECTION, not proof: a missing declared
//      asset-pack blocks; DFM/OBB/R8 emit NON-BLOCKING warnings (see buildStrippingWarnings).
// All parsing is fail-open — a fragile/unrecognized input yields "unresolved"/empty, never a false
// block (uid resolution degrades back to the pre-existing skip).

const fwd = (p) => String(p || "").replaceAll("\\", "/");

// ── packaged-item matching (PURE) ──────────────────────────────────────────────────────────────────

// A packaged entry SATISFIES a res-relative path if any candidate form of it is that entry or is a
// trailing path-segment of it (asset-root prefix tolerant).
export function entriesHaveSuffix(candidates, entries) {
  for (const c of candidates) {
    const cand = fwd(c);
    for (const e of entries) {
      const ent = fwd(e);
      if (ent === cand || ent.endsWith(`/${cand}`)) return true;
    }
  }
  return false;
}

// Candidate packaged forms of a res-relative source path (handles the export-time rewrites).
export function scriptCandidates(relPath) {
  const p = fwd(relPath);
  const c = [p];
  if (p.endsWith(".gd"))
    c.push(`${p}c`, `${p}.remap`); // .gd → .gdc (+ .gd.remap)
  else c.push(`${p}.remap`); // scenes/resources keep a .remap sidecar
  if (/\.(tscn|tres)$/.test(p)) c.push(p.replace(/\.tscn$/, ".scn"), `${p}.remap`);
  return c;
}

// ── uid:// ↔ int64 (Godot ResourceUID::text_to_id, base-34) ────────────────────────────────────────
const CHAR_COUNT = 25n;
const BASE = 34n;
export function uidTextToId(text) {
  const t = String(text || "");
  if (!t.startsWith("uid://") || t === "uid://<invalid>") return null;
  let uid = 0n;
  for (let i = 6; i < t.length; i++) {
    const c = t.charCodeAt(i);
    uid *= BASE;
    if (c >= 97 && c <= 122)
      uid += BigInt(c - 97); // a-z → 0-25
    else if (c >= 48 && c <= 57)
      uid += BigInt(c - 48) + CHAR_COUNT; // 0-9 → +25
    else return null;
  }
  return uid & 0x7fffffffffffffffn;
}

// Parse `.godot/uid_cache.bin` bytes → Map<idString, "res://…path">. Defensive: a truncated/short
// buffer returns whatever parsed cleanly so far (fail-open — a dropped entry only leaves a uid unresolved).
export function parseUidCache(buf) {
  const map = new Map();
  if (!buf || buf.length < 4) return map;
  let o = 0;
  const count = buf.readUInt32LE(o);
  o += 4;
  for (let n = 0; n < count; n++) {
    if (o + 12 > buf.length) break;
    const id = buf.readBigUInt64LE(o);
    o += 8;
    const len = buf.readUInt32LE(o);
    o += 4;
    if (len < 0 || o + len > buf.length) break;
    map.set(id.toString(), buf.toString("utf8", o, o + len));
    o += len;
  }
  return map;
}

// Resolve uid autoload targets against a parsed cache map → { resolved:[{name,uid,relPath}], unresolved }.
export function resolveUidTargets(uidTargets, uidMap) {
  const resolved = [];
  const unresolved = [];
  for (const t of uidTargets || []) {
    const id = uidTextToId(t.uid);
    if (id === null) {
      unresolved.push({ ...t, reason: `unparseable uid target ${t.uid}` });
      continue;
    }
    const p = uidMap?.get(id.toString());
    if (!p) {
      unresolved.push({ ...t, reason: `uid ${t.uid} not in uid_cache.bin` });
      continue;
    }
    const rel = p.startsWith("res://") ? p.slice(6) : p;
    resolved.push({ name: t.name, uid: t.uid, relPath: fwd(rel) });
  }
  return { resolved, unresolved };
}

// ── module / OBB / stripping detection (PURE) ──────────────────────────────────────────────────────

function classifyModule(m) {
  if (m.name === "base" || m.name === "BASE") return "base";
  if (m.hasDex) return "dynamic-feature";
  if (m.hasAssets) return "asset-pack";
  return "unknown";
}

// Group AAB entry paths into their top-level modules (base / asset packs / dynamic-feature modules).
export function detectAabModules(entries) {
  const byMod = new Map();
  for (const e of entries || []) {
    const p = fwd(e);
    const seg = p.split("/");
    if (seg.length < 2) continue;
    const m = byMod.get(seg[0]) || {
      name: seg[0],
      hasManifest: false,
      hasAssets: false,
      hasDex: false,
    };
    if (seg.includes("manifest") || p.includes("AndroidManifest")) m.hasManifest = true;
    if (seg[1] === "assets") m.hasAssets = true;
    if (seg[1] === "dex" || p.endsWith(".dex")) m.hasDex = true;
    byMod.set(seg[0], m);
  }
  return {
    present: [...byMod.keys()],
    modules: [...byMod.values()].map((m) => ({ ...m, kind: classifyModule(m) })),
  };
}

const moduleDir = (relPath) => {
  const seg = fwd(relPath).split("/");
  return seg.length >= 2 ? seg[seg.length - 2] : seg[0];
};

// Declared asset-pack / dynamic-feature modules from the gradle build files ([{relPath,text}]).
export function parseDeclaredModules(gradleFiles) {
  const out = [];
  for (const f of gradleFiles || []) {
    const t = f.text || "";
    // settings.gradle only gives the plugin its version (Godot 4.8 does). It declares no pack.
    if (/(^|[\\/])settings\.gradle(\.kts)?$/.test(f.relPath ?? "")) continue;
    if (/['"]com\.android\.asset-pack['"]/.test(t)) {
      const nm = /packName\s*=\s*"([^"]+)"/.exec(t);
      out.push({ name: nm ? nm[1] : moduleDir(f.relPath), kind: "asset-pack" });
    } else if (/['"]com\.android\.dynamic-feature['"]/.test(t)) {
      out.push({ name: moduleDir(f.relPath), kind: "dynamic-feature" });
    }
  }
  return out;
}

// A declared asset-pack absent from the AAB BLOCKS (game data unpackaged); a declared DFM absent only
// WARNS (on-demand delivery legitimately ships the module separately).
export function auditDeclaredModules(declared, presentSet) {
  const missing = [];
  const warnings = [];
  for (const d of declared || []) {
    if (presentSet.has(d.name)) continue;
    if (d.kind === "asset-pack")
      missing.push({
        type: "asset-pack",
        item: d.name,
        detail: `declared asset pack '${d.name}' not present in the AAB — game data may be unpackaged`,
      });
    else
      warnings.push({
        type: "dfm",
        item: d.name,
        detail: `declared dynamic-feature module '${d.name}' not in the base AAB (on-demand delivery may be intended; verify it uploads as a module)`,
      });
  }
  return { missing, warnings };
}

export function detectObb(exportPresetsText) {
  return { enabled: /apk_expansion\/enable\s*=\s*true/.test(String(exportPresetsText || "")) };
}

// R8/ProGuard code-shrink + resource-shrink signals from the gradle build files ([{relPath,text}]).
export function detectMinify(gradleFiles) {
  const signals = [];
  let codeMinify = false;
  let resourceShrink = false;
  for (const f of gradleFiles || []) {
    const t = f.text || "";
    if (/minifyEnabled\s+true|isMinifyEnabled\s*=?\s*true|android\.enableR8\s*=\s*true/.test(t)) {
      codeMinify = true;
      signals.push(`${f.relPath}:minifyEnabled`);
    }
    if (/proguardFiles|proguard-rules|getDefaultProguardFile/.test(t)) {
      codeMinify = true;
      signals.push(`${f.relPath}:proguard`);
    }
    if (/shrinkResources\s+true/.test(t)) {
      resourceShrink = true;
      signals.push(`${f.relPath}:shrinkResources`);
    }
    if (/android\.enableResourceOptimizations\s*=\s*true/.test(t)) {
      resourceShrink = true;
      signals.push(`${f.relPath}:enableResourceOptimizations`);
    }
  }
  return { codeMinify, resourceShrink, signals };
}

// DETECTION-ONLY risk warnings (never blocking): code/resource shrinking WITH Java-backed plugins.
export function buildStrippingWarnings(minify = {}, javaPlugins = []) {
  const w = [];
  if (!javaPlugins.length) return w;
  const names = javaPlugins.join(", ");
  const sig = (minify.signals || []).join("; ");
  if (minify.codeMinify)
    w.push({
      type: "r8-strip",
      item: "code-shrink",
      detail: `R8/ProGuard code shrinking enabled AND Java-backed plugin(s) present (${names}) — reflection/JNI-bound plugin classes can be stripped without -keep rules. DETECTION ONLY: verify each plugin ships consumer ProGuard/keep rules (${sig}).`,
    });
  if (minify.resourceShrink)
    w.push({
      type: "resource-shrink",
      item: "resource-shrink",
      detail: `Resource shrinking enabled AND Java-backed plugin(s) present (${names}) — plugin resources referenced only via reflection can be stripped. DETECTION ONLY: verify keep rules / raw-resource retention (${sig}).`,
    });
  return w;
}

// Compose the structure findings: module presence, OBB expansion, and stripping risk.
export function auditEnvironment({
  entries = [],
  declaredModules = [],
  obb,
  minify,
  javaPlugins = [],
} = {}) {
  const { present, modules } = detectAabModules(entries);
  const mod = auditDeclaredModules(declaredModules, new Set(present));
  const warnings = [...mod.warnings, ...buildStrippingWarnings(minify || {}, javaPlugins)];
  if (obb?.enabled)
    warnings.push({
      type: "obb-expansion",
      item: "apk_expansion",
      detail:
        "APK expansion (.obb) is enabled — game data ships in a sidecar .obb NOT contained in this AAB; this audit cannot verify it. Ensure the .obb is uploaded alongside the bundle.",
    });
  return { missing: mod.missing, warnings, modules };
}
