import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  findApksigner,
  findJarsigner,
  resolveJdk,
  resolveKeystore,
  resolveReleaseKeystore,
  resolveSdk,
} from "./android-toolchain.mjs";
import { resolveBundletool } from "./bundletool.mjs";
import { versionFromBin } from "./engine-version.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { activePortSpec, bridgePreflight } from "./lib/editor-bridge-port.mjs";
import { spawnSync as nodeSpawnSync, spawnSyncCmd } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { resolveInstalled } from "./lib/local-pkg.mjs";
import { toolHealth } from "./lib/tool-health.mjs";
import { neededTools } from "./lib/tool-install-pick.mjs";
import { windowsTemplate } from "./lib/windows-preset.mjs";
import { mcpEnvSection, readMcpJson } from "./mcp-env-doctor.mjs";
import { hostedTokenLines } from "./mcp-headers.mjs";
import { pdGdkProbeLines } from "./migrations/pd-gdk.mjs";
import { readJsonSafe, SCOPE_STATE } from "./paths.mjs";
import { TOOLS } from "./tool-registry.mjs";

// Toolchain preflight: what can this box actually build? Pure, injectable, exit-0
// informational. The export gate (export-smoke.mjs) builds only targets that are
// BOTH declared by the project (scope-state.targets) AND buildable here.
//
// Godot export TEMPLATES are the load-bearing piece, and finding them has two
// traps this resolver handles: (1) a SELF-CONTAINED / portable Godot (a "_sc_"
// marker beside the binary) keeps templates in <binDir>/editor_data, NOT the
// per-user app-data dir; (2) Godot only loads templates whose version dir matches
// the running build, so a 4.6.2 binary cannot use 4.6 templates. GODOT_EXPORT_TEMPLATES
// overrides the lookup; otherwise the location is derived from GODOT_BIN.

// Web export-template filenames Godot needs (any one present ⇒ web-buildable).
const WEB_TEMPLATE_FILES = ["web_nothreads_debug.zip", "web_debug.zip"];

// EVERY stdio MCP server the harness launches runs through node — the in-repo `playdreams` server
// (its Godot tools from the shipped dist/dispatch.mjs bundle; only the project indexer needs the
// vendored web-tree-sitter in the harness-owned .playdreams/mcp-servers/, `npm install` there),
// the third-party ones (context7, framelink-figma,
// the editor bridge, and the unity-mcp-cli the Unity wrapper calls) through mcp-env-launch.mjs --pkg from the
// install the user already has, or the one `tool-currency.mjs install` put in the PROJECT-OWNED
// .playdreams/mcp-external/. None of them use `npx -y` any more:
// npx resolves a project root by walking UP from the cwd, so a harness sitting inside a foreign
// monorepo (e.g. a pnpm workspace) makes npm's Arborist read a node_modules it cannot parse and die
// with "Cannot read properties of null (reading 'package')".
//
// Without `npm install` in .playdreams/mcp-servers/ the project-indexer tools (get_project_index,
// dependency graph, signal flow) answer "not installed"; every other Godot tool still works. This
// probe turns that into a visible preflight line.
export const MCP_SERVERS_DIR = ".playdreams/mcp-servers";
export const MCP_LOCAL_DEPS = [
  "node_modules/web-tree-sitter/package.json", // the GDScript parser the project indexer loads
];

// Pure: are the vendored deps the bundled Godot tools load actually installed?
// { ok, missing: [<rel paths under .playdreams/mcp-servers/>] }
export function mcpLocalDeps(harnessRoot = process.cwd(), existsFn = nodeFs.existsSync) {
  const missing = MCP_LOCAL_DEPS.filter(
    (rel) => !existsFn(join(harnessRoot, MCP_SERVERS_DIR, ...rel.split("/"))),
  );
  return { ok: missing.length === 0, missing };
}

