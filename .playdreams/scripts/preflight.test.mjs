import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadEnvLocalWins } from "./jen-config.mjs";
import { installedAdapters } from "./lib/editor-bridge.mjs";
import { writeNpmShim } from "./lib/npm-fixtures.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { pdGdkProbeLines, writeMigrations } from "./migrations/pd-gdk.mjs";
import {
  androidReleaseBlockers,
  androidSigningBlockers,
  bridgePreflight,
  buildableTargets,
  classifyBridgePort,
  classifyGpu,
  detectCapabilities,
  detectLaunchSmoke,
  exportTemplatesDir,
  godotVersionFromBin,
  hasWebTemplate,
  javaRunnable,
  launchSmokeReadiness,
  MCP_LOCAL_DEPS,
  mcpExternalDeps,
  mcpLocalDeps,
  readyDeviceSerials,
  resolveAdb,
  resolveBridgePort,
  selfContainedTemplatesDir,
} from "./preflight.mjs";

// The Godot project indexer loads web-tree-sitter from the harness-owned .playdreams/mcp-servers/;
// the third-party servers live in the PROJECT-OWNED .playdreams/mcp-external/ (see mcpExternalDeps
// below). A missing `npm install` in either tree must surface as a preflight line.
const MCP_WTS = "node_modules/web-tree-sitter/package.json";
const ALL_MCP_DEPS = [MCP_WTS];
const mcpExists = (present) => (p) => {
  const n = String(p).replaceAll("\\", "/");
  return present.some((rel) => n.endsWith(`.playdreams/mcp-servers/${rel}`));
};

test("MCP_LOCAL_DEPS covers the harness-owned tree the bundled Godot tools load from", () => {
  assert.deepEqual(MCP_LOCAL_DEPS, ALL_MCP_DEPS);
});

test("mcpLocalDeps: ok when every vendored dep is installed", () => {
  const out = mcpLocalDeps("/root", mcpExists(ALL_MCP_DEPS));
  assert.deepEqual(out, { ok: true, missing: [] });
});

test("mcpLocalDeps: reports each missing vendored dep (no npm install ⇒ no project indexer)", () => {
  assert.deepEqual(mcpLocalDeps("/root", mcpExists([])), { ok: false, missing: ALL_MCP_DEPS });
});

