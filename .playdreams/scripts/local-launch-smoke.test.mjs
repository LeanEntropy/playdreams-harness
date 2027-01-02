import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeFrame } from "./android-frame-check.mjs";
import { DEFAULT_DEVICE_CLASS, devicePerfVerdict } from "./device-perf-verdict.mjs";
import {
  apksPathFor,
  buildApksArgs,
  chooseBestDevice,
  classifyDevice,
  installApksArgs,
  installRetryPlan,
  installWithRetry,
  isSignatureMismatch,
  launchIntentArgs,
  logcatDumpArgs,
  parseApiLevel,
  parseArgs,
  parseGlRenderer,
  parsePackageName,
  parsePid,
  parseVersionCode,
  perfSources,
  pickReadyDevices,
  probeChannelCheck,
  scanCrash,
  smokeLimits,
  summarize,
  walkPlan,
  walkVerdict,
} from "./local-launch-smoke.mjs";
import { encodeMarkerLines, PROBE_SCHEMA_VERSION } from "./probe-markers.mjs";

const norm = (p) => String(p).replaceAll("\\", "/");

// ── device selection: parse, classify, choose ──────────────────────────────────

test("pickReadyDevices keeps only state=device rows, honoring a requested serial", () => {
  const out = [
    "List of devices attached",
    "emulator-5554\tdevice",
    "R58NABCDEF\tdevice",
    "0123456789\toffline",
    "9876543210\tunauthorized",
    "",
  ].join("\n");
  assert.deepEqual(pickReadyDevices(out), ["emulator-5554", "R58NABCDEF"]);
  // offline/unauthorized are never ready.
  assert.deepEqual(pickReadyDevices(out, "0123456789"), []);
  // requested + ready → kept.
  assert.deepEqual(pickReadyDevices(out, "R58NABCDEF"), ["R58NABCDEF"]);
});

test("parseGlRenderer extracts the GLES line tail (or empty)", () => {
  const sf =
    "…\n  GLES: Google (Google), Android Emulator OpenGL ES Translator (Google SwiftShader), OpenGL ES 3.0\n…";
  assert.match(parseGlRenderer(sf), /SwiftShader/);
  assert.equal(parseGlRenderer("no gles line here"), "");
});

test("classifyDevice: physical is valid+faithful (no qemu, non-emulator serial)", () => {
  const c = classifyDevice({ serial: "R58NABCDEF", qemuProp: "", glRenderer: "Adreno (TM) 640" });
  assert.equal(c.valid, true);
  assert.equal(c.deviceType, "physical");
});

test("classifyDevice: a software-GL emulator is REJECTED (false-fails AND false-passes)", () => {
  const c = classifyDevice({
    serial: "emulator-5554",
    qemuProp: "1",
    glRenderer: "Android Emulator OpenGL ES Translator (Google SwiftShader)",
  });
  assert.equal(c.valid, false);
  assert.equal(c.deviceType, "avd-software-gl");
  assert.match(c.reason, /software-GL/);
});

test("classifyDevice: an emulator on a hardware GPU (-gpu host) is valid avd-gpu-host", () => {
  const c = classifyDevice({
    serial: "emulator-5554",
    qemuProp: "1",
    glRenderer: "NVIDIA GeForce RTX 4070",
  });
  assert.equal(c.valid, true);
  assert.equal(c.deviceType, "avd-gpu-host");
});

test("classifyDevice: an emulator with no confirmable GPU is not accepted (fail-closed)", () => {
  const c = classifyDevice({ serial: "emulator-5554", qemuProp: "1", glRenderer: "" });
  assert.equal(c.valid, false);
  assert.equal(c.deviceType, "avd-unknown-gl");
});

test("chooseBestDevice: prefers a physical over a valid AVD", () => {
  const chosen = chooseBestDevice([
    { serial: "emulator-5554", deviceType: "avd-gpu-host", valid: true, reason: "hw gpu" },
    { serial: "R58NABCDEF", deviceType: "physical", valid: true, reason: "phys" },
  ]);
  assert.equal(chosen.ok, true);
  assert.equal(chosen.chosen.deviceType, "physical");
});

