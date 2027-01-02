// Tier 1 — packaged-artifact LAUNCH + RENDER smoke. Prove a signed AAB actually LAUNCHES and renders
// REAL game content on a real Android GPU (physical device or an AVD with `-gpu host`) WITHOUT spending
// a paid device farm. It builds device-matched split APKs with bundletool, installs the EXACT signed
// artifact, launches the launcher activity, then hard-asserts a healthy launch: the process is alive,
// logcat shows NO crash, AND — critically — WALKING the boot→router→screen flow over MULTIPLE frames
// renders non-blank content. A "no crash + surface up" pass with a BLANK screen is exactly the false
// PASS that shipped three unlaunchable builds of a field project; the multi-frame content check (distinct
// colors + edge density, NOT stddev — see android-frame-check.mjs) catches it. On success it writes a
// corroborated `release-verify.json` Tier-1 record (recordLaunchSmoke); the store-upload gate consumes
// it. Exit 0 = PASS, 1 = FAIL, 2 = UNVERIFIABLE (no valid device — NEVER a pass).
//
// HONESTY — local install != Play delivery: when signing info isn't supplied, bundletool DEBUG-SIGNS
// the generated APKs, so this local install is NOT byte-identical to Play App Signing's re-signed
// artifact. Tier 1 proves LAUNCH + RENDER only; SIGNING-IDENTITY proof comes solely from a Play-served
// install (Tier 1.5 pre-launch / Tier 2 farm / Tier 3 human-on-device).
//
//   node .playdreams/scripts/local-launch-smoke.mjs [--artifact <aab>] [--serial <id>]
//        [--package <id>] [--frames N] [--wait <sec>] [--boot-avd <name>] [--keep]
//        [--allow-uninstall[=physical]] (wipes app data on a mismatch, emulator only unless =physical)
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  captureAndAnalyze,
  DEFAULT_MIN_COLORS,
  DEFAULT_MIN_EDGE_DENSITY,
  LOWEST_MIN_EDGE_DENSITY,
} from "./android-frame-check.mjs";
import { resolveAndroid } from "./android-toolchain.mjs";
import { resolveBundletool, runBundletool } from "./bundletool.mjs";
import { collectOsPerf } from "./device-perf.mjs";
import { DEFAULT_DEVICE_CLASS, devicePerfVerdict } from "./device-perf-verdict.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { spawn, spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { waitForContent } from "./lib/launch-wait.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { readJsonSafe, repoRoot as repoRootFrom } from "./paths.mjs";
import { latestMarker, newRunId, PROBE_SCHEMA_VERSION } from "./probe-markers.mjs";
import { recordDevicePerf, recordLaunchSmoke, sha256File } from "./release-verify-record.mjs";

const repoRoot = repoRootFrom(import.meta.url);

// ── pure: CLI parsing ────────────────────────────────────────────────────────
export function parseArgs(argv, { gameRoot = "." } = {}) {
  let artifact = null;
  let serial = null;
  let pkg = null;
  let bootAvd = null;
  let frames = 4;
  let waitSec = 16;
  let keep = false;
  let allowUninstall = false;
  let perf = false;
  let deviceClass = DEFAULT_DEVICE_CLASS;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--artifact") artifact = path.resolve(argv[++i]);
    else if (a === "--serial") serial = argv[++i];
    else if (a === "--package") pkg = argv[++i];
    else if (a === "--boot-avd") bootAvd = argv[++i];
    else if (a === "--frames") frames = Math.max(1, Number(argv[++i]) || 4);
    else if (a === "--wait") waitSec = Number(argv[++i]) || 16;
    else if (a === "--keep") keep = true;
    else if (a === "--allow-uninstall") allowUninstall = "emulator";
    else if (a === "--allow-uninstall=physical") allowUninstall = "physical";
    else if (a === "--perf") perf = true;
    else if (a === "--device-class") deviceClass = argv[++i];
    else if (!a.startsWith("--") && !artifact) artifact = path.resolve(a);
  }
  if (!artifact) artifact = path.join(gameRoot, ".export", "android", "release.aab");
  return {
    artifact,
    serial,
    pkg,
    bootAvd,
    frames,
    waitSec,
    keep,
    perf,
    deviceClass,
    allowUninstall,
  };
}

// ── pure: device selection (detect-and-prefer, tool-agnostic) ─────────────────

// Ready serials from `adb devices` output — only a state of exactly "device" is booted & ready;
// offline/unauthorized/bootloader are skipped. With a requested serial, keep it only if present+ready.
export function pickReadyDevices(adbDevicesStdout, requested = null) {
  const ready = [];
  for (const line of (adbDevicesStdout || "").split(/\r?\n/)) {
    const m = /^(\S+)\s+(device|offline|unauthorized|bootloader|no permissions.*)\b/.exec(
      line.trim(),
    );
    if (m && m[1] !== "List" && m[2] === "device") ready.push(m[1]);
  }
  return requested ? ready.filter((s) => s === requested) : ready;
}

