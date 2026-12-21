import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT } from "./audit-package.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { evaluateReleasePolicy } from "./release-policy.mjs";
import { latestRecordFor, readRecords, releasePathFor } from "./release-verify-core.mjs";
import { recordPackageAudit } from "./release-verify-record.mjs";
import { auditUnityPackage } from "./unity-audit-package.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const AUDIT_CLI = join(HERE, "audit-package.mjs");
// The REAL ledger path. These tests assert it is not written to, so they must watch the same file
// the CLI would write — pointing them at a temp root would prove nothing about the CLI's behaviour.
const LEDGER = releasePathFor();
// Same shape release-policy.test.mjs builds locally; only the packageAudit clause is under test here.
const RELEASE_CONTRACT = {
  referenceTraceSha: "sha256:t",
  scenarioSetSha: "sha256:s",
  tolerancePolicySha: "sha256:p",
  loadBearingMapSha: "sha256:l",
  minCoverage: 0.6,
  perf: { deviceClasses: ["midrange-android-3yr"], budgetDigest: "sha256:b" },
};

import {
  auditContents,
  auditForbidden,
  auditPackage,
  deriveExpected,
  listAabEntries,
  normalizeForbiddenRoot,
  parseAutoloads,
  parseGdextensionAndroidLibs,
  resRelativeEntry,
  underRoot,
} from "./audit-package.mjs";
import {
  detectAabModules,
  detectMinify,
  parseDeclaredModules,
  parseUidCache,
  uidTextToId,
} from "./audit-package-detect.mjs";

// ── FIXTURE: a representative Godot 4.x gradle-AAB contents layout ────────────────────────────────
// Real export paths (verified against an actual AAB): scripts land as `<path>.gdc` (+ `.gd.remap`)
// under `assetPackInstallTime/assets/…`; native libs under `base/lib/<abi>/`; descriptors + the
// extension list under `assets/addons/…` and `assets/.godot/`. This layout deliberately OMITS the
// `audio_manager` autoload and the `libFoo.so` plugin lib so the audit must report both.
const ENTRIES = [
  "base/lib/arm64-v8a/libgodot_android.so",
  "base/lib/arm64-v8a/libGodotGameAnalytics.so", // GameAnalytics .so — present
  "assetPackInstallTime/assets/autoload/game_state.gdc", // game_state autoload — present
  "assetPackInstallTime/assets/autoload/game_state.gd.remap",
  "assetPackInstallTime/assets/addons/GameAnalytics/GameAnalytics.gdextension",
  "assetPackInstallTime/assets/addons/Foo/Foo.gdextension",
  "assetPackInstallTime/assets/.godot/extension_list.cfg",
  // NOTE: no autoload/audio_manager.* and no libFoo.so → both must surface as missing.
];

const PROJECT_GODOT = `[application]
config/name="Example Game"

[autoload]

GameState="*res://autoload/game_state.gd"
Audio="*res://autoload/audio_manager.gd"
UidThing="*uid://c8ubvy1abc"

[rendering]
`;

const GDEXT_ANALYTICS = `[configuration]
entry_symbol = "gameanalytics_init"
[libraries]
linux.release.x86_64 = "bin/linux/libGodotGameAnalytics.so"
android.debug.arm64 = "bin/android/libGodotGameAnalytics.so"
android.release.arm64 = "bin/android/libGodotGameAnalytics.so"
`;

const GDEXT_FOO = `[configuration]
entry_symbol = "foo_init"
[libraries]
android.release.arm64 = "bin/android/libFoo.so"
`;

const GDEXTS = [
  { relPath: "addons/GameAnalytics/GameAnalytics.gdextension", text: GDEXT_ANALYTICS },
  { relPath: "addons/Foo/Foo.gdextension", text: GDEXT_FOO },
];

// ── the core audit: missing autoload + missing .so ───────────────────────────────────────────────

test("auditPackage (injected) reports the missing autoload AND the missing plugin .so", () => {
  const res = auditPackage("x.aab", "proj", {
    entries: ENTRIES,
    projectGodotText: PROJECT_GODOT,
    gdextensions: GDEXTS,
  });
  assert.equal(res.ok, false);
  const items = res.missing.map((m) => `${m.type}:${m.item}`);
  assert.ok(
    items.includes("autoload:autoload/audio_manager.gd"),
    `expected missing autoload, got ${JSON.stringify(items)}`,
  );
  assert.ok(
    items.includes("plugin-so:libFoo.so"),
    `expected missing .so, got ${JSON.stringify(items)}`,
  );
  // Present items are NOT reported: game_state autoload, GameAnalytics .so + descriptor, ext list.
  assert.ok(!items.some((i) => i.includes("game_state")));
  assert.ok(!items.some((i) => i.includes("libGodotGameAnalytics")));
  assert.equal(res.missing.length, 2);
});