test("chooseBestDevice: falls back to a valid AVD when no physical is present", () => {
  const chosen = chooseBestDevice([
    { serial: "emulator-5554", deviceType: "avd-gpu-host", valid: true, reason: "hw gpu" },
  ]);
  assert.equal(chosen.ok, true);
  assert.equal(chosen.chosen.deviceType, "avd-gpu-host");
});

test("chooseBestDevice: only a software-GL emulator present → UNVERIFIABLE (never pass)", () => {
  const chosen = chooseBestDevice([
    {
      serial: "emulator-5554",
      deviceType: "avd-software-gl",
      valid: false,
      reason: "software-GL rejected",
    },
  ]);
  assert.equal(chosen.ok, false);
  assert.equal(chosen.status, "unverifiable");
  assert.notEqual(chosen.status, "pass");
});

test("chooseBestDevice: no device at all → UNVERIFIABLE", () => {
  const chosen = chooseBestDevice([]);
  assert.equal(chosen.ok, false);
  assert.equal(chosen.status, "unverifiable");
  assert.match(chosen.reason, /no device/);
});

test("chooseBestDevice: a requested serial that is software-GL is rejected as unverifiable", () => {
  const list = [
    {
      serial: "emulator-5554",
      deviceType: "avd-software-gl",
      valid: false,
      reason: "software-GL rejected",
    },
    { serial: "R58NABCDEF", deviceType: "physical", valid: true, reason: "phys" },
  ];
  const chosen = chooseBestDevice(list, { requested: "emulator-5554" });
  assert.equal(chosen.ok, false);
  assert.equal(chosen.status, "unverifiable");
});

// ── bundletool command building ─────────────────────────────────────────────────

test("buildApksArgs is device-matched, isolated output, overwrite, with the resolved adb", () => {
  const args = buildApksArgs({
    aab: "C:/g/.export/android/release.aab",
    apks: "C:/g/dev/launch-smoke/launch-abc123.apks",
    serial: "emulator-5554",
    adbPath: "C:/sdk/platform-tools/adb.exe",
  });
  assert.deepEqual(args, [
    "build-apks",
    "--bundle=C:/g/.export/android/release.aab",
    "--output=C:/g/dev/launch-smoke/launch-abc123.apks",
    "--connected-device",
    "--device-id=emulator-5554",
    "--adb=C:/sdk/platform-tools/adb.exe",
    "--overwrite",
  ]);
});

test("buildApksArgs omits --adb when none resolved", () => {
  const args = buildApksArgs({ aab: "a.aab", apks: "o.apks", serial: "s" });
  assert.equal(args.includes("--adb="), false);
  assert.ok(!args.some((a) => a.startsWith("--adb")));
});

test("installApksArgs targets the isolated apks on the chosen device", () => {
  assert.deepEqual(installApksArgs({ apks: "o.apks", serial: "s", adbPath: "adb" }), [
    "install-apks",
    "--apks=o.apks",
    "--device-id=s",
    "--adb=adb",
  ]);
});

test("apksPathFor isolates output per artifact hash (strips the sha256: prefix)", () => {
  const a = apksPathFor("/out", "sha256:deadbeefcafef00d1122334455667788");
  const b = apksPathFor("/out", "sha256:0000000011112222333344445555666677");
  assert.match(norm(a), /launch-deadbeefcafef00d\.apks$/);
  assert.notEqual(a, b, "different artifacts get different apks paths");
});

test("isSignatureMismatch flags the reinstall-triggering install errors", () => {
  assert.equal(isSignatureMismatch("Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: ...]"), true);
  assert.equal(isSignatureMismatch("signatures do not match previously installed version"), true);
  assert.equal(isSignatureMismatch("INSTALL_FAILED_VERSION_DOWNGRADE"), true);
  assert.equal(isSignatureMismatch("Installed 1 apk successfully"), false);
});

test("signature mismatch requires consent for the selected device", () => {
  for (const [deviceType, allowUninstall, expected] of [
    ["physical", false, false],
    ["avd-gpu-host", false, false],
    ["avd-gpu-host", "emulator", true],
    ["avd-gpu-host", "physical", true],
    ["physical", "emulator", false],
    ["physical", "physical", true],
    ["unknown", "physical", false],
    ["physical", true, false],
  ]) {
    assert.deepEqual(
      installRetryPlan({ deviceType, allowUninstall, mismatch: true }),
      { uninstall: expected, verdict: expected ? "retry" : "fail" },
      `${deviceType}, consent=${allowUninstall}`,
    );
    assert.deepEqual(installRetryPlan({ deviceType, allowUninstall, mismatch: false }), {
      uninstall: false,
      verdict: "fail",
    });
  }
});