// The "GLES: <vendor>, <renderer>, <version>" line from `dumpsys SurfaceFlinger` (the whole tail, so
// a SwiftShader marker anywhere in it is caught). Empty string when absent.
export function parseGlRenderer(surfaceFlingerText) {
  const m = /GLES:\s*(.+)/.exec(surfaceFlingerText || "");
  return m ? m[1].trim() : "";
}

// Classify one ready device into a Tier-1 verdict. Physical devices are the fully-faithful tier (real
// GPU + real cutout + real timing → catch D4/D5). An emulator is valid ONLY on a hardware GPU
// (`-gpu host`); a software-GL context (swiftshader/llvmpipe) is REJECTED — it both false-fails
// (ubershader over-runs SwiftShader uniform limits) and false-passes (wins boot races real devices
// lose). An emulator whose GPU can't be confirmed as hardware is not accepted (fail-closed).
export function classifyDevice({ serial = "", qemuProp = "", glRenderer = "" }) {
  const isEmulator = String(qemuProp).trim() === "1" || /^emulator-/i.test(serial);
  const rend = String(glRenderer);
  const softwareGL = /swiftshader|llvmpipe|softpipe|software/i.test(rend);
  if (!isEmulator) {
    return {
      serial,
      deviceType: "physical",
      valid: true,
      reason: "physical device (fully faithful)",
    };
  }
  if (softwareGL) {
    return {
      serial,
      deviceType: "avd-software-gl",
      valid: false,
      reason: "software-GL emulator rejected (swiftshader false-fails AND false-passes)",
    };
  }
  if (!rend) {
    return {
      serial,
      deviceType: "avd-unknown-gl",
      valid: false,
      reason: "emulator GPU unconfirmed as hardware (no GLES renderer) — not a valid Tier-1 env",
    };
  }
  return {
    serial,
    deviceType: "avd-gpu-host",
    valid: true,
    reason: `emulator hardware GPU (${rend})`,
  };
}

// Choose the best Tier-1 device: prefer a valid physical, else a valid `-gpu host` AVD, else return an
// UNVERIFIABLE verdict (never a pass). A requested serial is honored only if it classifies valid.
export function chooseBestDevice(classified, { requested = null } = {}) {
  if (requested) {
    const c = classified.find((d) => d.serial === requested);
    if (!c)
      return {
        ok: false,
        status: "unverifiable",
        reason: `requested device ${requested} not ready`,
        candidates: classified,
      };
    if (!c.valid)
      return {
        ok: false,
        status: "unverifiable",
        reason: c.reason,
        chosen: c,
        candidates: classified,
      };
    return { ok: true, status: "ok", chosen: c, candidates: classified };
  }
  const physical = classified.find((d) => d.valid && d.deviceType === "physical");
  if (physical) return { ok: true, status: "ok", chosen: physical, candidates: classified };
  const avd = classified.find((d) => d.valid && d.deviceType === "avd-gpu-host");
  if (avd) return { ok: true, status: "ok", chosen: avd, candidates: classified };
  const reason = classified.length
    ? `no valid Tier-1 device — ${classified.map((d) => `${d.serial}:${d.deviceType} (${d.reason})`).join("; ")}`
    : "no device/emulator attached (adb sees none)";
  return { ok: false, status: "unverifiable", reason, candidates: classified };
}

// ── pure: bundletool command building + per-artifact isolation ────────────────

// APKS output path isolated per artifact hash so two artifacts never share a stale split set.
export function apksPathFor(outDir, artifactHash) {
  const short =
    String(artifactHash)
      .replace(/^sha256:/, "")
      .slice(0, 16) || "unknown";
  return path.join(outDir, `launch-${short}.apks`);
}

export function buildApksArgs({ aab, apks, serial, adbPath }) {
  return [
    "build-apks",
    `--bundle=${aab}`,
    `--output=${apks}`,
    "--connected-device",
    `--device-id=${serial}`,
    ...(adbPath ? [`--adb=${adbPath}`] : []),
    "--overwrite",
  ];
}

export function installApksArgs({ apks, serial, adbPath }) {
  return [
    "install-apks",
    `--apks=${apks}`,
    `--device-id=${serial}`,
    ...(adbPath ? [`--adb=${adbPath}`] : []),
  ];
}

// Bundletool's debug signing can conflict with a previously Play-signed install.
export function isSignatureMismatch(text) {
  return /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match|INSTALL_FAILED_VERSION_DOWNGRADE|inconsistent certificates|INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES/i.test(
    text || "",
  );
}

export function installRetryPlan({ deviceType, allowUninstall, mismatch }) {
  const emulator = typeof deviceType === "string" && deviceType.startsWith("avd-");
  const uninstall =
    mismatch === true &&
    ((emulator && (allowUninstall === "emulator" || allowUninstall === "physical")) ||
      (deviceType === "physical" && allowUninstall === "physical"));
  return { uninstall, verdict: uninstall ? "retry" : "fail" };
}