test("uid:// autoload targets are best-effort (skipped), never blocking", () => {
  const res = auditPackage("x.aab", "proj", {
    entries: ENTRIES,
    projectGodotText: PROJECT_GODOT,
    gdextensions: GDEXTS,
  });
  assert.ok(res.skipped.some((s) => s.type === "uid-autoload" && s.item === "uid://c8ubvy1abc"));
  assert.ok(!res.missing.some((m) => m.item.startsWith("uid://")));
});

test("all-present layout ⇒ ok:true, empty missing[]", () => {
  const entries = [
    ...ENTRIES,
    "assetPackInstallTime/assets/autoload/audio_manager.gdc",
    "base/lib/arm64-v8a/libFoo.so",
  ];
  const res = auditPackage("x.aab", "proj", {
    entries,
    projectGodotText: PROJECT_GODOT,
    gdextensions: GDEXTS,
  });
  assert.equal(res.ok, true, JSON.stringify(res.missing, null, 2));
  assert.deepEqual(res.missing, []);
});

test("a stripped extension_list.cfg is flagged when a .gdextension exists (D3)", () => {
  const entries = ENTRIES.filter((e) => !e.endsWith("extension_list.cfg"));
  const res = auditContents(
    deriveExpected({ projectGodotText: PROJECT_GODOT, gdextensions: GDEXTS }),
    entries,
  );
  assert.ok(res.missing.some((m) => m.type === "extension_list"));
});

test("no .gdextension in the project ⇒ extension_list is NOT required", () => {
  const res = auditContents(
    deriveExpected({ projectGodotText: PROJECT_GODOT, gdextensions: [] }),
    [],
  );
  assert.ok(!res.missing.some((m) => m.type === "extension_list"));
});

test("script presence matches via .gdc OR via the .gd.remap sidecar alone", () => {
  const proj = `[autoload]\nA="*res://autoload/only_gdc.gd"\nB="*res://autoload/only_remap.gd"\n`;
  const entries = [
    "assetPackInstallTime/assets/autoload/only_gdc.gdc",
    "assetPackInstallTime/assets/autoload/only_remap.gd.remap",
  ];
  const res = auditContents(deriveExpected({ projectGodotText: proj, gdextensions: [] }), entries);
  assert.deepEqual(res.missing, []);
});

// ── parsing helpers ───────────────────────────────────────────────────────────────────────────────

test("parseAutoloads: res:// path, *-enabled flag, and uid:// target", () => {
  const list = parseAutoloads(PROJECT_GODOT);
  const byName = Object.fromEntries(list.map((a) => [a.name, a]));
  assert.equal(byName.GameState.resPath, "autoload/game_state.gd");
  assert.equal(byName.GameState.enabled, true);
  assert.equal(byName.Audio.resPath, "autoload/audio_manager.gd");
  assert.equal(byName.UidThing.uid, "uid://c8ubvy1abc");
  assert.equal(byName.UidThing.resPath, null);
});

test("parseAutoloads: empty when there is no [autoload] section", () => {
  assert.deepEqual(parseAutoloads('[application]\nconfig/name="x"'), []);
});

test("parseGdextensionAndroidLibs: android.* library basenames only (no linux/etc)", () => {
  assert.deepEqual(parseGdextensionAndroidLibs(GDEXT_ANALYTICS), ["libGodotGameAnalytics.so"]);
  assert.deepEqual(parseGdextensionAndroidLibs(GDEXT_FOO), ["libFoo.so"]);
});

test("deriveExpected assembles scripts, descriptors, so, uids, and the ext-list requirement", () => {
  const e = deriveExpected({ projectGodotText: PROJECT_GODOT, gdextensions: GDEXTS });
  assert.deepEqual(e.scripts.map((s) => s.relPath).sort(), [
    "autoload/audio_manager.gd",
    "autoload/game_state.gd",
  ]);
  assert.deepEqual(e.pluginSo.sort(), ["libFoo.so", "libGodotGameAnalytics.so"]);
  assert.equal(e.extensionListRequired, true);
  assert.equal(e.uidTargets.length, 1);
});

// ── the offline ZIP central-directory reader ──────────────────────────────────────────────────────

// Build a minimal but VALID zip central directory + EOCD (listAabEntries reads only those, never the
// local file data), so the reader is exercised end-to-end with an injected in-memory buffer.
function makeZip(names) {
  const records = names.map((name) => {
    const nb = Buffer.from(name, "utf8");
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); // central file header signature
    h.writeUInt16LE(nb.length, 28); // file name length
    h.writeUInt16LE(0, 30); // extra length
    h.writeUInt16LE(0, 32); // comment length
    return Buffer.concat([h, nb]);
  });
  const cd = Buffer.concat(records);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(names.length, 8); // total entries (this disk)
  eocd.writeUInt16LE(names.length, 10); // total entries
  eocd.writeUInt32LE(cd.length, 12); // central directory size
  eocd.writeUInt32LE(0, 16); // central directory offset (cd starts at 0)
  return Buffer.concat([cd, eocd]);
}