// The project-owned external tree: every package its package.json declares must resolve in the
// active tree; one only in the old mcp-servers copy is named as a labelled fallback, not hidden.
function extPkg(root, tree, pkg, bin, version = "1.0.0") {
  const dir = join(root, tree, "node_modules", ...pkg.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cli.js"), "");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: pkg, version, bin: { [bin]: "cli.js" } }),
  );
}
test("mcpExternalDeps: the NEEDED tools only — missing, legacy-only, or satisfied (local or global)", () => {
  const root = makeTempDir("preflight-ext-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ engine: "godot" }));
  const env = { PATH: "" };
  assert.deepEqual(mcpExternalDeps(root, { env }).missing.sort(), [
    "@upstash/context7-mcp",
    "figma-developer-mcp",
    "gopeak",
  ]);
  // At the security floor with its extraDeps (ws): healthy (lib/tool-health.mjs).
  extPkg(root, ".playdreams/mcp-external", "gopeak", "gopeak", "2.4.1");
  extPkg(root, ".playdreams/mcp-external", "ws", "ws");
  extPkg(root, ".playdreams/mcp-servers", "@upstash/context7-mcp", "context7-mcp");
  const r = mcpExternalDeps(root, { env });
  assert.deepEqual(
    [r.ok, r.missing, r.legacyOnly],
    [false, ["figma-developer-mcp"], ["@upstash/context7-mcp"]],
  );
  extPkg(root, ".playdreams/mcp-external", "@upstash/context7-mcp", "context7-mcp");
  // figma-developer-mcp installed globally (sibling layout): satisfied, nothing local needed.
  const bin = makeTempDir("preflight-glob-");
  extPkg(bin, ".", "figma-developer-mcp", "figma-developer-mcp");
  writeNpmShim(bin, "figma-developer-mcp", "node_modules/figma-developer-mcp/cli.js");
  const genv = process.platform === "win32" ? { PATH: bin, PATHEXT: ".CMD" } : { PATH: bin };
  assert.equal(mcpExternalDeps(root, { env: genv }).ok, true);
  assert.ok(
    !mcpExternalDeps(root, { env: genv }).missing.includes("unity-mcp-cli"),
    "a Godot project never needs unity-mcp-cli",
  );
});

test("detectCapabilities surfaces mcpLocalServers from the harness root, not the game dir", () => {
  const caps = detectCapabilities({
    env: {},
    existsFn: mcpExists(ALL_MCP_DEPS),
    platform: "win32",
    projectDir: "/proj/Game",
    harnessRoot: "/proj",
  });
  assert.equal(caps.mcpLocalServers, true);
  assert.equal(
    detectCapabilities({
      env: {},
      existsFn: mcpExists([]),
      platform: "win32",
      projectDir: "/proj/Game",
      harnessRoot: "/proj",
    }).mcpLocalServers,
    false,
  );
});

test("detectCapabilities reads booleans from injected env/existsFn/platform", () => {
  const caps = detectCapabilities({
    env: {
      GODOT_BIN: "C:/g/godot.exe",
      GODOT_EXPORT_TEMPLATES: "C:/tmpl",
      ANDROID_SDK_ROOT: "C:/sdk",
    },
    // androidSdk is now disk-aware: the SDK root must actually exist (resolveSdk).
    existsFn: (p) =>
      p === "C:/tmpl" || p === "C:/sdk" || /addons[\\/]gut[\\/]gut_cmdln\.gd$/.test(p),
    platform: "win32",
    projectDir: "/proj",
  });
  assert.equal(caps.godot, true);
  assert.equal(caps.exportTemplates, true);
  assert.equal(caps.gutAddon, true);
  assert.equal(caps.androidSdk, true);
  // No JDK / build-tools / keystore on the injected disk → signing pieces report false.
  assert.equal(caps.androidJdk, false);
  assert.equal(caps.androidApksigner, false, "no build-tools under C:/sdk");
  assert.equal(caps.androidKeystore, false);
  assert.equal(caps.iosToolchain, false, "iOS toolchain false on win32");
  assert.equal(caps.web, true);
});

test("androidSigningBlockers lists exactly the missing signing pieces", () => {
  assert.deepEqual(
    androidSigningBlockers({
      androidSdk: true,
      androidApksigner: true,
      androidJdk: true,
      androidKeystore: true,
    }),
    [],
    "all present → ready",
  );
  const blockers = androidSigningBlockers({
    androidSdk: true,
    androidApksigner: true,
    androidJdk: false,
    androidKeystore: false,
  });
  assert.equal(blockers.length, 2);
  assert.match(blockers.join("|"), /JDK/);
  assert.match(blockers.join("|"), /keystore/);
});

test("detectCapabilities reports Play-release caps from the env (opt-in, disk-checked)", () => {
  const caps = detectCapabilities({
    env: {
      GODOT_BIN: "C:/g/godot.exe",
      GODOT_ANDROID_KEYSTORE_RELEASE_PATH: "C:/ks/upload.jks",
      GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "C:/secure/sa.json",
      GOOGLE_PLAY_PACKAGE_NAME: "dev.x",
    },
    // jarsigner lives in the JDK bin; provide a JDK + the release keystore + the SA file on the disk.
    existsFn: (p) =>
      /jbr[\\/]bin$/.test(p) ||
      /jbr[\\/]bin[\\/]jarsigner/.test(p) ||
      p === "C:/ks/upload.jks" ||
      p === "C:/secure/sa.json",
    platform: "win32",
    projectDir: "/proj",
  });
  assert.equal(caps.androidReleaseKeystore, true);
  assert.equal(caps.androidJarsigner, true);
  assert.equal(caps.playServiceAccount, true);
  assert.equal(caps.playPackageName, true);
});

test("androidReleaseBlockers lists exactly the missing Play-upload pieces", () => {
  assert.deepEqual(
    androidReleaseBlockers({
      androidJdk: true,
      androidReleaseKeystore: true,
      playServiceAccount: true,
      playPackageName: true,
    }),
    [],
    "all present → ready",
  );
  const blockers = androidReleaseBlockers({
    androidJdk: true,
    androidReleaseKeystore: false,
    playServiceAccount: false,
    playPackageName: true,
  });
  assert.equal(blockers.length, 2);
  assert.match(blockers.join("|"), /upload keystore/);
  assert.match(blockers.join("|"), /service-account/);
});

test("export templates path: explicit env wins; else OS default", () => {
  assert.equal(exportTemplatesDir({ GODOT_EXPORT_TEMPLATES: "C:/custom" }, "win32"), "C:/custom");
  assert.match(
    exportTemplatesDir({ APPDATA: "C:/Users/u/AppData/Roaming" }, "win32").replaceAll("\\", "/"),
    /Godot\/export_templates$/,
  );
  assert.match(
    exportTemplatesDir({ HOME: "/home/u" }, "linux").replaceAll("\\", "/"),
    /godot\/export_templates$/,
  );
});

test("godotVersionFromBin parses the version label from a binary name", () => {
  assert.equal(godotVersionFromBin("C:/Dev/Godot/Godot_v4.6.2-stable_win64.exe"), "4.6.2.stable");
  assert.equal(godotVersionFromBin("Godot_v4.6-stable_win64.exe"), "4.6.stable");
  assert.equal(godotVersionFromBin("godot.4.3.beta2.exe"), "4.3.beta2");
  assert.equal(godotVersionFromBin("godot"), null, "no version → null");
  assert.equal(godotVersionFromBin(undefined), null);
});

test("selfContainedTemplatesDir resolves editor_data only when a _sc_ marker sits beside the binary", () => {
  const bin = "C:/Dev/Godot/godot.exe";
  // marker present → templates live beside the binary, under editor_data
  const markerPresent = (p) => p.replaceAll("\\", "/") === "C:/Dev/Godot/_sc_";
  assert.match(
    selfContainedTemplatesDir(bin, markerPresent).replaceAll("\\", "/"),
    /Dev\/Godot\/editor_data\/export_templates$/,
  );
  // no marker → null (use the per-OS default instead)
  assert.equal(
    selfContainedTemplatesDir(bin, () => false),
    null,
  );
  assert.equal(
    selfContainedTemplatesDir(undefined, () => true),
    null,
  );
});

test("exportTemplatesDir prefers the self-contained location over the OS default", () => {
  const env = { GODOT_BIN: "C:/Dev/Godot/godot.exe", APPDATA: "C:/Users/u/AppData/Roaming" };
  const dir = exportTemplatesDir(
    env,
    "win32",
    (p) => p.replaceAll("\\", "/") === "C:/Dev/Godot/_sc_",
  );
  assert.match(dir.replaceAll("\\", "/"), /Dev\/Godot\/editor_data\/export_templates$/);
  // explicit override still wins over everything
  assert.equal(
    exportTemplatesDir({ ...env, GODOT_EXPORT_TEMPLATES: "C:/x" }, "win32", () => true),
    "C:/x",
  );
});

test("hasWebTemplate is version-specific when the version is known", () => {
  // self-contained box: binary is 4.6.2 but only 4.6 templates are installed → NOT buildable
  const existsFn = (p) => p.replaceAll("\\", "/").includes("/4.6.stable/web_nothreads_debug.zip");
  assert.equal(
    hasWebTemplate("C:/t", "4.6.2.stable", existsFn),
    false,
    "wrong version dir → false",
  );
  assert.equal(hasWebTemplate("C:/t", "4.6.stable", existsFn), true, "matching version dir → true");
  // version unknown → coarse dir-exists fallback
  assert.equal(
    hasWebTemplate("C:/t", null, (p) => p === "C:/t"),
    true,
  );
  assert.equal(
    hasWebTemplate(null, "4.6.2.stable", () => true),
    false,
  );
});

test("detectCapabilities is self-contained + version aware (the 4.6.2-binary vs 4.6-templates trap)", () => {
  const env = { GODOT_BIN: "C:/Dev/Godot/Godot_v4.6.2-stable_win64.exe" };
  // box has a _sc_ marker and only the OLD 4.6 templates beside the binary
  const onlyOldTemplates = (p) => {
    const s = p.replaceAll("\\", "/");
    return (
      s === "C:/Dev/Godot/_sc_" ||
      s.includes("/editor_data/export_templates/4.6.stable/web_nothreads_debug.zip")
    );
  };
  const caps = detectCapabilities({
    env,
    existsFn: onlyOldTemplates,
    platform: "win32",
    projectDir: "/proj",
  });
  assert.equal(caps.godot, true);
  assert.equal(caps.godotVersion, "4.6.2.stable");
  assert.equal(caps.selfContained, true);
  assert.equal(caps.exportTemplates, false, "4.6 templates can't satisfy a 4.6.2 binary");
  // once the matching 4.6.2 templates are present, it flips to buildable
  const withMatching = (p) =>
    onlyOldTemplates(p) ||
    p
      .replaceAll("\\", "/")
      .includes("/editor_data/export_templates/4.6.2.stable/web_nothreads_debug.zip");
  const caps2 = detectCapabilities({
    env,
    existsFn: withMatching,
    platform: "win32",
    projectDir: "/proj",
  });
  assert.equal(caps2.exportTemplates, true);
});

// The shipped config has no bridge, so these pass the Godot adapter's port data explicitly.
const GODOT_BRIDGE = installedAdapters().find((a) => a.engine === "godot" && a.default);
const SPEC = { id: GODOT_BRIDGE.id, label: GODOT_BRIDGE.label, ...GODOT_BRIDGE.port };

test("resolveBridgePort mirrors gopeak's key order; validates 1..65535; else 6505", () => {
  assert.equal(resolveBridgePort({}, SPEC), 6505, "unset → default 6505");
  assert.equal(resolveBridgePort({ GODOT_BRIDGE_PORT: "6510" }, SPEC), 6510);
  // primary key wins over the aliases
  assert.equal(
    resolveBridgePort({ GODOT_BRIDGE_PORT: "6510", MCP_BRIDGE_PORT: "7000" }, SPEC),
    6510,
  );
  // first VALID key wins: blank/invalid primary falls through to the alias
  assert.equal(
    resolveBridgePort({ GODOT_BRIDGE_PORT: "   ", MCP_BRIDGE_PORT: "7000" }, SPEC),
    7000,
  );
  assert.equal(
    resolveBridgePort({ GODOT_BRIDGE_PORT: "nope", GOPEAK_BRIDGE_PORT: "6520" }, SPEC),
    6520,
  );
  // out-of-range → ignored → default
  assert.equal(resolveBridgePort({ GODOT_BRIDGE_PORT: "0" }, SPEC), 6505);
  assert.equal(resolveBridgePort({ GODOT_BRIDGE_PORT: "70000" }, SPEC), 6505);
});

test("classifyBridgePort distinguishes free / reuse / stale / foreign / unknown", () => {
  assert.equal(classifyBridgePort({ listening: false }, SPEC).verdict, "free");
  assert.equal(classifyBridgePort({ unknown: true }, SPEC).verdict, "unknown");
  // a live gopeak owner → reuse, never kill
  const reuse = classifyBridgePort(
    {
      listening: true,
      ownerAlive: true,
      ownerIsBridge: true,
      owningPid: 1234,
    },
    SPEC,
  );
  assert.equal(reuse.verdict, "reuse");
  assert.equal(reuse.action, "none");
  // listener but the owning process is gone → stale, safe to clean
  const stale = classifyBridgePort({ listening: true, ownerAlive: false, owningPid: 999 }, SPEC);
  assert.equal(stale.verdict, "stale");
  assert.equal(stale.action, "clean");
  // a live NON-gopeak owner → foreign, reassign the port (don't touch it)
  const foreign = classifyBridgePort(
    {
      listening: true,
      ownerAlive: true,
      ownerIsBridge: false,
      owningPid: 42,
    },
    SPEC,
  );
  assert.equal(foreign.verdict, "foreign");
  assert.equal(foreign.action, "reassign");
});

test("probeBridgePort degrades to unknown off win32; bridgePreflight composes resolve+probe+classify", () => {
  // non-win32 → no probe tooling assumed → unknown verdict, but the resolved port still surfaces
  const off = bridgePreflight({
    env: { GODOT_BRIDGE_PORT: "6510" },
    platform: "linux",
    spec: SPEC,
  });
  assert.equal(off.port, 6510);
  assert.equal(off.verdict, "unknown");
  // win32 with an injected runner reporting a live gopeak owner → reuse, on the resolved port
  const fake = bridgePreflight({
    env: {},
    platform: "win32",
    spec: SPEC,
    runner: (port) => {
      assert.equal(port, 6505);
      return { listening: true, ownerAlive: true, ownerIsBridge: true, owningPid: 77 };
    },
  });
  assert.equal(fake.port, 6505);
  assert.equal(fake.verdict, "reuse");
});

test("buildableTargets needs godot+templates; android also needs the SDK; iOS needs a mac toolchain", () => {
  const full = {
    godot: true,
    exportTemplates: true,
    androidSdk: true,
    iosToolchain: true,
    web: true,
  };
  assert.deepEqual(buildableTargets(full), ["web", "android", "ios"]);
  const windows = { godot: true, windowsTemplate: true };
  assert.deepEqual(buildableTargets(windows), ["windows"], "Windows needs only its own template");
  assert.deepEqual(buildableTargets({ ...windows, godot: false }), []);
  assert.deepEqual(buildableTargets({ ...full, androidSdk: false, iosToolchain: false }), ["web"]);
  assert.deepEqual(
    buildableTargets({ ...full, exportTemplates: false }),
    [],
    "no templates → nothing builds",
  );
  assert.deepEqual(
    buildableTargets({ ...full, iosToolchain: false }),
    ["web", "android"],
    "win box: no iOS",
  );
});

// --- config resolution is LOCAL-.env-WINS: a project .env GODOT_BIN overrides a stale OS var ---
test("preflight resolves GODOT_BIN local-.env-wins: project .env overrides a stale OS var", async () => {
  const { writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = makeTempDir("preflight-localwins-");
  const projectBin = join(dir, "Godot_v4.7-stable_win64.exe");
  const staleOsBin = join(dir, "Godot_v4.6.2-stable_win64.exe");
  writeFileSync(join(dir, ".env"), `GODOT_BIN=${projectBin}\n`);
  const norm = (p) => String(p).replaceAll("\\", "/");
  try {
    // A process.env-shaped base carrying the STALE global OS GODOT_BIN=4.6.2 …
    const env = loadEnvLocalWins(dir, { GODOT_BIN: staleOsBin });
    assert.equal(
      norm(env.GODOT_BIN),
      norm(projectBin),
      "project .env wins over the OS var (X, not Y)",
    );
    // … so preflight (detectCapabilities) derives the version from the .env binary, never the stale one.
    const existsFn = (p) => norm(p) === norm(projectBin);
    const execFn = (bin) =>
      norm(bin) === norm(projectBin) ? "4.7.stable.official.abc\n" : "4.6.2.stable.official.def\n";
    const caps = detectCapabilities({ env, existsFn, execFn, platform: "win32", projectDir: dir });
    assert.equal(caps.godot, true);
    assert.equal(
      caps.godotVersion,
      "4.7.stable",
      "resolved from the project .env binary, not 4.6.2",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- version comes from --version, not the binary filename (footgun #2) ---
test("detectCapabilities: version derived from --version overrides the filename", () => {
  const env = { GODOT_BIN: "/x/Godot_v4.6.2-stable_win64.exe", GODOT_EXPORT_TEMPLATES: "/t" };
  const existsFn = (p) => {
    const s = String(p).replace(/\\/g, "/");
    return s === env.GODOT_BIN || s === "/t/4.7.stable/web_debug.zip";
  };
  const execFn = () => "4.7.stable.official.abc\n";
  const caps = detectCapabilities({
    env,
    existsFn,
    execFn,
    platform: "win32",
    projectDir: "/proj",
  });
  assert.equal(caps.godotVersion, "4.7.stable"); // template-dir shape, from --version
  assert.equal(caps.exportTemplates, true); // matched the 4.7 dir, not the 4.6.2 filename
});

// ── Tier-1 (packaged-artifact LAUNCH-smoke) readiness (WS-H) ─────────────────
test("resolveAdb prefers the SDK platform-tools adb; PATH-probe fallback; else null", () => {
  const env = { ANDROID_SDK_ROOT: "C:/sdk" };
  const norm = (p) => String(p).replaceAll("\\", "/");
  // SDK present + its adb.exe present → source "sdk"
  const withAdb = (p) => norm(p) === "C:/sdk" || norm(p) === "C:/sdk/platform-tools/adb.exe";
  const r = resolveAdb(env, withAdb, "win32");
  assert.equal(r.source, "sdk");
  assert.match(norm(r.path), /platform-tools\/adb\.exe$/);
  // SDK dir exists but no adb binary; adb answers on PATH (probe true) → source "path"
  const sdkOnly = (p) => norm(p) === "C:/sdk";
  assert.equal(resolveAdb(env, sdkOnly, "win32", () => true).source, "path");
  // no SDK adb + probe says not on PATH → null (and no probe at all → null too)
  assert.equal(
    resolveAdb(env, sdkOnly, "win32", () => false),
    null,
  );
  assert.equal(
    resolveAdb({}, () => false, "linux"),
    null,
  );
});

test("readyDeviceSerials keeps only state=='device' rows (skips header/offline/unauthorized)", () => {
  const out = readyDeviceSerials(
    "List of devices attached\nemulator-5554\tdevice\nABC123\toffline\nZZ9\tunauthorized\nphys42\tdevice\n",
  );
  assert.deepEqual(out, ["emulator-5554", "phys42"]);
  assert.deepEqual(readyDeviceSerials(""), []);
  assert.deepEqual(readyDeviceSerials(null), []);
});

test("classifyGpu: physical=real, hardware-emulator=real, software-GL=not-real, unknown=null", () => {
  assert.deepEqual(classifyGpu({ serial: "phys42" }), {
    serial: "phys42",
    kind: "physical",
    realGpu: true,
    note: "physical device",
  });
  assert.equal(
    classifyGpu({ serial: "emulator-5554", glRenderer: "NVIDIA, GeForce, 4.6" }).realGpu,
    true,
  );
  assert.equal(
    classifyGpu({
      serial: "emulator-5554",
      glRenderer: "Google (Android), Android Emulator OpenGL ES (SwiftShader), OpenGL ES 3.0",
    }).realGpu,
    false,
  );
  assert.equal(classifyGpu({ serial: "emulator-5554", glRenderer: "" }).realGpu, null);
});

test("javaRunnable: absolute JDK bin disk-checked; bare 'java' needs a PATH probe", () => {
  assert.equal(
    javaRunnable("C:/jdk/bin/java.exe", (p) => p === "C:/jdk/bin/java.exe"),
    true,
  );
  assert.equal(
    javaRunnable("C:/jdk/bin/java.exe", () => false),
    false,
  );
  assert.equal(
    javaRunnable("java", () => true),
    false,
    "no probe → PATH java unconfirmed",
  );
  assert.equal(
    javaRunnable(
      "java",
      () => false,
      () => true,
    ),
    true,
    "probe confirms PATH java",
  );
});

test("launchSmokeReadiness: each missing piece blocks; software-GL blocks; unknown-GPU only warns", () => {
  const ready = launchSmokeReadiness({
    adbAvailable: true,
    deviceSerials: ["phys42"],
    gpu: [{ serial: "phys42", kind: "physical", realGpu: true }],
    bundletoolOk: true,
    javaAvailable: true,
  });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.blockers, []);

  const none = launchSmokeReadiness({
    adbAvailable: false,
    deviceSerials: [],
    gpu: [],
    bundletoolOk: false,
    bundletoolReason: "unverifiable",
    javaAvailable: false,
  });
  assert.equal(none.ready, false);
  assert.match(none.blockers.join("|"), /adb/);
  assert.match(none.blockers.join("|"), /java/);
  assert.match(none.blockers.join("|"), /bundletool/);
  // adb missing → device blocker is NOT double-reported (can't enumerate without adb)
  assert.ok(!none.blockers.some((b) => /connected device/.test(b)));

  const noDev = launchSmokeReadiness({
    adbAvailable: true,
    deviceSerials: [],
    gpu: [],
    bundletoolOk: true,
    javaAvailable: true,
  });
  assert.equal(noDev.ready, false);
  assert.match(noDev.blockers.join("|"), /connected device or running emulator/);

  const soft = launchSmokeReadiness({
    adbAvailable: true,
    deviceSerials: ["emulator-5554"],
    gpu: [{ serial: "emulator-5554", realGpu: false }],
    bundletoolOk: true,
    javaAvailable: true,
  });
  assert.equal(soft.ready, false);
  assert.match(soft.blockers.join("|"), /real-GPU|software-GL/);

  // unconfirmed emulator GPU → WARNING, still ready (best-effort, never asserted)
  const unk = launchSmokeReadiness({
    adbAvailable: true,
    deviceSerials: ["emulator-5554"],
    gpu: [{ serial: "emulator-5554", realGpu: null }],
    bundletoolOk: true,
    javaAvailable: true,
  });
  assert.equal(unk.ready, true);
  assert.equal(unk.warnings.length, 1);
});

test("detectLaunchSmoke folds injected adb/bundletool/java stubs — no real device/network", async () => {
  const norm = (p) => String(p).replaceAll("\\", "/");
  // ready path: SDK adb on disk, cached bundletool, JDK java on disk, one physical device
  const ready = await detectLaunchSmoke({
    env: { ANDROID_SDK_ROOT: "C:/sdk" },
    existsFn: (p) =>
      ["C:/sdk", "C:/sdk/platform-tools/adb.exe", "C:/jdk/bin/java.exe"].includes(norm(p)),
    platform: "win32",
    runAdb: (args) => (args[0] === "devices" ? "List of devices attached\nphys42\tdevice\n" : ""),
    resolveBundletoolFn: async () => ({
      ok: true,
      source: "cache",
      javaPath: "C:/jdk/bin/java.exe",
    }),
  });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.deviceSerials, ["phys42"]);
  assert.equal(ready.javaAvailable, true);
  assert.equal(ready.adb.source, "sdk");

  // blocked path: adb only on PATH, no device, unverifiable bundletool, no java
  const blocked = await detectLaunchSmoke({
    env: {},
    existsFn: () => false,
    platform: "linux",
    runAdb: () => "List of devices attached\n",
    adbProbeFn: () => true,
    javaProbeFn: () => false,
    resolveBundletoolFn: async () => ({ ok: false, reason: "unverifiable", javaPath: "java" }),
  });
  assert.equal(blocked.ready, false);
  assert.equal(blocked.adb.source, "path");
  assert.match(blocked.blockers.join("|"), /bundletool/);
  assert.match(blocked.blockers.join("|"), /connected device or running emulator/);
  assert.match(blocked.blockers.join("|"), /java/);

  // emulator-only, software-GL renderer → real-GPU blocker (dumpsys probed per emulator serial)
  const soft = await detectLaunchSmoke({
    env: { ANDROID_SDK_ROOT: "C:/sdk" },
    existsFn: (p) =>
      ["C:/sdk", "C:/sdk/platform-tools/adb.exe", "C:/jdk/bin/java.exe"].includes(norm(p)),
    platform: "win32",
    runAdb: (args) =>
      args[0] === "devices"
        ? "List of devices attached\nemulator-5554\tdevice\n"
        : "GLES: Google (Android), Android Emulator OpenGL ES (SwiftShader), OpenGL ES 3.0",
    resolveBundletoolFn: async () => ({ ok: true, source: "env", javaPath: "C:/jdk/bin/java.exe" }),
  });
  assert.equal(soft.ready, false);
  assert.match(soft.blockers.join("|"), /real-GPU|software-GL/);
});

test("preflight reports the last pd-gdk probe", () => {
  const root = makeTempDir("preflight-pdgdk-");
  assert.deepEqual(pdGdkProbeLines(root), [], "no probe recorded: no line");
  const at = "2026-11-12T10:00:00.000Z";
  writeMigrations(root, {
    gdkRename: "pending",
    gdkRenameProbe: { status: "fail", at, reason: "missing" },
  });
  const [fail, ...rest] = pdGdkProbeLines(root);
  assert.equal(rest.length, 0, "one line");
  assert.match(fail, /^pd-game-design-knowledge: probe fail 2026-11-12T10:00:00\.000Z — Fix: /);
  assert.ok(fail.includes(`Fix: ${fixLine("missing")}`), fail);
  writeMigrations(root, { gdkRename: "done", gdkRenameProbe: { status: "pass", at } });
  assert.deepEqual(pdGdkProbeLines(root), [`pd-game-design-knowledge: probe pass ${at}`]);
  // a project with only the 1.185 record still shows it
  const legacy = makeTempDir("preflight-pdgdk-legacy-");
  writeMigrations(legacy, { pdGdk: "done", pdGdkProbe: { status: "pass", at } });
  assert.deepEqual(pdGdkProbeLines(legacy), [`pd-game-design-knowledge: probe pass ${at}`]);
  // the CLI prints it as a [preflight] line
  const src = readFileSync(new URL("./preflight.mjs", import.meta.url), "utf8");
  assert.match(
    src,
    /for \(const line of pdGdkProbeLines\(process\.cwd\(\)\)\) console\.log\(`\[preflight\] \$\{line\}`\);/,
  );
});