export function installWithRetry({ deviceType, allowUninstall, install, uninstall }) {
  const first = install();
  if (first.code === 0) return first;
  const mismatch = isSignatureMismatch(first.stderr + first.stdout);
  if (!mismatch) return first;
  const plan = installRetryPlan({ deviceType, allowUninstall, mismatch });
  if (!plan.uninstall) {
    const flag = deviceType === "physical" ? "--allow-uninstall=physical" : "--allow-uninstall";
    const warning = `Kept the existing app. Only the user can authorize wiping its data with ${flag}.`;
    return { ...first, stderr: `${(first.stderr || first.stdout).trimEnd()}\n${warning}` };
  }
  uninstall();
  return install();
}

// ── pure: manifest parsing (package + versionCode from `bundletool dump manifest`) ──
export function parsePackageName(manifestXml) {
  const m = /package="([^"]+)"/.exec(manifestXml || "");
  return m ? m[1] : null;
}
export function parseVersionCode(manifestXml) {
  const m = /(?:android:)?versionCode="(\d+)"/.exec(manifestXml || "");
  return m ? Number(m[1]) : null;
}

// ── pure: crash + defect scanning ─────────────────────────────────────────────

// Scan a logcat dump for a CRASH of the target package. FATAL EXCEPTION / AndroidRuntime death /
// UnsatisfiedLinkError are hard crashes. A crash is "ours" if a signal names the package OR there is a
// FATAL EXCEPTION at all (during an isolated post-launch capture, the app that just started is ours).
export function scanCrash(logcatText, pkg) {
  const lines = (logcatText || "").split(/\r?\n/);
  const hit = (re) => lines.filter((l) => re.test(l));
  const fatalException = hit(/FATAL EXCEPTION/);
  const androidRuntime = hit(/\bAndroidRuntime\b.*(FATAL|Process:|Shutting down VM)/);
  const unsatisfiedLink = hit(/UnsatisfiedLinkError/);
  const names = (arr) => (pkg ? arr.filter((l) => l.includes(pkg)) : arr);
  return {
    fatalException,
    androidRuntime,
    unsatisfiedLink,
    crashed:
      names(fatalException).length > 0 ||
      names(unsatisfiedLink).length > 0 ||
      fatalException.length > 0 ||
      unsatisfiedLink.length > 0,
  };
}

// Known Godot-Android defect signatures (bonus signal — a hit is a strong smell even when the launch
// technically survives). Engine-generic set (no per-game plugin names hardcoded).
export function scanDefectSignatures(logcatText) {
  const sigs = {
    unsatisfiedLink: /UnsatisfiedLinkError/,
    dlopenFailed: /dlopen failed/,
    unrecognizedUid: /Unrecognized UID/,
    eGodot: /\bE godot\b|\bE\/godot\b/,
    couldNotLoad: /Can't open dynamic library|Failed to load native library/,
  };
  const hits = {};
  for (const [name, re] of Object.entries(sigs)) {
    const matched = (logcatText || "").split(/\r?\n/).filter((l) => re.test(l));
    if (matched.length) hits[name] = matched.slice(0, 5);
  }
  return hits;
}

// ── pure: launching WITH a run id, and reading back only that process's log ───

// The `am start` argv that carries this launch's run id into the app. `monkey` cannot carry extras,
// so this is the ONLY launch path that can bind the probe output to this invocation.
//
// The Godot Android activity forwards the `command_line_params` / `command_line` string-array extras
// onto the engine command line, where the probe reads `--pd-run-id=<id>` via OS.get_cmdline_args().
// Both keys are sent because the one the engine reads has changed name across Godot versions; a
// build that reads neither prints run id `none`, the strict read below refuses it, and the perf gate
// resolves UNVERIFIABLE — never a pass. That is the intended failure mode.
export function launchIntentArgs({ pkg, activity, runId }) {
  const component = activity?.includes("/")
    ? activity.startsWith(pkg)
      ? activity
      : `${pkg}/${activity}`
    : null;
  if (!component) return null;
  return [
    "shell",
    "am",
    "start",
    "-n",
    component,
    "-a",
    "android.intent.action.MAIN",
    "-c",
    "android.intent.category.LAUNCHER",
    "--esa",
    "command_line_params",
    `--pd-run-id=${runId}`,
    "--esa",
    "command_line",
    `--pd-run-id=${runId}`,
    "--es",
    "pd_run_id",
    String(runId),
  ];
}

// `pidof <pkg>` can list several pids (a crashed-and-restarted process, a :service process). The
// first is the one we launched; anything else would bind the evidence to a process we did not start.
export function parsePid(pidofStdout) {
  const m = /\d+/.exec(String(pidofStdout ?? "").trim());
  return m ? Number(m[0]) : null;
}