test("listAabEntries reads entry names from a zip central directory (injected buffer)", () => {
  const names = [
    "base/lib/arm64-v8a/libgodot_android.so",
    "assetPackInstallTime/assets/autoload/game_state.gdc",
    "base/manifest/AndroidManifest.xml",
  ];
  const buf = makeZip(names);
  const got = listAabEntries("x.aab", { readFileFn: () => buf });
  assert.deepEqual(got, names);
});

test("listAabEntries throws (fail-closed) on a buffer with no EOCD", () => {
  assert.throws(
    () => listAabEntries("x.aab", { readFileFn: () => Buffer.from("not a zip at all") }),
    /no ZIP end-of-central-directory/,
  );
});

test("auditPackage decodes via listAabEntries when entries aren't injected", () => {
  const buf = makeZip([
    "base/lib/arm64-v8a/libGodotGameAnalytics.so",
    "assetPackInstallTime/assets/autoload/game_state.gdc",
    "assetPackInstallTime/assets/addons/GameAnalytics/GameAnalytics.gdextension",
    "assetPackInstallTime/assets/.godot/extension_list.cfg",
  ]);
  const res = auditPackage("x.aab", "proj", {
    readFileFn: () => buf,
    projectGodotText: `[autoload]\nGameState="*res://autoload/game_state.gd"\n`,
    gdextensions: [
      { relPath: "addons/GameAnalytics/GameAnalytics.gdextension", text: GDEXT_ANALYTICS },
    ],
  });
  assert.equal(res.ok, true, JSON.stringify(res.missing, null, 2));
});

// ── uid:// resolution via uid_cache.bin ────────────────────────────────────────────────────────────
// Godot's `.godot/uid_cache.bin` binary layout (CONFIRMED against example-game's shipped AAB +
// resource_uid.cpp): u32 count, then per entry { u64 uid · u32 path_len · path_len UTF-8 bytes }, all
// little-endian. Build a byte-identical fixture keyed by the real base-34 `uid://` ↔ int64 encoding.
function makeUidCache(pairs) {
  const head = Buffer.alloc(4);
  head.writeUInt32LE(pairs.length, 0);
  const parts = [head];
  for (const { uidText, resPath } of pairs) {
    const pb = Buffer.from(resPath, "utf8");
    const rec = Buffer.alloc(12);
    rec.writeBigUInt64LE(uidTextToId(uidText), 0);
    rec.writeUInt32LE(pb.length, 8);
    parts.push(rec, pb);
  }
  return Buffer.concat(parts);
}

test("parseUidCache decodes the real Godot uid_cache.bin format (captured entry)", () => {
  // Captured verbatim from example-game's shipped AAB: the first cache entry is
  //   id 0x5d6298fe28ef12f5 (= 6729109010620814069)  →  "res://default_bus_layout.tres".
  const resPath = "res://default_bus_layout.tres";
  const pb = Buffer.from(resPath, "utf8");
  const buf = Buffer.alloc(4 + 8 + 4 + pb.length);
  buf.writeUInt32LE(1, 0);
  buf.writeBigUInt64LE(0x5d6298fe28ef12f5n, 4);
  buf.writeUInt32LE(pb.length, 12);
  pb.copy(buf, 16);
  const map = parseUidCache(buf);
  assert.equal(map.get("6729109010620814069"), resPath);
  // The same id round-trips from its real uid:// text (base-34 text_to_id).
  assert.equal(uidTextToId("uid://c24vpbi8bvqgr").toString(), "6729109010620814069");
});

test("uid:// autoload is RESOLVED via uid_cache.bin and checked for real (present ⇒ pass)", () => {
  const uidText = "uid://baudiobusaaa";
  const uidCacheBuf = makeUidCache([{ uidText, resPath: "res://autoload/audio_manager.gd" }]);
  const res = auditPackage("x.aab", "proj", {
    entries: ["assetPackInstallTime/assets/autoload/audio_manager.gdc"],
    projectGodotText: `[autoload]\nAudio="*${uidText}"\n`,
    gdextensions: [],
    uidCacheBuf,
  });
  assert.equal(res.ok, true, JSON.stringify(res, null, 2));
  assert.equal(res.skipped.length, 0, "resolved uid must not stay skipped");
});

test("uid:// autoload RESOLVED but NOT packaged ⇒ a real BLOCKING miss (upgraded from a skip)", () => {
  const uidText = "uid://baudiobusaaa";
  const uidCacheBuf = makeUidCache([{ uidText, resPath: "res://autoload/audio_manager.gd" }]);
  const res = auditPackage("x.aab", "proj", {
    entries: [],
    projectGodotText: `[autoload]\nAudio="*${uidText}"\n`,
    gdextensions: [],
    uidCacheBuf,
  });
  assert.equal(res.ok, false);
  assert.equal(res.skipped.length, 0);
  const m = res.missing.find((x) => x.type === "autoload");
  assert.equal(m.item, "autoload/audio_manager.gd");
  assert.ok(m.detail.includes(uidText), `detail should name the uid: ${m?.detail}`);
});