// The external tools THIS project needs (engine × targets), each resolved through the one resolver
// for an EXISTING install — the active mcp-external tree, the old mcp-servers copy, a global npm
// install, a bare PATH command. { ok, missing: [pkg], legacyOnly: [pkg], rejected: [note] } —
// legacyOnly = still only in the old mcp-servers copy (works, labelled, until the migration ends).
// broken: [{ pkg, status: broken|unsafe, reasons, fix }] (lib/tool-health.mjs) — the check is false;
// unverifiable: the same shape for a PATH command or an unreadable install, an info label only.
export function mcpExternalDeps(
  harnessRoot = process.cwd(),
  { fs = nodeFs, env = process.env } = {},
) {
  const missing = [];
  const legacyOnly = [];
  const rejected = [];
  const [broken, unverifiable] = [[], []];
  for (const id of neededTools(harnessRoot, { fs })) {
    const { pkg, bin } = TOOLS[id];
    const r = resolveInstalled(pkg, bin, { root: harnessRoot, env, fs });
    rejected.push(...r.rejected.map((n) => `${pkg}: ${n}`));
    if (!r.hit) missing.push(pkg);
    else if (r.hit.from === "legacy") legacyOnly.push(pkg);
    const h = r.hit && toolHealth(TOOLS[id], r.hit, { fs });
    if (h && h.status !== "ok")
      (h.status === "unverifiable" ? unverifiable : broken).push({ pkg, ...h });
  }
  const ok = missing.length === 0 && legacyOnly.length === 0 && broken.length === 0;
  return { ok, missing, legacyOnly, rejected, broken, unverifiable };
}

// Parse a Godot version label ("4.6.2.stable") from a binary path/name such as
// "Godot_v4.6.2-stable_win64.exe". Returns null when unparseable.
export function godotVersionFromBin(binPath) {
  if (!binPath) return null;
  const m = String(binPath).match(/v?(\d+\.\d+(?:\.\d+)?)[-_.](stable|beta\d*|rc\d*|dev\d*)/i);
  return m ? `${m[1]}.${m[2].toLowerCase()}` : null;
}

// A self-contained ("portable") Godot keeps editor data + export templates beside
// the binary — triggered by a "_sc_" / "._sc_" marker file in the binary's dir —
// instead of the per-user app-data location. Returns that templates dir, else null.
export function selfContainedTemplatesDir(binPath, existsFn = nodeFs.existsSync) {
  if (!binPath) return null;
  const dir = dirname(binPath);
  const selfContained = ["_sc_", "._sc_"].some((m) => existsFn(join(dir, m)));
  return selfContained ? join(dir, "editor_data", "export_templates") : null;
}

export function exportTemplatesDir(
  env = process.env,
  platform = process.platform,
  existsFn = nodeFs.existsSync,
) {
  if (env.GODOT_EXPORT_TEMPLATES) return env.GODOT_EXPORT_TEMPLATES;
  const sc = selfContainedTemplatesDir(env.GODOT_BIN || env.GODOT_EDITOR_PATH, existsFn);
  if (sc) return sc;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "Godot", "export_templates");
  if (platform === "darwin" && env.HOME)
    return join(env.HOME, "Library", "Application Support", "Godot", "export_templates");
  if (env.HOME) return join(env.HOME, ".local", "share", "godot", "export_templates");
  return null;
}

// Is a web export template actually present? Version-specific when the version is
// known (Godot only loads templates whose dir name matches the running build);
// coarse dir-exists fallback when the version can't be derived from the binary.
export function hasWebTemplate(tmplDir, version, existsFn = nodeFs.existsSync) {
  if (!tmplDir) return false;
  if (version) return WEB_TEMPLATE_FILES.some((f) => existsFn(join(tmplDir, version, f)));
  return existsFn(tmplDir);
}