export function parseApiLevel(getpropStdout) {
  const n = Number(String(getpropStdout ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

// The logcat dump argv. `--pid=` landed in Android 7 (API 24); below that the flag is rejected, so
// the caller falls back to the whole buffer and RECORDS that the read was not process-bound rather
// than pretending it was.
export function logcatDumpArgs({
  pid = null,
  apiLevel = null,
  buffers = "crash,main,system",
} = {}) {
  const args = ["logcat", "-b", buffers, "-d", "-v", "threadtime"];
  if (pid && apiLevel != null && apiLevel >= 24) args.push(`--pid=${pid}`);
  return args;
}

// ── pure: the multi-frame walk plan + verdict ─────────────────────────────────

// Evenly-spaced capture points after launch so the smoke WALKS boot→router→screens rather than
// asserting first frame only (a non-blank splash hides the blank-game-screen + safe-area defects).
export function walkPlan({ frames = 4, waitSec = 16 } = {}) {
  const labels = ["boot", "router", "menu", "hud"];
  const n = Math.max(1, frames);
  const gapMs = Math.max(1000, Math.floor((waitSec * 1000) / n));
  return Array.from({ length: n }, (_, i) => ({
    index: i,
    label: labels[i] || `screen-${i + 1}`,
    delayMs: gapMs,
  }));
}

// Verdict over the walked frames. PASS requires >=1 analyzed frame, the FINAL settled frame showing
// content, AND at least one content frame overall — so a blank final game screen (the D4 defect) FAILS
// even when an earlier splash rendered fine.
export function walkVerdict(frames) {
  const analyzed = (frames || []).filter((f) => f && typeof f.isBlank === "boolean");
  if (!analyzed.length) {
    return { ok: false, blankFrameCheck: "fail", framesWalked: [], reason: "no frames analyzed" };
  }
  const last = analyzed[analyzed.length - 1];
  const anyContent = analyzed.some((f) => !f.isBlank);
  const ok = anyContent && !last.isBlank;
  return {
    ok,
    blankFrameCheck: ok ? "pass" : "fail",
    framesWalked: analyzed.map((f) => f.label),
    reason: ok
      ? "final settled frame shows content"
      : last.isBlank
        ? "final frame is blank/near-uniform. Look at the last screenshot yourself. If your game is " +
          "plainly visible in it and simply has little on screen, a person can lower the limit for " +
          'this app alone in .playdreams/config.json: launchSmoke.minEdgeDensity: { "<app ID>": ' +
          "<just below its edges score> } (0.015 when not set, 0.006 at the least). An error page " +
          'such as "Webpage not available" scores about 0.014, so never go lower without looking'
        : "no content frame observed",
  };
}

// ── pure: the representative-renderer perf pass (plan v2 §6) ──────────────────

// Assemble the two INDEPENDENT device sources from what this run captured. Source 1 is the
// in-engine probe (godot/device_perf_probe.gd) reporting through logcat; Source 2 is the OS-level
// dumpsys read. A build that does not carry the probe autoload yields NO engine sample, and that is
// UNVERIFIABLE — a launch-and-render smoke proves the build runs, never that it performs.
//
// The engine read is STRICT BY DEFAULT: without this launch's run id the payload is not read at all,
// so a stale buffer, another app's markers or a re-used dump cannot become this artifact's
// measurement. `requireRunId: false` exists for local debugging only and must never be passed from a
// gate path — the honest failure here is `unverifiable`, which is never promoted to a pass.
export function perfSources(
  logcatText,
  osPerf,
  { runId = null, requireRunId = true, window = null } = {},
) {
  const found = latestMarker(logcatText, "perf", {
    runId,
    requireRunId,
    window,
    expect: { probeSchemaVersion: PROBE_SCHEMA_VERSION },
  });
  return {
    engine: found.ok ? found.payload : null,
    os: osPerf ?? null,
    engineReason: found.ok ? null : found.reason,
  };
}

// ── pure: the evidence-channel check ───────────────────────────────────────────
// The probe channel is the ONLY thing that binds a perf/conformance payload to THIS launch: `am start`
// carries the run id in its extras, the `monkey` fallback cannot. It used to be recorded NON-critical,
// so a monkey-fallback launch — with nothing bound to it — still summarized as a passing smoke and was
// written into the release ledger as `launchSmoke.ok:true`. An evidence channel that cannot bind must
// FAIL LOUDLY, not downgrade: `critical` is now unconditionally true. Below API 24 the `--pid` narrowing
// is unavailable, which is recorded in the detail but does NOT unbind the channel (the run id still does).
export function probeChannelCheck({
  runIdInjected,
  runId,
  launchedPid = null,
  apiLevel = null,
} = {}) {
  const ok = !!runIdInjected;
  return {
    name: "probe channel bound to this launch",
    ok,
    critical: true,
    detail: ok
      ? `run id ${runId}${launchedPid ? `, pid ${launchedPid}` : ""}${apiLevel != null && apiLevel < 24 ? " (no --pid filter below API 24)" : ""}`
      : "no run id injected (monkey launch) — nothing binds the probe payload to this launch, so no " +
        "artifact-bound read can pass. Resolve the launcher activity (`--package <id>`) and re-run.",
  };
}

// ── pure: overall summary ──────────────────────────────────────────────────────
export function summarize(checks) {
  const failed = checks.filter((c) => c.critical && !c.ok);
  return { pass: failed.length === 0, failed };
}

// ── impure helpers (CLI only) ──────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "", error: r.error };
}

function adbPath(sdk) {
  return sdk
    ? path.join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")
    : "adb";
}

// Probe each ready serial and classify it (qemu flag + GLES renderer). Impure (adb); not unit-tested.
function classifyReady(adb, serials) {
  return serials.map((serial) => {
    const qemu = run(adb, ["-s", serial, "shell", "getprop", "ro.kernel.qemu"]).stdout.trim();
    const sf = run(adb, ["-s", serial, "shell", "dumpsys", "SurfaceFlinger"]).stdout;
    return classifyDevice({ serial, qemuProp: qemu, glRenderer: parseGlRenderer(sf) });
  });
}

/**
 * Pure: the blank-screen limits for one app. launchSmoke.minEdgeDensity is one number for every app, or
 * { "<app ID>": number }: an app that is not named keeps the default. Never under the lowest limit.
 */
export function smokeLimits(launchSmoke, pkg) {
  const set = launchSmoke?.minEdgeDensity;
  const own = set !== null && typeof set === "object";
  const wanted = own ? (Object.hasOwn(set, pkg) ? set[pkg] : undefined) : set;
  const edge = Number.isFinite(wanted) ? wanted : DEFAULT_MIN_EDGE_DENSITY;
  const colors = launchSmoke?.minColors;
  return {
    minColors: Number.isFinite(colors) ? colors : DEFAULT_MIN_COLORS,
    minEdgeDensity: Math.max(edge, LOWEST_MIN_EDGE_DENSITY),
  };
}

const readLimits = (root, pkg) =>
  smokeLimits(readJsonSafe(path.join(root, ".playdreams", "config.json"), {})?.launchSmoke, pkg);

function printSummary(checks) {
  const { pass, failed } = summarize(checks);
  console.log("");
  console.log(`[local-launch-smoke] ===== ${pass ? "PASS" : "FAIL"} =====`);
  for (const c of checks) {
    const mark = c.ok ? "[V]" : c.critical ? "[X]" : "[!]";
    console.log(`  ${mark} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  }
  if (!pass)
    console.log(`[local-launch-smoke] failing checks: ${failed.map((c) => c.name).join(", ")}`);
  return { pass };
}

async function main() {
  loadEnvOrExit(repoRoot);
  const gameRoot = resolveGameRoot(repoRoot);
  const {
    artifact,
    serial: wantSerial,
    pkg: wantPkg,
    bootAvd,
    frames,
    waitSec,
    keep,
    allowUninstall,
    perf: wantPerf,
    deviceClass,
  } = parseArgs(process.argv.slice(2), { gameRoot });

  console.log(`[local-launch-smoke] artifact ${artifact}`);
  if (!existsSync(artifact)) {
    console.error(`[local-launch-smoke] FAIL: artifact not found: ${artifact}`);
    process.exit(1);
  }

  const tools = resolveAndroid(process.env);
  const adb = adbPath(tools.sdk);
  const bt = await resolveBundletool(process.env, { log: (m) => console.error(m) });
  if (!bt.ok) {
    console.error(`[local-launch-smoke] UNVERIFIABLE: bundletool ${bt.reason} — ${bt.message}`);
    process.exit(2);
  }

  // ── device selection (detect-and-prefer; reject software-GL; else UNVERIFIABLE) ──
  let ready = pickReadyDevices(run(adb, ["devices"]).stdout, wantSerial);
  if (!ready.length && bootAvd) {
    // Boot the named AVD with a HARDWARE GPU (`-gpu host`) — NEVER swiftshader (a rejected Tier-1 env).
    console.log(`[local-launch-smoke] no ready device — booting AVD "${bootAvd}" with -gpu host…`);
    const emulatorBin = tools.sdk
      ? path.join(tools.sdk, "emulator", process.platform === "win32" ? "emulator.exe" : "emulator")
      : "emulator";
    const child = spawn(
      emulatorBin,
      [
        "-avd",
        bootAvd,
        "-no-window",
        "-no-audio",
        "-no-boot-anim",
        "-gpu",
        "host",
        "-no-snapshot",
        "-no-metrics",
      ],
      { detached: true, stdio: "ignore", env: { ...process.env, ANDROID_SDK_ROOT: tools.sdk } },
    );
    child.unref();
    run(adb, ["wait-for-device"], { timeout: timeLimits().startMs });
    const deadline = Date.now() + timeLimits().startMs;
    while (Date.now() < deadline) {
      if (run(adb, ["shell", "getprop", "sys.boot_completed"]).stdout.trim() === "1") break;
      await sleep(3000);
    }
    ready = pickReadyDevices(run(adb, ["devices"]).stdout, wantSerial);
  }
  const sel = chooseBestDevice(classifyReady(adb, ready), { requested: wantSerial });
  if (!sel.ok) {
    console.error(`[local-launch-smoke] UNVERIFIABLE (status never 'pass'): ${sel.reason}`);
    console.error(
      "[local-launch-smoke] Attach a physical device over adb (preferred), or boot an AVD with " +
        "`-gpu host` (--boot-avd <name>). A software-GL emulator is never accepted.",
    );
    process.exit(2);
  }
  const { serial, deviceType } = sel.chosen;
  const A = (args, opts) => run(adb, ["-s", serial, ...args], opts);
  console.log(`[local-launch-smoke] device ${serial} (${deviceType}) — ${sel.chosen.reason}`);

  const outDir = path.join(repoRoot, "dev", "launch-smoke");
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const artifactHash = sha256File(artifact);
  const apks = apksPathFor(outDir, artifactHash);
  const logcatPath = path.join(outDir, `logcat-${stamp}.txt`);
  const shotPath = path.join(outDir, `launch-${stamp}.png`);

  const checks = [];
  const add = (name, ok, critical, detail = "") =>
    checks.push({ name, ok: !!ok, critical, detail });

  // ── package name (explicit --package, else read from the AAB base manifest) ──
  let pkg = wantPkg;
  let versionCode = null;
  const manifest = runBundletool(["dump", "manifest", "--bundle", artifact], {
    jar: bt.jarPath,
    javaPath: bt.javaPath,
  });
  if (manifest.code === 0) {
    if (!pkg) pkg = parsePackageName(manifest.stdout);
    versionCode = parseVersionCode(manifest.stdout);
  }
  if (!pkg) {
    console.error("[local-launch-smoke] FAIL: could not resolve package id (pass --package <id>).");
    process.exit(1);
  }
  console.log(`[local-launch-smoke] package ${pkg}${versionCode ? ` (vc ${versionCode})` : ""}`);

  // ── 1. bundletool build-apks (device-matched) — HONESTY: bundletool debug-signs when no signing
  // info is supplied, so this install is NOT byte-identical to Play App Signing. ──
  console.log(`[local-launch-smoke] build-apks → ${apks}`);
  const build = runBundletool(buildApksArgs({ aab: artifact, apks, serial, adbPath: adb }), {
    jar: bt.jarPath,
    javaPath: bt.javaPath,
  });
  const builtOk = build.code === 0 && existsSync(apks);
  add(
    "bundletool build-apks",
    builtOk,
    true,
    builtOk ? path.basename(apks) : build.stderr.trim().split(/\r?\n/).slice(-2).join(" | "),
  );
  if (!builtOk) {
    console.error(`[local-launch-smoke] build-apks failed:\n${build.stderr || build.stdout}`);
    printSummary(checks);
    process.exit(1);
  }

  // ── 2. bundletool install-apks (retry only with consent for the selected device) ──
  console.log("[local-launch-smoke] install-apks");
  const install = installWithRetry({
    deviceType,
    allowUninstall,
    install: () =>
      runBundletool(installApksArgs({ apks, serial, adbPath: adb }), {
        jar: bt.jarPath,
        javaPath: bt.javaPath,
      }),
    uninstall: () => {
      console.log(
        "[local-launch-smoke] signature mismatch — uninstalling prior install and retrying",
      );
      A(["uninstall", pkg]);
    },
  });
  const pmPath = A(["shell", "pm", "path", pkg]).stdout.trim();
  const installedOk = install.code === 0 && /package:/.test(pmPath);
  add(
    "install-apks",
    installedOk,
    true,
    installedOk
      ? pmPath.split(/\r?\n/)[0]
      : install.stderr.trim().split(/\r?\n/).slice(-2).join(" | "),
  );
  if (!installedOk) {
    console.error(`[local-launch-smoke] install failed:\n${install.stderr || install.stdout}`);
    printSummary(checks);
    process.exit(1);
  }

  // Resolve the launcher activity (for logging / am-start fallback).
  const resolved = A([
    "shell",
    "cmd",
    "package",
    "resolve-activity",
    "--brief",
    "-c",
    "android.intent.category.LAUNCHER",
    pkg,
  ]).stdout.trim();
  const launchActivity = (resolved.split(/\r?\n/).pop() || "").trim();

  // Suppress the Android immersive-mode "Got it" overlay — SYSTEM chrome (teal band + text) that would
  // otherwise pollute a screenshot and MASK a blank game surface.
  A(["shell", "settings", "put", "secure", "immersive_mode_confirmations", "confirmed"]);

  // ── 3. launch (clear the crash+main+system logcat first so the dump is isolated to THIS launch) ──
  // Clearing reduces stale data; it is NOT authentication. What binds the probe output to THIS
  // launch is the run id below plus the pid filter — and even those are stale-evidence detection,
  // not attestation (probe-markers.mjs' header says exactly why no stronger claim is available).
  const runId = newRunId();
  const apiLevel = parseApiLevel(A(["shell", "getprop", "ro.build.version.sdk"]).stdout);
  A(["logcat", "-b", "crash,main,system", "-c"]);
  A(["shell", "am", "force-stop", pkg]);
  const launchStartedAtMs = Date.now();
  // `am start` FIRST: it is the only launch path that can carry the run-id extras. `monkey` is the
  // fallback and cannot, so a monkey launch leaves the probe unbound and the perf gate unverifiable.
  const intent = launchIntentArgs({ pkg, activity: launchActivity, runId });
  let runIdInjected = false;
  let launchOk = false;
  if (intent) {
    console.log(`[local-launch-smoke] launch via am start (run id ${runId})`);
    const st = A(intent);
    launchOk = st.code === 0 && !/Error/.test(st.stderr);
    runIdInjected = launchOk;
  }
  if (!launchOk) {
    console.log("[local-launch-smoke] launch via monkey (no run id can be injected this way)");
    const launch = A(["shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"]);
    launchOk = launch.code === 0 && !/No activities found/.test(launch.stdout + launch.stderr);
  }
  add("launch intent accepted", launchOk, true, launchActivity || "(unresolved)");
  // The pid of the process we just started. Recorded now, before the walk, so the log read below can
  // be narrowed to it — a later `pidof` could name a RESTARTED process.
  await sleep(1500);
  const launchedPid = parsePid(A(["shell", "pidof", pkg]).stdout);
  const probeCheck = probeChannelCheck({ runIdInjected, runId, launchedPid, apiLevel });
  add(probeCheck.name, probeCheck.ok, probeCheck.critical, probeCheck.detail);

  // ── 4. WALK the flow, capturing MULTIPLE frames (a non-blank splash hides D4/D5) ──
  const thresholds = readLimits(repoRoot, pkg);
  if (thresholds.minEdgeDensity !== DEFAULT_MIN_EDGE_DENSITY)
    console.log(
      `[local-launch-smoke] blank-screen limit for ${pkg}: ${thresholds.minEdgeDensity} (normally ${DEFAULT_MIN_EDGE_DENSITY})`,
    );
  const plan = walkPlan({ frames, waitSec });
  console.log(`[local-launch-smoke] walking ${plan.length} frames over ~${waitSec}s…`);
  const walked = [];
  let lastGoodBuffer = null;
  for (const stepInfo of plan) {
    await sleep(stepInfo.delayMs);
    const cap = captureAndAnalyze(adb, serial, thresholds);
    if (cap.ok) {
      walked.push({ label: stepInfo.label, ...cap.analysis });
      lastGoodBuffer = cap.buffer;
      console.log(
        `  · ${stepInfo.label}: colors=${cap.analysis.uniqueColors} edges=${cap.analysis.edgeDensity} stddev=${cap.analysis.stddev} → ${cap.analysis.isBlank ? "BLANK" : "content"}`,
      );
    } else {
      walked.push({ label: stepInfo.label, isBlank: true, error: cap.error });
      console.log(`  · ${stepInfo.label}: capture failed — ${cap.error}`);
    }
    // Light generic nudge after the first frame to help advance a tap-to-start / dismiss a splash.
    if (stepInfo.index === 0) A(["shell", "input", "tap", "540", "1200"]);
  }

  // A big game may still be loading: a blank screen is judged only when it stays blank.
  await waitForContent({
    walked,
    alive: () => !!A(["shell", "pidof", pkg]).stdout.trim(),
    look: () => {
      const cap = captureAndAnalyze(adb, serial, thresholds);
      if (cap.ok) lastGoodBuffer = cap.buffer;
      return cap.ok ? cap.analysis : null;
    },
    limitMs: timeLimits().startMs - (Date.now() - launchStartedAtMs),
    say: (line) => console.log(`[local-launch-smoke] ${line}`),
  });

  const pid = A(["shell", "pidof", pkg]).stdout.trim();
  add(
    "app process alive",
    !!pid,
    true,
    pid ? `pid ${pid}` : "not running (crashed or never started)",
  );
  if (launchedPid && parsePid(pid) && parsePid(pid) !== launchedPid)
    add(
      "same process throughout the walk",
      false,
      false,
      `launched pid ${launchedPid} but pid ${parsePid(pid)} is alive now — the app restarted mid-walk`,
    );

  // Two reads, on purpose. The WHOLE buffer for crash/defect scanning (a death can be logged by a
  // process other than ours), and a PID-NARROWED read for the probe payload, so another app's
  // markers are not even visible to the parser. Below API 24 `--pid` does not exist and the probe
  // read falls back to the whole buffer — recorded, not silently equated.
  const logcatText = A(["logcat", "-b", "crash,main,system", "-d", "-v", "threadtime"]).stdout;
  const pidFiltered = !!launchedPid && apiLevel != null && apiLevel >= 24;
  const probeLog = pidFiltered
    ? A(logcatDumpArgs({ pid: launchedPid, apiLevel })).stdout
    : logcatText;
  writeFileSync(logcatPath, logcatText);
  const crash = scanCrash(logcatText, pkg);
  add(
    "no crash in logcat",
    !crash.crashed,
    true,
    crash.crashed
      ? [...crash.fatalException, ...crash.unsatisfiedLink]
          .slice(0, 2)
          .map((l) => l.trim())
          .join(" || ")
      : "clean (no FATAL EXCEPTION / AndroidRuntime / UnsatisfiedLinkError)",
  );

  const defects = scanDefectSignatures(logcatText);
  const defectNames = Object.keys(defects);
  add(
    "no known defect signatures",
    defectNames.length === 0,
    false,
    defectNames.length ? defectNames.join(", ") : "none",
  );

  // ── 5. render verdict over the walked frames + save the settled-frame evidence ──
  const verdict = walkVerdict(walked);
  let shotOk = false;
  let screenshotHash;
  if (lastGoodBuffer) {
    writeFileSync(shotPath, lastGoodBuffer);
    shotOk = existsSync(shotPath);
    if (shotOk) screenshotHash = sha256File(shotPath);
  }
  add("screenshot captured", shotOk, true, shotOk ? shotPath : "no frame captured");
  add(
    "renders game content across the walk (not blank)",
    verdict.ok,
    true,
    `${verdict.reason} · frames=[${verdict.framesWalked.join(",")}]`,
  );

  // ── 6. GATE 2 — representative-renderer performance (opt-in: --perf) ──
  // Deliberately AFTER the walk, so the app has been driven; deliberately BEFORE force-stop, so the
  // dumpsys reads still see a live process. A verdict of `unverifiable` exits 2 and is never
  // promoted to a pass — that is the whole contract of this gate.
  let perfResult = null;
  if (wantPerf) {
    console.log(`[local-launch-smoke] perf pass (device class: ${deviceClass})`);
    const os = collectOsPerf({ pkg, serial, adb });
    // Bound to THIS launch: the run id we injected, and a window from the launch to now. A build
    // that never received the run id, or a payload from an earlier run, yields no engine sample —
    // and no engine sample is `unverifiable`, never a pass.
    const { engine, engineReason } = perfSources(probeLog, os, {
      runId: runIdInjected ? runId : null,
      requireRunId: true,
      window: { startMs: launchStartedAtMs, endMs: Date.now() },
    });
    perfResult = devicePerfVerdict({
      engine,
      os,
      deviceClass,
      device: { ok: true, serial, deviceType, reason: sel.chosen.reason },
    });
    if (engineReason) perfResult.reason = `${perfResult.reason ?? ""} (${engineReason})`.trim();
    console.log(
      `[local-launch-smoke] perf ${perfResult.status.toUpperCase()}` +
        (perfResult.reason ? ` — ${perfResult.reason}` : "") +
        (perfResult.breaches?.length
          ? ` — breaches: ${perfResult.breaches.map((b) => `${b.metric}=${b.value} vs ${b.budget}`).join(", ")}`
          : ""),
    );
    try {
      recordDevicePerf({
        artifactHash,
        status: perfResult.status,
        deviceClass,
        // The exact budgets this verdict was measured against. release-policy compares it with the
        // frozen contract, so a budget loosened afterwards cannot resurrect this pass.
        budgetDigest: perfResult.budgetDigest,
        metrics: perfResult.metrics,
        breaches: perfResult.breaches,
        confidence: perfResult.confidence,
        corroboration: perfResult.corroboration,
        renderer: perfResult.renderer,
        reason: perfResult.reason,
        deviceSerial: serial,
        deviceType,
        runId: runIdInjected ? runId : null,
      });
    } catch (e) {
      console.error(
        `[local-launch-smoke] WARN: could not record perf verdict: ${String(e?.message || e)}`,
      );
    }
    add(
      `device perf (${deviceClass})`,
      perfResult.status === "pass",
      perfResult.status === "fail",
      perfResult.status,
    );
  }

  if (!keep) A(["shell", "am", "force-stop", pkg]);

  const { pass } = summarize(checks);
  const launchSmokeOk = pass && verdict.ok;

  // ── record the Tier-1 result into release-verify.json (the store gate consumes it) ──
  try {
    recordLaunchSmoke({
      artifactHash,
      ok: launchSmokeOk,
      blankFrameCheck: verdict.blankFrameCheck,
      framesWalked: verdict.framesWalked,
      limits: thresholds,
      screenshotHash,
      screenshotPath: shotOk ? shotPath : undefined,
      logcatRef: logcatPath,
      deviceSerial: serial,
      deviceType,
      installSource: "adb",
    });
    console.log(`[local-launch-smoke] recorded Tier-1 result for ${artifactHash}`);
  } catch (e) {
    console.error(
      `[local-launch-smoke] WARN: could not record release-verify entry: ${String(e?.message || e)}`,
    );
  }

  console.log("");
  console.log(
    "[local-launch-smoke] NOTE: bundletool may DEBUG-SIGN generated APKs — a local install is",
  );
  console.log(
    "[local-launch-smoke] NOT byte-identical to Play App Signing. Signing-identity proof comes",
  );
  console.log("[local-launch-smoke] only from a Play-served install (Tier 1.5 / 2 / 3).");
  console.log(`[local-launch-smoke] logcat:     ${logcatPath}`);
  if (shotOk) console.log(`[local-launch-smoke] screenshot: ${shotPath}`);
  printSummary(checks);
  // A requested perf pass that could not measure is UNVERIFIABLE (exit 2), distinct from both a
  // launch failure (1) and a pass (0). It never resolves to 0.
  if (perfResult && perfResult.status === "unverifiable") process.exit(2);
  process.exit(launchSmokeOk && (!perfResult || perfResult.status === "pass") ? 0 : 1);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((e) => {
    console.error(`[local-launch-smoke] ${e?.stack ? e.stack : e}`);
    process.exit(1);
  });
}