test("uid:// unresolvable (uid absent from the cache) stays a NON-blocking skip", () => {
  const uidCacheBuf = makeUidCache([{ uidText: "uid://bsomethingels", resPath: "res://x.gd" }]);
  const res = auditPackage("x.aab", "proj", {
    entries: [],
    projectGodotText: `[autoload]\nAudio="*uid://baudiobusaaa"\n`,
    gdextensions: [],
    uidCacheBuf,
  });
  assert.ok(res.skipped.some((s) => s.type === "uid-autoload" && s.item === "uid://baudiobusaaa"));
  assert.ok(!res.missing.some((x) => String(x.item).startsWith("uid://")));
});

// ── OBB / asset-pack / dynamic-feature-module detection ──────────────────────────────────────────────

test("a declared asset-pack MISSING from the AAB is a blocking miss; a present one passes", () => {
  const gradleFiles = [
    {
      relPath: "build/assetPackInstallTime/build.gradle",
      text: `plugins { id 'com.android.asset-pack' }\nassetPack { packName = "assetPackInstallTime" }`,
    },
    {
      relPath: "build/onDemandArt/build.gradle",
      text: `plugins { id 'com.android.asset-pack' }\nassetPack { packName = "onDemandArt" }`,
    },
  ];
  // The AAB carries assetPackInstallTime + base, but NOT the declared onDemandArt pack.
  const entries = [
    "assetPackInstallTime/assets/autoload/game_state.gdc",
    "assetPackInstallTime/manifest/AndroidManifest.xml",
    "base/dex/classes.dex",
    "base/manifest/AndroidManifest.xml",
  ];
  const res = auditPackage("x.aab", "proj", {
    entries,
    projectGodotText: "",
    gdextensions: [],
    gradleFiles,
  });
  assert.equal(res.ok, false);
  assert.ok(res.missing.some((m) => m.type === "asset-pack" && m.item === "onDemandArt"));
  assert.ok(!res.missing.some((m) => m.item === "assetPackInstallTime"));
  assert.ok(res.modules.some((m) => m.name === "assetPackInstallTime" && m.kind === "asset-pack"));
  assert.ok(res.modules.some((m) => m.name === "base" && m.kind === "base"));
});

test("a declared dynamic-feature module absent from base ⇒ NON-blocking warning (on-demand ok)", () => {
  const gradleFiles = [
    {
      relPath: "build/premiumPack/build.gradle",
      text: `plugins { id 'com.android.dynamic-feature' }`,
    },
  ];
  const res = auditPackage("x.aab", "proj", {
    entries: ["base/dex/classes.dex", "base/manifest/AndroidManifest.xml"],
    projectGodotText: "",
    gdextensions: [],
    gradleFiles,
  });
  assert.equal(res.ok, true, "a DFM warning must never block");
  assert.ok(res.warnings.some((w) => w.type === "dfm" && w.item === "premiumPack"));
  assert.ok(!res.missing.some((m) => m.type === "dfm"));
});

test("apk_expansion (OBB) enabled in the export preset ⇒ non-blocking sidecar warning", () => {
  const res = auditPackage("x.aab", "proj", {
    entries: ["base/manifest/AndroidManifest.xml"],
    projectGodotText: "",
    gdextensions: [],
    exportPresetsText: `apk_expansion/enable=true\napk_expansion/SALT=""`,
  });
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.type === "obb-expansion"));
});

// ── R8 / ProGuard / resource-shrink risk (DETECTION ONLY, never blocking) ────────────────────────────

test("R8 code-shrink + Java plugin present ⇒ non-blocking r8-strip warning", () => {
  const gradleFiles = [
    {
      relPath: "build/build.gradle",
      text: `buildTypes { release { minifyEnabled true\nproguardFiles getDefaultProguardFile('proguard-android.txt') } }`,
    },
  ];
  const res = auditPackage("x.aab", "proj", {
    entries: ["base/manifest/AndroidManifest.xml"],
    projectGodotText: "",
    gdextensions: [],
    gradleFiles,
    javaPlugins: ["GodotIap", "firebase_analytics"],
  });
  assert.equal(res.ok, true, "R8 risk is a heuristic warning and must never block");
  const w = res.warnings.find((x) => x.type === "r8-strip");
  assert.ok(w, "expected an r8-strip warning");
  assert.ok(w.detail.includes("GodotIap"), "warning should name the at-risk plugins");
});