export function detectCapabilities({
  env = process.env,
  existsFn = nodeFs.existsSync,
  platform = process.platform,
  projectDir = process.cwd(),
  // The bundled MCP servers live under the HARNESS root (.playdreams/), which is not
  // necessarily the game root (config.gameDir) that projectDir points at.
  harnessRoot = process.cwd(),
  execFn,
} = {}) {
  const bin = env.GODOT_BIN || env.GODOT_EDITOR_PATH;
  // Authoritative version from `godot --version` (footgun #2); `godotVersionFromBin` filename-parse is
  // the fallback inside versionFromBin, and again here if the binary can't be resolved at all.
  const resolved = versionFromBin(bin, { execFn, fsLike: { existsSync: existsFn } });
  const godotVersion = resolved?.full ?? godotVersionFromBin(bin);
  const tmplDir = exportTemplatesDir(env, platform, existsFn);
  // Android signing toolchain — DISK-aware (not just env vars), since the SDK/JDK/keystore are
  // usually present on disk without ANDROID_SDK_ROOT/JAVA_HOME exported into this process.
  const sdk = resolveSdk(env, existsFn);
  const jdk = resolveJdk(env, existsFn);
  const sa = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  return {
    godot: !!bin,
    godotVersion,
    selfContained: !!selfContainedTemplatesDir(bin, existsFn),
    gutAddon: existsFn(join(projectDir, "addons", "gut", "gut_cmdln.gd")),
    exportTemplates: hasWebTemplate(tmplDir, godotVersion, existsFn),
    exportTemplatesDir: tmplDir,
    windowsTemplate: windowsTemplate({
      mode: "debug",
      templatesDir: tmplDir,
      version: godotVersion,
      existsFn,
    }).ok,
    androidSdk: !!sdk,
    androidJdk: !!jdk,
    androidApksigner: !!findApksigner(sdk, existsFn),
    androidKeystore: !!resolveKeystore(env, existsFn),
    // Google Play RELEASE upload (opt-in): the upload keystore + jarsigner sign/verify the .aab, and
    // the service-account JSON + package name authenticate fastlane `supply`. All env/.env-sourced.
    androidReleaseKeystore: !!resolveReleaseKeystore(env, existsFn),
    androidJarsigner: !!findJarsigner(jdk, existsFn),
    playServiceAccount: !!(sa && existsFn(sa)),
    playPackageName: !!env.GOOGLE_PLAY_PACKAGE_NAME,
    iosToolchain: platform === "darwin",
    web: true,
    mcpLocalServers: mcpLocalDeps(harnessRoot, existsFn).ok,
  };
}

// What's missing to export a SIGNED, installable APK (vs just producing an unsigned file).
// Empty array ⇒ ready. Used by the printout and android-doctor.
export function androidSigningBlockers(caps) {
  const missing = [];
  if (!caps.androidSdk) missing.push("Android SDK");
  if (!caps.androidApksigner) missing.push("apksigner (SDK build-tools)");
  if (!caps.androidJdk) missing.push("JDK (JAVA_HOME / Android Studio JBR)");
  if (!caps.androidKeystore) missing.push("debug keystore (android-doctor --fix)");
  return missing;
}

// What's missing to build + upload a SIGNED RELEASE .aab to Google Play (opt-in; separate from the
// debug-APK path). Empty array ⇒ ready. The pieces are one-time manual setup (an upload keystore, a
// Play service-account link), NOT auto-managed — so this is informational, never a hard gate.
export function androidReleaseBlockers(caps) {
  const missing = [];
  if (!caps.androidJdk) missing.push("JDK (jarsigner — verifies the .aab)");
  if (!caps.androidReleaseKeystore)
    missing.push("release/upload keystore (GODOT_ANDROID_KEYSTORE_RELEASE_*)");
  if (!caps.playServiceAccount)
    missing.push("Play service-account JSON (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON)");
  if (!caps.playPackageName) missing.push("Play package name (GOOGLE_PLAY_PACKAGE_NAME)");
  return missing;
}

// ── Tier-1 (packaged-artifact LAUNCH-smoke) readiness ────────────────────────
// `local-launch-smoke.mjs` (WS-B) installs a signed AAB on a REAL-GPU device/emulator and asserts a
// non-blank rendered frame — the ONE gate that catches an unlaunchable/blank build. This probe reports
// whether a box can run it: adb + a booted device/emulator + bundletool/java + a real GPU. It is
// DETECT-AND-SUGGEST (hard rule): it never fetches a jar, never boots an emulator, never asserts a
// specific vendor. The device/GPU parsing here is a deliberately small, self-contained copy (NOT an
// import of local-launch-smoke.mjs) so this preflight stays free of that module's heavy deps.