test("only the exact uninstall flags grant consent", () => {
  assert.equal(parseArgs([]).allowUninstall, false);
  assert.equal(parseArgs(["--allow-uninstall"]).allowUninstall, "emulator");
  assert.equal(parseArgs(["--allow-uninstall=physical"]).allowUninstall, "physical");
  assert.equal(parseArgs(["--allow-uninstall=yes"]).allowUninstall, false);
});

test("a denied mismatch fails without uninstall or retry and names the user's override", () => {
  for (const [serial, argv, flag] of [
    ["R58NABCDEF", [], "--allow-uninstall=physical"],
    ["R58NABCDEF", ["--allow-uninstall"], "--allow-uninstall=physical"],
    ["emulator-5554", [], "--allow-uninstall"],
  ]) {
    const calls = [];
    const result = installWithRetry({
      ...classifyDevice({ serial, glRenderer: "NVIDIA" }),
      allowUninstall: parseArgs(argv).allowUninstall,
      install: () => {
        calls.push("install");
        return { code: 1, stderr: "", stdout: "INSTALL_FAILED_UPDATE_INCOMPATIBLE" };
      },
      uninstall: () => calls.push("uninstall"),
    });
    assert.deepEqual(calls, ["install"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /user/i);
    assert.match(result.stderr, /data/i);
    assert.equal(result.stderr.match(/--allow-uninstall(?:=\w+)?/)?.[0], flag);
    assert.match(result.stderr, /INSTALL_FAILED_UPDATE_INCOMPATIBLE/);
  }
});

test("physical consent retries once and only after a failed mismatched install", () => {
  for (const [code, stderr, retry] of [
    [1, "signatures do not match", true],
    [0, "signatures do not match", false],
    [1, "out of space", false],
  ]) {
    const calls = [];
    const result = installWithRetry({
      deviceType: "physical",
      allowUninstall: parseArgs(["--allow-uninstall=physical"]).allowUninstall,
      install: () => {
        calls.push("install");
        return { code, stderr, stdout: "" };
      },
      uninstall: () => calls.push("uninstall"),
    });
    assert.deepEqual(calls, retry ? ["install", "uninstall", "install"] : ["install"]);
    assert.equal(result.code, code);
  }
});

// ── manifest parsing ─────────────────────────────────────────────────────────────

test("parsePackageName + parseVersionCode read the AAB base manifest", () => {
  const xml =
    '<manifest xmlns:android="…" package="com.example.game" android:versionCode="42" android:versionName="1.4">';
  assert.equal(parsePackageName(xml), "com.example.game");
  assert.equal(parseVersionCode(xml), 42);
  assert.equal(parsePackageName("no package attr"), null);
  assert.equal(parseVersionCode("no version attr"), null);
});

// ── crash scan ────────────────────────────────────────────────────────────────

test("scanCrash flags FATAL EXCEPTION / UnsatisfiedLinkError, clean otherwise", () => {
  assert.equal(scanCrash("I/ok just fine\nD/render frame drawn", "com.x.y").crashed, false);
  assert.equal(
    scanCrash("E/AndroidRuntime FATAL EXCEPTION: main\n  at com.x.y.Boot", "com.x.y").crashed,
    true,
  );
  assert.equal(scanCrash("java.lang.UnsatisfiedLinkError: libgodot.so", "com.x.y").crashed, true);
});

// ── walk plan + verdict ─────────────────────────────────────────────────────────

test("walkPlan spaces N frames across the wait window with stage labels", () => {
  const plan = walkPlan({ frames: 4, waitSec: 16 });
  assert.equal(plan.length, 4);
  assert.deepEqual(
    plan.map((p) => p.label),
    ["boot", "router", "menu", "hud"],
  );
  assert.ok(plan.every((p) => p.delayMs >= 1000));
  // Beyond the named stages, labels keep going.
  assert.equal(walkPlan({ frames: 6, waitSec: 12 })[4].label, "screen-5");
});

test("walkVerdict PASSES when the final settled frame shows content", () => {
  const v = walkVerdict([
    { label: "boot", isBlank: true }, // a solid splash is fine…
    { label: "router", isBlank: false },
    { label: "menu", isBlank: false }, // …as long as the settled screen renders
  ]);
  assert.equal(v.ok, true);
  assert.equal(v.blankFrameCheck, "pass");
  assert.deepEqual(v.framesWalked, ["boot", "router", "menu"]);
});

test("walkVerdict FAILS when the final frame is blank even if an earlier splash rendered (D4)", () => {
  const v = walkVerdict([
    { label: "boot", isBlank: false }, // non-blank splash hides the defect on a first-frame check
    { label: "menu", isBlank: true }, // the real game screen is blank → FAIL
  ]);
  assert.equal(v.ok, false);
  assert.equal(v.blankFrameCheck, "fail");
  assert.match(v.reason, /final frame is blank/);
  // A sparse game can fail too. The way out is a person's look, never a lower limit for everybody.
  assert.match(
    v.reason,
    /Look at the last screenshot.*this app alone.*launchSmoke\.minEdgeDensity.*0\.015/s,
  );
});

test("walkVerdict FAILS closed when nothing was analyzed", () => {
  const v = walkVerdict([]);
  assert.equal(v.ok, false);
  assert.equal(v.blankFrameCheck, "fail");
});

// ── arg parsing ──────────────────────────────────────────────────────────────────

test("parseArgs defaults the artifact under the game dir and parses flags", () => {
  const d = parseArgs([], { gameRoot: "C:/g" });
  assert.match(norm(d.artifact), /C:\/g\/\.export\/android\/release\.aab$/);
  assert.equal(d.frames, 4);
  assert.equal(d.waitSec, 16);

  const p = parseArgs(
    [
      "--serial",
      "emulator-5554",
      "--package",
      "com.x.y",
      "--frames",
      "6",
      "--wait",
      "20",
      "--keep",
    ],
    { gameRoot: "C:/g" },
  );
  assert.equal(p.serial, "emulator-5554");
  assert.equal(p.pkg, "com.x.y");
  assert.equal(p.frames, 6);
  assert.equal(p.waitSec, 20);
  assert.equal(p.keep, true);
});

// ── Gate 2 wiring: the representative-renderer perf pass (plan v2 §6) ─────────

test("--perf is opt-in and carries the declared device class", () => {
  const off = parseArgs([], { gameRoot: "C:/g" });
  assert.equal(off.perf, false, "a launch smoke never silently becomes a perf gate");
  assert.equal(off.deviceClass, DEFAULT_DEVICE_CLASS);
  const on = parseArgs(["--perf", "--device-class", "midrange-android-3yr"], { gameRoot: "C:/g" });
  assert.equal(on.perf, true);
  assert.equal(on.deviceClass, "midrange-android-3yr");
});

const RUN = "77aa88bb99cc00dd11ee22ff";
const enginePayload = (over = {}) => ({
  runId: RUN,
  package: "com.example.game",
  version: "1.4.0",
  probeSchemaVersion: PROBE_SCHEMA_VERSION,
  scenarioSetSha: "0123456789abcdef",
  launchedAtMs: Date.now(),
  source: "engine",
  rendererName: "android/gl_compatibility/Adreno",
  fps: { p50: 58 },
  ...over,
});

test("perfSources reads the in-engine probe out of logcat alongside the OS read", () => {
  const engine = enginePayload();
  const log = ["I godot : boot", ...encodeMarkerLines("perf", engine, { runId: RUN }), "done"].join(
    "\n",
  );
  const s = perfSources(log, { source: "os" }, { runId: RUN });
  assert.deepEqual(s.engine, engine);
  assert.equal(s.os.source, "os");
  assert.equal(s.engineReason, null);
});

test("a build with no perf probe yields NO engine sample and a stated reason", () => {
  const s = perfSources("I godot : boot\nI godot : done", { source: "os" }, { runId: RUN });
  assert.equal(s.engine, null);
  assert.match(s.engineReason, /no complete perf payload/);
});

test("BYPASS BLOCKED — perfSources ignores a payload that is not bound to THIS launch", () => {
  const stale = [
    "stale",
    ...encodeMarkerLines("perf", enginePayload({ runId: "ffff0000ffff0000" }), {
      runId: "ffff0000ffff0000",
    }),
  ].join("\n");
  const s = perfSources(stale, { source: "os" }, { runId: RUN });
  assert.equal(
    s.engine,
    null,
    "a previous launch's sample must not become this artifact's evidence",
  );
  // …and it cannot be laundered into a pass by the verdict layer either.
  assert.equal(
    devicePerfVerdict({ ...s, device: { ok: true, serial: "S1" } }).status,
    "unverifiable",
  );
});

test("BYPASS BLOCKED — perfSources refuses to read anything when no run id was injected", () => {
  const log = encodeMarkerLines("perf", enginePayload(), { runId: RUN }).join("\n");
  // The monkey-launch path passes runId: null. Strict by default → nothing is read.
  assert.equal(perfSources(log, { source: "os" }).engine, null);
  assert.match(perfSources(log, { source: "os" }).engineReason, /REQUIRES a run id/);
});

test("BYPASS BLOCKED — a payload printed outside the launch window is not this run's sample", () => {
  const t0 = Date.now();
  const old = enginePayload({ launchedAtMs: t0 - 7 * 24 * 3600 * 1000 });
  const log = encodeMarkerLines("perf", old, { runId: RUN }).join("\n");
  const s = perfSources(
    log,
    { source: "os" },
    { runId: RUN, window: { startMs: t0, endMs: t0 + 5000 } },
  );
  assert.equal(s.engine, null);
  assert.match(s.engineReason, /outside the launch window/);
});

// ── binding the read to the process we launched ───────────────────────────────

test("launchIntentArgs carries the run id into the activity (monkey cannot)", () => {
  const args = launchIntentArgs({ pkg: "com.x.y", activity: "com.x.y/.Main", runId: RUN });
  assert.deepEqual(args.slice(0, 5), ["shell", "am", "start", "-n", "com.x.y/.Main"]);
  assert.ok(args.includes("command_line_params"));
  assert.equal(args.filter((a) => a === `--pd-run-id=${RUN}`).length, 2);
  // No resolvable component → no intent path at all (the caller falls back to monkey, unbound).
  assert.equal(launchIntentArgs({ pkg: "com.x.y", activity: ".Main", runId: RUN }), null);
  assert.equal(launchIntentArgs({ pkg: "com.x.y", activity: "", runId: RUN }), null);
});

test("logcatDumpArgs narrows the probe read to the launched pid where the device supports it", () => {
  assert.ok(logcatDumpArgs({ pid: 4321, apiLevel: 34 }).includes("--pid=4321"));
  // Below API 24 the flag does not exist — the read widens rather than failing, and the caller
  // records that it was not process-bound.
  assert.ok(!logcatDumpArgs({ pid: 4321, apiLevel: 21 }).some((a) => a.startsWith("--pid")));
  assert.ok(!logcatDumpArgs({}).some((a) => a.startsWith("--pid")));
});

test("parsePid takes the launched process, parseApiLevel refuses garbage", () => {
  assert.equal(parsePid("4321\n"), 4321);
  assert.equal(parsePid("4321 9999"), 4321, "a restarted/second process never replaces the first");
  assert.equal(parsePid(""), null);
  assert.equal(parseApiLevel("34\n"), 34);
  assert.equal(parseApiLevel("not a number"), null);
});

test("a build with no perf probe cannot pass the perf gate, however healthy the OS read looks", () => {
  const { engine, os } = {
    ...perfSources("nothing", { source: "os", present: { presentedFps: 60 } }),
  };
  const v = devicePerfVerdict({ engine, os, device: { ok: true, serial: "S1" } });
  assert.equal(v.status, "unverifiable");
  assert.notEqual(v.status, "pass");
});

test("chooseBestDevice's no-device verdict is the same UNVERIFIABLE the perf gate consumes", () => {
  const sel = chooseBestDevice([]);
  assert.equal(sel.status, "unverifiable");
  const v = devicePerfVerdict({
    engine: { rendererName: "android/gl_compatibility/Adreno", fps: { p50: 60 } },
    device: { ok: sel.ok, reason: sel.reason },
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /no device\/emulator attached/);
});

// ── the probe channel is a REQUIRED check (I077) ─────────────────────────────
// It used to be recorded non-critical, so a `monkey` fallback launch — which cannot carry the run id —
// left the evidence channel unbound and the smoke still summarized as PASS, which is then what got
// written into the release ledger. An evidence channel that cannot bind must fail loudly.

test("probeChannelCheck is ALWAYS critical, bound or not", () => {
  const bound = probeChannelCheck({ runIdInjected: true, runId: "r1", launchedPid: 99 });
  const unbound = probeChannelCheck({ runIdInjected: false, runId: "r1" });
  assert.equal(bound.critical, true);
  assert.equal(unbound.critical, true, "an unbound channel must not degrade to advisory");
  assert.equal(bound.ok, true);
  assert.equal(unbound.ok, false);
  assert.match(unbound.detail, /monkey launch/);
});

test("an unbound probe channel FAILS the smoke summary (it no longer degrades to a pass)", () => {
  const checks = [
    { name: "install-apks", ok: true, critical: true },
    { name: "launch intent accepted", ok: true, critical: true },
  ];
  const probe = probeChannelCheck({ runIdInjected: false, runId: "r1" });
  checks.push({ name: probe.name, ok: probe.ok, critical: probe.critical });
  const s = summarize(checks);
  assert.equal(s.pass, false, "a monkey-fallback launch must not read as a passing smoke");
  assert.deepEqual(
    s.failed.map((c) => c.name),
    ["probe channel bound to this launch"],
  );
});

test("a bound probe channel records the run id, and notes the API<24 pid caveat without unbinding", () => {
  const c = probeChannelCheck({
    runIdInjected: true,
    runId: "r7",
    launchedPid: 4242,
    apiLevel: 23,
  });
  assert.equal(c.ok, true, "the run id binds the channel; --pid narrowing is a separate concern");
  assert.match(c.detail, /run id r7/);
  assert.match(c.detail, /pid 4242/);
  assert.match(c.detail, /no --pid filter below API 24/);
});

test("the blank-screen limit can be set for one app alone, and never down to nothing", () => {
  const edge = (minEdgeDensity, pkg = "com.a.b") =>
    smokeLimits({ minEdgeDensity }, pkg).minEdgeDensity;
  assert.deepEqual(smokeLimits(undefined, "com.a.b"), { minColors: 48, minEdgeDensity: 0.015 });
  assert.equal(edge(0.01), 0.01, "one number is for every app, as before");
  assert.equal(edge({ "com.a.b": 0.009 }), 0.009);
  assert.equal(edge({ "com.a.b": 0.009 }, "com.other"), 0.015, "another app keeps the default");
  assert.equal(edge({ "com.a.b": 0.009 }, "constructor"), 0.015);
  assert.equal(edge(0.03), 0.03);
  for (const low of [0, -1, 0.0001]) {
    assert.equal(edge(low), 0.006);
    assert.equal(edge({ "com.a.b": low }), 0.006);
  }
  for (const wrong of ["0.001", null, [], { "com.a.b": "x" }]) assert.equal(edge(wrong), 0.015);
});

test("at the lowest limit an empty screen and a smooth gradient are still blank", () => {
  const frame = (at) => {
    const [width, height] = [360, 640];
    const data = Buffer.alloc(width * height * 3);
    for (let i = 0; i < width * height; i++) data.set(at(i % width, Math.floor(i / width)), i * 3);
    return { width, height, channels: 3, data };
  };
  const limits = smokeLimits({ minEdgeDensity: 0, minColors: 1 }, "com.a.b");
  const flat = frame(() => [20, 20, 40]);
  const smooth = frame((x, y) => [Math.floor(x / 2), Math.floor(y / 3), 90]);
  assert.equal(analyzeFrame(flat, limits).isBlank, true);
  assert.equal(analyzeFrame(smooth, limits).isBlank, true);
  assert.equal(analyzeFrame(smooth, { ...limits, minEdgeDensity: 0 }).isBlank, false, "the trap");
});