test("minify enabled but NO Java plugins ⇒ no r8 warning (heuristic is plugin-gated)", () => {
  const res = auditPackage("x.aab", "proj", {
    entries: ["base/manifest/AndroidManifest.xml"],
    projectGodotText: "",
    gdextensions: [],
    gradleFiles: [{ relPath: "build/build.gradle", text: `minifyEnabled true` }],
    javaPlugins: [],
  });
  assert.ok(!res.warnings.some((w) => w.type === "r8-strip"));
});

test("resource shrinking + Java plugin ⇒ non-blocking resource-shrink warning", () => {
  const res = auditPackage("x.aab", "proj", {
    entries: [],
    projectGodotText: "",
    gdextensions: [],
    gradleFiles: [
      { relPath: "build/gradle.properties", text: `android.enableResourceOptimizations=true` },
    ],
    javaPlugins: ["GodotIap"],
  });
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.type === "resource-shrink"));
});

// ── pure detection helpers ───────────────────────────────────────────────────────────────────────────

test("uidTextToId: base-34 decode + rejects non-uid / bad chars", () => {
  assert.equal(uidTextToId("uid://c24vpbi8bvqgr").toString(), "6729109010620814069");
  assert.equal(uidTextToId("res://x.gd"), null);
  assert.equal(uidTextToId("uid://<invalid>"), null);
  assert.equal(uidTextToId("uid://has_underscore"), null);
});

test("detectMinify: code-shrink vs resource-shrink signals", () => {
  const code = detectMinify([{ relPath: "b.gradle", text: "minifyEnabled true" }]);
  assert.equal(code.codeMinify, true);
  assert.equal(code.resourceShrink, false);
  const rs = detectMinify([
    { relPath: "gradle.properties", text: "android.enableResourceOptimizations=true" },
  ]);
  assert.equal(rs.resourceShrink, true);
  assert.equal(rs.codeMinify, false);
  assert.deepEqual(detectMinify([{ relPath: "x", text: "nothing here" }]), {
    codeMinify: false,
    resourceShrink: false,
    signals: [],
  });
});

test("parseDeclaredModules + detectAabModules classify packs vs features", () => {
  const declared = parseDeclaredModules([
    {
      relPath: "build/pack1/build.gradle",
      text: `id 'com.android.asset-pack'\npackName = "pack1"`,
    },
    { relPath: "build/feat/build.gradle", text: `id 'com.android.dynamic-feature'` },
  ]);
  assert.deepEqual(declared, [
    { name: "pack1", kind: "asset-pack" },
    { name: "feat", kind: "dynamic-feature" },
  ]);
  const { modules } = detectAabModules([
    "base/dex/classes.dex",
    "pack1/assets/x.gdc",
    "feat/dex/classes.dex",
  ]);
  const kind = Object.fromEntries(modules.map((m) => [m.name, m.kind]));
  assert.equal(kind.base, "base");
  assert.equal(kind.pack1, "asset-pack");
  assert.equal(kind.feat, "dynamic-feature");
});

// ── the FORBIDDEN-ABSENT half (I092/I093) ────────────────────────────────────
// The required-present half above cannot see a dev-only tree that SHIPPED. Verifying that by reading
// the exclude_filter string is worthless — a pattern-only check passed on a tree actively shipping a
// desktop level editor to players — so this half reads the built artifact's entries, exactly as the
// required-present half does.

// The same layout as ENTRIES, plus a level editor and a capture harness that must never ship.
const ENTRIES_WITH_EDITOR = [
  ...ENTRIES,
  "assetPackInstallTime/assets/dev/tools/level_editor.gdc",
  "assetPackInstallTime/assets/dev/tools/level_editor.gd.remap",
  "assetPackInstallTime/assets/dev/capture/harness.gdc",
];

test("auditForbidden: a declared root that IS packaged is reported with real samples", () => {
  const res = auditForbidden(["dev"], ENTRIES_WITH_EDITOR);
  assert.equal(res.ok, false);
  assert.equal(res.forbidden.length, 1);
  assert.equal(res.forbidden[0].item, "dev");
  assert.equal(res.forbidden[0].count, 3);
  assert.ok(res.forbidden[0].samples.includes("dev/tools/level_editor.gdc"));
});

test("auditForbidden: a declared root that is genuinely absent passes", () => {
  const res = auditForbidden(["dev", "tools"], ENTRIES);
  assert.equal(res.ok, true);
  assert.deepEqual(res.forbidden, []);
  assert.equal(res.checked, 2, "both declared roots were actually checked");
});

test("auditForbidden diagnoses the ANCHORING trap when an exclude token misses the packaged tree", () => {
  // `tools/*` reads as if it covers the editor; Godot anchors it at the first segment, so it matches
  // nothing at `dev/tools/`. Saying WHY is the difference between a mystery and a fix.
  const res = auditForbidden(["dev"], ENTRIES_WITH_EDITOR, { excludePatterns: ["tools/*"] });
  assert.equal(res.ok, false);
  assert.match(res.forbidden[0].detail, /anchors at the FIRST path segment/);
  assert.match(res.forbidden[0].detail, /tools\/\*/);
});