// Small PATH-probe: does `<cmd> <args>` exit 0? No shell: a bare name (adb/java) resolves via PATH
// on win32 + posix (matches android-doctor's toolProbe). Injectable/replaceable; never throws.
function probeExit0(cmd, args, spawnImpl = spawnSyncCmd) {
  try {
    const r = spawnImpl(cmd, args, { encoding: "utf8", timeout: 15000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

// Resolve the `adb` executable, DETECT-AND-PREFER: the SDK's platform-tools/adb (disk-aware, no PATH
// needed) first, else a PATH-resolvable `adb` (confirmed only when a probeFn is supplied). Returns
// { path, source:"sdk"|"path" } or null when neither is found.
export function resolveAdb(
  env = process.env,
  existsFn = nodeFs.existsSync,
  platform = process.platform,
  probeFn = null,
) {
  const sdk = resolveSdk(env, existsFn);
  if (sdk) {
    const p = join(sdk, "platform-tools", platform === "win32" ? "adb.exe" : "adb");
    if (existsFn(p)) return { path: p, source: "sdk" };
  }
  if (probeFn?.("adb")) return { path: "adb", source: "path" };
  return null;
}

// Ready serials from `adb devices` — only a state of exactly "device" is booted & ready; the header
// line and offline/unauthorized/bootloader rows are skipped.
export function readyDeviceSerials(adbDevicesStdout) {
  const ready = [];
  for (const line of String(adbDevicesStdout || "").split(/\r?\n/)) {
    const m = /^(\S+)\s+(device|offline|unauthorized|bootloader|no permissions.*)\b/.exec(
      line.trim(),
    );
    if (m && m[1] !== "List" && m[2] === "device") ready.push(m[1]);
  }
  return ready;
}

// The "GLES: <vendor>, <renderer>, <version>" tail from `dumpsys SurfaceFlinger` (whole tail, so a
// SwiftShader marker anywhere is caught). Empty string when absent.
function parseGlRenderer(surfaceFlingerText) {
  const m = /GLES:\s*(.+)/.exec(surfaceFlingerText || "");
  return m ? m[1].trim() : "";
}

// Best-effort REAL-GPU signal for one serial (detect-and-suggest, NEVER asserted). A physical device
// (serial not `emulator-`) is a real GPU. An emulator is real ONLY when its GLES renderer is hardware;
// a software-GL context (swiftshader/llvmpipe) is NOT a valid Tier-1 GPU (false-fails AND false-passes);
// an unknown renderer is `null` — unconfirmed, surfaced as a warning, never a hard block.
// { serial, kind:"physical"|"emulator", realGpu:true|false|null, note }
export function classifyGpu({ serial = "", glRenderer = "" } = {}) {
  if (!/^emulator-/i.test(serial)) {
    return { serial, kind: "physical", realGpu: true, note: "physical device" };
  }
  const rend = String(glRenderer);
  if (!rend) {
    return {
      serial,
      kind: "emulator",
      realGpu: null,
      note: "emulator GPU unconfirmed (no GLES renderer)",
    };
  }
  if (/swiftshader|llvmpipe|softpipe|software/i.test(rend)) {
    return {
      serial,
      kind: "emulator",
      realGpu: false,
      note: `software-GL emulator (${rend}) — not a valid Tier-1 GPU`,
    };
  }
  return { serial, kind: "emulator", realGpu: true, note: `emulator hardware GPU (${rend})` };
}

// Is `java` runnable? Prefer the JDK-resolved ABSOLUTE binary (disk-checked); a bare "java" fallback can
// only be confirmed by a PATH probe (supply probeFn; without it, bare "java" reports unconfirmed=false).
export function javaRunnable(javaPath = "java", existsFn = nodeFs.existsSync, probeFn = null) {
  if (javaPath && javaPath !== "java") return existsFn(javaPath);
  return probeFn ? !!probeFn(javaPath || "java") : false;
}

// Pure: fold injected probe results into the Tier-1 readiness verdict. A missing adb/java/bundletool or
// no device BLOCKS (Tier 1 can't run); a software-GL-only emulator BLOCKS (never a valid env); an
// UNCONFIRMED emulator GPU is a WARNING, never a block (best-effort, never assert).
// Returns { ready, blockers, warnings }.
export function launchSmokeReadiness({
  adbAvailable = false,
  deviceSerials = [],
  gpu = [],
  bundletoolOk = false,
  bundletoolReason = "",
  javaAvailable = false,
} = {}) {
  const blockers = [];
  const warnings = [];
  if (!adbAvailable) blockers.push("adb (Android SDK platform-tools, or adb on PATH)");
  if (!javaAvailable) blockers.push("java (JDK — JAVA_HOME / Android Studio JBR)");
  if (!bundletoolOk)
    blockers.push(
      `bundletool jar (${bundletoolReason || "not resolved"} — set BUNDLETOOL_JAR, or 'node .playdreams/scripts/bundletool.mjs resolve' to fetch+cache)`,
    );
  if (adbAvailable && deviceSerials.length === 0)
    blockers.push(
      "a connected device or running emulator (adb sees none — attach a device, or boot an AVD with `-gpu host`)",
    );
  if (deviceSerials.length) {
    const realGpu = gpu.filter((g) => g.realGpu === true);
    const softGl = gpu.filter((g) => g.realGpu === false);
    const unknown = gpu.filter((g) => g.realGpu === null || g.realGpu === undefined);
    if (!realGpu.length && softGl.length && !unknown.length)
      blockers.push(
        `real-GPU device (only software-GL emulator(s): ${softGl.map((g) => g.serial).join(", ")} — swiftshader is never a valid Tier-1 env; use a physical device or an AVD with \`-gpu host\`)`,
      );
    else if (!realGpu.length && unknown.length)
      warnings.push(
        `emulator GPU unconfirmed (${unknown.map((g) => g.serial).join(", ")}) — if it is software-GL (swiftshader) Tier 1 is invalid; boot with \`-gpu host\``,
      );
  }
  return { ready: blockers.length === 0, blockers, warnings };
}

// Impure orchestrator (CLI). Resolves adb + bundletool (NO fetch — allowFetch:false) + java, probes
// `adb devices` and each device's GPU, then folds them via launchSmokeReadiness. All deps are injectable
// (existsFn / runAdb / probes / resolveBundletoolFn) so it is unit-tested with a stub adb — no real
// device, no network. Returns the verdict plus the raw pieces for the printout / doctor rows.
export async function detectLaunchSmoke({
  env = process.env,
  existsFn = nodeFs.existsSync,
  platform = process.platform,
  runAdb = null,
  adbProbeFn = null,
  javaProbeFn = null,
  resolveBundletoolFn = resolveBundletool,
} = {}) {
  const adb = resolveAdb(env, existsFn, platform, adbProbeFn);
  // Readiness must NEVER trigger a download — detect an already-present jar only (env / in-repo cache).
  const bt = await resolveBundletoolFn(env, { existsFn, allowFetch: false, platform });
  const javaAvailable = javaRunnable(bt.javaPath, existsFn, javaProbeFn);

  const runner =
    runAdb ||
    (adb
      ? (args) => nodeSpawnSync(adb.path, args, { encoding: "utf8", timeout: 15000 }).stdout || ""
      : null);
  let deviceSerials = [];
  let gpu = [];
  if (adb && runner) {
    deviceSerials = readyDeviceSerials(runner(["devices"]));
    gpu = deviceSerials.map((serial) =>
      /^emulator-/i.test(serial)
        ? classifyGpu({
            serial,
            glRenderer: parseGlRenderer(
              runner(["-s", serial, "shell", "dumpsys", "SurfaceFlinger"]),
            ),
          })
        : classifyGpu({ serial }),
    );
  }
  const verdict = launchSmokeReadiness({
    adbAvailable: !!adb,
    deviceSerials,
    gpu,
    bundletoolOk: bt.ok,
    bundletoolReason: bt.reason,
    javaAvailable,
  });
  return { ...verdict, adb, bundletool: bt, javaAvailable, deviceSerials, gpu };
}

// The editor-bridge port preflight (OPTIONAL, never a gate) lives in lib/editor-bridge-port.mjs,
// generic over the active bridge adapter's port data; re-exported here for existing importers.
export {
  bridgePreflight,
  classifyBridgePort,
  probeBridgePort,
  resolveBridgePort,
} from "./lib/editor-bridge-port.mjs";

// Targets buildable HERE (independent of what the project declares). Any export
// needs godot + templates; android also needs the SDK; iOS needs a mac toolchain. Windows needs only
// its own template (a project's preset may name a custom one: export-smoke.mjs looks at that).
export function buildableTargets(caps) {
  const canExport = caps.godot && caps.exportTemplates;
  const out = [];
  if (canExport) out.push("web");
  if (canExport && caps.androidSdk) out.push("android");
  if (canExport && caps.iosToolchain) out.push("ios");
  if (caps.godot && caps.windowsTemplate) out.push("windows");
  return out;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  // Resolve config with LOCAL-.env-WINS first so GODOT_BIN (and the rest) come from THIS project's
  // .env, overriding a stale global OS var — the same precedence the runners and the MCP shim use.
  loadEnvOrExit(process.cwd());
  // The GUT-addon probe looks inside the game project (config.gameDir, default cwd);
  // the MCP-server probe looks at the harness root (cwd), where .playdreams/ lives.
  const caps = detectCapabilities({ projectDir: resolveGameRoot(process.cwd()) });
  const buildable = buildableTargets(caps);
  console.log("[preflight] capabilities:");
  for (const [k, v] of Object.entries(caps))
    console.log(`  ${k}: ${typeof v === "boolean" ? (v ? "yes" : "no") : (v ?? "(unset)")}`);
  if (!caps.mcpLocalServers) {
    const { missing } = mcpLocalDeps(process.cwd());
    console.log(
      `[preflight] the Godot project indexer CANNOT run — missing under ${MCP_SERVERS_DIR}/: ${missing.join(", ")}`,
    );
    console.log(
      "[preflight]   fix: cd .playdreams/mcp-servers && npm install   (one-time; vendors web-tree-sitter)",
    );
    console.log(
      '[preflight]   until then the playdreams server\'s godot_* tools still load and only the project-indexer tools answer "not installed".',
    );
  }
  const ext = mcpExternalDeps(process.cwd());
  const INSTALL = "node .playdreams/scripts/tool-currency.mjs install";
  if (ext.missing.length)
    console.log(
      `[preflight] external tools NOT installed (not local, not global, not on PATH): ${ext.missing.join(", ")} — fix: ${INSTALL}`,
    );
  for (const n of ext.rejected) console.log(`[preflight] ${n}`);
  for (const h of [...ext.broken, ...ext.unverifiable])
    console.log(
      `[preflight] ${h.status}: ${h.reasons.join("; ")}${h.fix ? ` — fix: ${INSTALL}` : ""}`,
    );
  if (ext.legacyOnly.length)
    console.log(
      `[preflight] ${ext.legacyOnly.join(", ")}: running from the OLD ${MCP_SERVERS_DIR}/ copy (labelled fallback) — fix: ${INSTALL}`,
    );
  // MCP env resolution — read-only: which ${VAR}s in .mcp.json the client resolves from OS env, and
  // whether each is deliverable (shim vars from .env per-project, HTTP tokens needing an OS-env sync).
  for (const line of mcpEnvSection(process.cwd()).lines) console.log(`[preflight] ${line}`);
  // Hosted (HTTP) servers whose headersHelper serves the token: where it resolves (never the value).
  for (const line of hostedTokenLines(readMcpJson(process.cwd()), { root: process.cwd() }))
    console.log(`[preflight] ${line}`);
  for (const line of pdGdkProbeLines(process.cwd())) console.log(`[preflight] ${line}`);
  // The doctrine's on-demand pointers, checked on the active files (never a .harness-new sidecar).
  // A profile that ships no doctrine (art) excludes the module: nothing to check there.
  const dp = await import("./lib/doctrine-pointers.mjs").catch(() => null);
  const pointers = dp ? dp.pointerProblems(process.cwd()) : [];
  console.log(
    `[preflight] doctrine pointers: ${pointers.length ? `${pointers.length} problem(s)` : "ok"}`,
  );
  for (const p of pointers) console.log(`[preflight]   pointerProblems: ${p}`);
  if (caps.godot && !caps.exportTemplates) {
    const want = caps.godotVersion ? `${caps.godotVersion}/` : "";
    console.log(
      `[preflight] export templates NOT found for this build under: ${caps.exportTemplatesDir ?? "(unresolved)"}\\${want}`,
    );
    console.log(
      "[preflight]   fix: open Godot → Editor → Manage Export Templates → Download for this exact version,",
    );
    console.log(
      "[preflight]   or point GODOT_EXPORT_TEMPLATES at the dir that holds the <version>.stable template folders.",
    );
  }
  console.log(
    `[preflight] engine version (from --version): ${caps.godotVersion ?? "(unresolved)"} — templates expected under ${caps.exportTemplatesDir ?? "(unresolved)"}\\${caps.godotVersion ?? ""}`,
  );
  console.log(
    `[preflight] buildable targets here: ${buildable.length ? buildable.join(", ") : "(none — install Godot export templates; set GODOT_BIN/GODOT_EXPORT_TEMPLATES)"}`,
  );
  // Only for a project that declares Windows: which template file is missing, by name and version.
  if (readJsonSafe(join(process.cwd(), SCOPE_STATE))?.targets?.includes?.("windows"))
    for (const mode of ["debug", "release"]) {
      const { exportTemplatesDir: templatesDir, godotVersion: version } = caps;
      const t = windowsTemplate({ mode, templatesDir, version });
      console.log(`[preflight] windows ${mode} template: ${t.ok ? "ready" : t.reason}`);
    }
  const blockers = androidSigningBlockers(caps);
  console.log(
    `[preflight] android SIGNED apk: ${blockers.length ? "blocked — missing " + blockers.join(", ") : "ready"}`,
  );
  const relBlockers = androidReleaseBlockers(caps);
  console.log(
    `[preflight] android RELEASE aab (Play upload): ${relBlockers.length ? "not configured — missing " + relBlockers.join(", ") : "ready"}`,
  );

  // Tier-1 launch-smoke readiness — can this box run local-launch-smoke.mjs (launch the signed AAB on a
  // real GPU + assert non-blank pixels)? Detect-and-suggest: never fetch a jar, never boot an emulator.
  const ls = await detectLaunchSmoke({
    env: process.env,
    adbProbeFn: (b) => probeExit0(b, ["version"]),
    javaProbeFn: (b) => probeExit0(b, ["-version"]),
  });
  console.log(
    `[preflight] android LAUNCH-smoke (Tier 1): ${ls.ready ? "ready" : "blocked — missing " + ls.blockers.join(", ")}`,
  );
  for (const w of ls.warnings) console.log(`[preflight]   note: ${w}`);
  if (!ls.ready)
    console.log(
      "[preflight]   Tier 1 = launch the signed AAB on a REAL GPU (physical device preferred, else an AVD `-gpu host`) and assert non-blank pixels; `android-doctor.mjs --android-emulator` prints an AVD setup recipe.",
    );

  // Editor-bridge port verdict (OPTIONAL — never a gate; purely informational).
  const bridge = bridgePreflight({ spec: activePortSpec(process.cwd()), root: process.cwd() });
  if (!bridge)
    console.log("[preflight] editor bridge: none (config.json editorBridge, or no port to check)");
  else {
    const fromEnv = bridge.port !== bridge.spec.default;
    const fromConfig = bridge.source === "derived" || bridge.source === "config";
    console.log(
      `[preflight] ${bridge.spec.label} bridge port: ${bridge.port}${fromConfig ? ` (config editorBridgePort: ${bridge.source})` : fromEnv ? " (from the OS env)" : ` (default; set a real OS ${bridge.spec.env[0] ?? "port env var"} to move it)`}`,
    );
    console.log(`[preflight]   verdict: ${bridge.verdict} — ${bridge.message}`);
  }

  process.exit(0); // informational only
}