test("auditForbidden says so plainly when NO exclude token even aims at the leaked root", () => {
  const res = auditForbidden(["dev"], ENTRIES_WITH_EDITOR, { excludePatterns: ["addons/gut/*"] });
  assert.match(res.forbidden[0].detail, /no exclude_filter token matches it/);
});

test("normalizeForbiddenRoot accepts a res:// path, a trailing slash, or a trailing glob alike", () => {
  for (const decl of ["dev", "dev/", "dev/*", "dev/**", "res://dev", "./dev/"])
    assert.equal(normalizeForbiddenRoot(decl), "dev", `"${decl}"`);
  assert.equal(normalizeForbiddenRoot(""), null);
});

test("underRoot is directory-boundary aware — `tools` never matches `toolsmith/`", () => {
  assert.equal(underRoot("tools/x.gd", "tools"), true);
  assert.equal(underRoot("tools", "tools"), true);
  assert.equal(underRoot("toolsmith/x.gd", "tools"), false);
  assert.equal(underRoot("Dev/Tools/x.gd", "dev"), true, "case-insensitive");
});

test("resRelativeEntry strips the pack/asset root, and returns null for non-game entries", () => {
  assert.equal(resRelativeEntry("assetPackInstallTime/assets/dev/tools/x.gdc"), "dev/tools/x.gdc");
  assert.equal(resRelativeEntry("base/assets/scenes/main.scn"), "scenes/main.scn");
  assert.equal(resRelativeEntry("base/lib/arm64-v8a/libgodot_android.so"), null);
  assert.equal(resRelativeEntry("BundleConfig.pb"), null);
});

test("auditPackage BLOCKS on a forbidden root, and the item lands in `missing` for every consumer", () => {
  // Downstream (export-release-gates, the ledger) only ever reads `missing`; a violation that blocks
  // while printing nothing is a silent block.
  const res = auditPackage("x.aab", "proj", {
    entries: ENTRIES_WITH_EDITOR,
    projectGodotText: PROJECT_GODOT,
    gdextensions: GDEXTS,
    forbiddenRoots: ["dev"],
    exportPresetsText: 'exclude_filter="tools/*"',
  });
  assert.equal(res.ok, false);
  const items = res.missing.map((m) => `${m.type}:${m.item}`);
  assert.ok(items.includes("forbidden:dev"), JSON.stringify(items));
  assert.equal(res.forbidden.length, 1, "also exposed as its own typed view");
});

test("auditPackage stays PASS on an otherwise-clean package with a declared, absent forbidden root", () => {
  const res = auditPackage("x.aab", "proj", {
    entries: [
      "assetPackInstallTime/assets/autoload/game_state.gdc",
      "assetPackInstallTime/assets/autoload/audio_manager.gdc",
      "base/lib/arm64-v8a/libFoo.so",
      "base/lib/arm64-v8a/libGodotGameAnalytics.so",
      "assetPackInstallTime/assets/addons/GameAnalytics/GameAnalytics.gdextension",
      "assetPackInstallTime/assets/addons/Foo/Foo.gdextension",
      "assetPackInstallTime/assets/.godot/extension_list.cfg",
    ],
    projectGodotText: PROJECT_GODOT,
    gdextensions: GDEXTS,
    forbiddenRoots: ["dev", "tools"],
  });
  assert.equal(res.ok, true, JSON.stringify(res.missing));
  assert.deepEqual(res.forbiddenRoots, ["dev", "tools"]);
});

test("an UNDECLARED dev-looking root warns but never blocks", () => {
  // A project that has not declared its dev boundary is told what looks dev-only; it is not
  // retroactively blocked on a guess.
  const res = auditForbidden([], ENTRIES_WITH_EDITOR);
  assert.equal(res.ok, true);
  assert.deepEqual(res.forbidden, []);
  assert.ok(res.warnings.some((w) => w.type === "suspect-root" && w.item === "dev"));
  assert.match(res.warnings[0].detail, /release\.forbiddenPackagePaths/);
});

test("a root that IS declared does not also warn as a suspect", () => {
  const res = auditForbidden(["dev"], ENTRIES_WITH_EDITOR);
  assert.ok(!res.warnings.some((w) => w.item === "dev"));
});

// ── THE UNVERIFIABLE RUN (the store-upload laundering path) ──────────────────────────────────────
// THE DEFECT, in the order it fired. `main()` did `const proj = project || REPO_ROOT`, so a hand-run
// with no `--project` derived the required set from a tree with no `project.godot`. The expected set
// came out empty, `ok: missing.length === 0` was trivially true, and the run then RECORDED that pass
// bound to the real artifact's sha256. Because the ledger appends and `latestRecordFor` walks
// backwards taking the newest match, the vacuous PASS superseded an earlier genuine FAIL, and
// release-policy — which tested only `packageAudit.ok === true` — let the upload proceed.
//
// `0 of 0` cannot fail, so it must not be allowed to be a verdict at all.
test("CLI: no --project is UNVERIFIABLE, exits 2, and RECORDS NOTHING", () => {
  const dir = makeTempDir("auditpkg-");
  const aab = join(dir, "app.aab");
  writeFileSync(aab, "not-a-real-aab-and-it-never-gets-decoded");
  const before = existsSync(LEDGER);

  const r = spawnSync(process.execPath, [AUDIT_CLI, aab], { windowsHide: true, encoding: "utf8" });

  assert.equal(
    r.status,
    EXIT.unverifiable,
    `expected unverifiable(2), got ${r.status}: ${r.stderr}`,
  );
  assert.notEqual(r.status, EXIT.pass, "a run that derived nothing must never exit 0");
  assert.match(r.stderr, /UNVERIFIABLE/);
  assert.match(r.stderr, /checked 0 project-derived item\(s\)/);
  assert.match(r.stderr, /NOT a pass and NOT a failure/);
  assert.match(r.stderr, /nothing recorded/);
  // The proof that matters: recording is what let a weak verdict displace a strong one.
  assert.equal(
    existsSync(LEDGER),
    before,
    "an unverifiable run must not write to the release ledger",
  );
});

test("CLI: a --project with no project.godot is UNVERIFIABLE too — the flag can be passed and still be wrong", () => {
  const dir = makeTempDir("auditpkg-");
  const aab = join(dir, "app.aab");
  writeFileSync(aab, "not-a-real-aab");
  const empty = join(dir, "not-the-game");
  mkdirSync(empty, { recursive: true });
  const before = existsSync(LEDGER);

  const r = spawnSync(process.execPath, [AUDIT_CLI, aab, "--project", empty], {
    windowsHide: true,
    encoding: "utf8",
  });

  assert.equal(r.status, EXIT.unverifiable, r.stderr);
  assert.match(r.stderr, /has no project\.godot/);
  assert.equal(
    existsSync(LEDGER),
    before,
    "an unverifiable run must not write to the release ledger",
  );
});

test("a vacuous PASS can no longer supersede a genuine FAIL in the merged chain", () => {
  // The defect lived in the LEDGER's merge semantics, so this asserts it there, on a temp root.
  const root = makeTempDir("ledger-");
  const artifactHash = "sha256:deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";

  // 1. A genuine, project-derived FAIL — the verdict that must survive.
  recordPackageAudit(
    {
      artifactHash,
      ok: false,
      missing: ["autoload:audio_manager"],
      checked: 12,
      projectChecked: 9,
    },
    { root },
  );
  assert.equal(latestRecordFor(readRecords(root), artifactHash).packageAudit.ok, false);

  // 2. THE DEFECT, demonstrated rather than described: if a vacuous run DOES record, it wins.
  //    This is what `project || REPO_ROOT` produced on every hand-run without the flag.
  recordPackageAudit(
    { artifactHash, ok: true, missing: [], checked: 2, projectChecked: 0 },
    { root },
  );
  const laundered = latestRecordFor(readRecords(root), artifactHash);
  assert.equal(
    laundered.packageAudit.ok,
    true,
    "newest-match-wins is why recording nothing is the fix",
  );

  // 3. THE FIX, both halves. The CLI no longer reaches the recorder at all on an unverifiable run
  //    (proved by the two tests above), so the genuine FAIL is never displaced in the first place —
  //    and release-policy independently refuses a PASS that checked nothing project-derived.
  const v = evaluateReleasePolicy({
    record: {
      ...laundered,
      placeholderGate: { ok: true, binding: "artifact", evaluatedTrack: "production" },
    },
    track: "production",
    stage: "export",
    contract: RELEASE_CONTRACT,
  });
  assert.equal(v.ok, false, "a PASS with projectChecked:0 must not satisfy the store boundary");
  // The refusal NAMES the vacuous case rather than printing the same "not satisfied (items:
  // unrecorded)" an audit that found nothing wrong prints.
  assert.match(v.reason, /Tier 0\.5 package audit derived NOTHING from the project/);
});

// ── UNITY BRANCH (B17) — the Unity AAB is audited by dex + lib presence, without project.godot ─────

// Minimal STORED-only ZIP writer with real local headers, so readAabEntriesBytes can extract bytes.
function storedZip(entries) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [n, data] of Object.entries(entries)) {
    const name = Buffer.from(n);
    const bytes = Buffer.from(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt32LE(bytes.length, 18);
    lh.writeUInt32LE(bytes.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt32LE(bytes.length, 20);
    ch.writeUInt32LE(bytes.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(Buffer.concat([lh, name, bytes]));
    off += locals.at(-1).length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const UNITY_ENTRIES = {
  "base/manifest/AndroidManifest.xml": "\u0008proto com.android.vending.BILLING",
  "base/dex/classes.dex": "dex\n035 Lcom/android/billingclient/api/BillingClient;",
  "base/lib/arm64-v8a/libunity.so": "so",
  "base/lib/arm64-v8a/libmain.so": "so",
  "base/lib/arm64-v8a/libil2cpp.so": "so",
  "base/lib/armeabi-v7a/libunity.so": "so",
  "base/lib/armeabi-v7a/libmain.so": "so",
  "base/lib/armeabi-v7a/libil2cpp.so": "so",
  "UnityDataAssetPack/assets/bin/Data/data.unity3d": "data",
};
const unityAudit = (entries) => {
  const buf = storedZip(entries);
  return auditUnityPackage("revive.aab", { readFileFn: () => buf });
};
const without = (k) => Object.fromEntries(Object.entries(UNITY_ENTRIES).filter(([n]) => n !== k));

test("UNITY: a Unity AAB is GRADED by dex + lib presence — complete bundle passes", () => {
  const res = unityAudit(UNITY_ENTRIES);
  assert.equal(res.status, "pass", JSON.stringify(res.missing, null, 2));
  assert.equal(res.ok, true);
  assert.equal(res.requireBilling, true);
  assert.ok(res.projectChecked > 0, "the required set came from the bundle layout — never empty");
});

test("UNITY: a stripped native lib / IL2CPP runtime / player data / dex each FAILS", () => {
  const cases = [
    ["base/lib/arm64-v8a/libunity.so", /unity-lib:arm64-v8a\/libunity\.so/],
    ["base/lib/arm64-v8a/libil2cpp.so", /unity-runtime:arm64-v8a/],
    ["UnityDataAssetPack/assets/bin/Data/data.unity3d", /unity-data/],
  ];
  for (const [drop, want] of cases) {
    const res = unityAudit(without(drop));
    assert.equal(res.status, "fail", drop);
    assert.match(res.missing.map((m) => `${m.type}:${m.item}`).join(" "), want);
  }
  const noDex = unityAudit(without("base/dex/classes.dex"));
  assert.equal(noDex.ok, false);
  assert.ok(noDex.missing.some((m) => m.type === "dex"));
});

test("UNITY: BILLING declared but the billing client stripped from the dex FAILS", () => {
  const res = unityAudit({ ...UNITY_ENTRIES, "base/dex/classes.dex": "dex\n035 Lcom/unity3d/x;" });
  assert.equal(res.status, "fail");
  assert.ok(res.missing.some((m) => m.type === "billing-dex"));
});

test("UNITY: a LISTED but unreadable base dex blocks even with no BILLING declared", () => {
  const entries = { ...UNITY_ENTRIES, "base/manifest/AndroidManifest.xml": "\u0008proto none" };
  const buf = storedZip(entries);
  // Mark the dex DEFLATED in its central record: its stored bytes are now an undecodable stream.
  const name = Buffer.from("base/dex/classes.dex");
  const central = buf.indexOf(name, buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])));
  buf.writeUInt16LE(8, central - 46 + 10);
  const res = auditUnityPackage("revive.aab", { readFileFn: () => buf });
  assert.equal(res.requireBilling, false);
  assert.notEqual(res.status, "pass", JSON.stringify(res, null, 2));
  assert.ok(res.missing.some((m) => m.type === "unverifiable" && m.item === "base/dex"));
});

test("UNITY: an unreadable bundle is UNVERIFIABLE, never a pass", () => {
  const res = auditUnityPackage("x.aab", { readFileFn: () => Buffer.from("not a zip") });
  assert.equal(res.status, "unverifiable");
  assert.equal(res.ok, false);
});

test("CLI: a Unity --project is GRADED, not refused (pass → 0, broken bundle → 1)", () => {
  const dir = makeTempDir("auditpkg-unity-");
  const proj = join(dir, "UnityGame");
  mkdirSync(join(proj, "ProjectSettings"), { recursive: true });
  writeFileSync(
    join(proj, "ProjectSettings", "ProjectVersion.txt"),
    "m_EditorVersion: 6000.0.30f1\n",
  );
  const good = join(dir, "good.aab");
  writeFileSync(good, storedZip(UNITY_ENTRIES));
  const bad = join(dir, "bad.aab");
  writeFileSync(bad, storedZip(without("base/lib/arm64-v8a/libil2cpp.so")));

  const run = (aab) =>
    spawnSync(process.execPath, [AUDIT_CLI, aab, "--project", proj, "--json", "--no-record"], {
      windowsHide: true,
      encoding: "utf8",
    });
  const ok = run(good);
  assert.equal(ok.status, EXIT.pass, ok.stderr + ok.stdout);
  assert.equal(JSON.parse(ok.stdout).engine, "unity");
  const fail = run(bad);
  assert.equal(fail.status, EXIT.fail, fail.stderr + fail.stdout);
  assert.doesNotMatch(fail.stderr, /has no project\.godot/);
});
