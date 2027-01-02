import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runTemplateExport, TEMPLATE_REMEDY, templateStep } from "./android-build-template.mjs";
import { apksignerVerdict } from "./apksigner-verdict.mjs";
import {
  engineVersionCompat,
  isSignedOk,
  outputIsFresh,
  parseArgs,
  parseJarsignerVerify,
  parseSignatureVerify,
  pickGodotBin,
  projectEngineVersion,
  runReleaseGates,
} from "./export-android.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("parseArgs: defaults to own project, Android preset, debug apk under .export", () => {
  const r = parseArgs([], "C:/proj");
  assert.equal(r.preset, "Android");
  assert.equal(r.release, false);
  assert.equal(r.verify, true);
  assert.match(r.out.replaceAll("\\", "/"), /\/proj\/\.export\/android\/dbg\.apk$/);
});

test("parseArgs: --release defaults to the 'Android Release' AAB preset + release.aab out", () => {
  const r = parseArgs(["--release"], "C:/proj");
  assert.equal(r.release, true);
  assert.equal(r.preset, "Android Release");
  assert.match(r.out.replaceAll("\\", "/"), /\/proj\/\.export\/android\/release\.aab$/);
});

test("parseArgs: --no-verify clears verify; --preset overrides the release default", () => {
  const r = parseArgs(["--release", "--no-verify", "--preset", "Mobile"], "C:/proj");
  assert.equal(r.release, true);
  assert.equal(r.verify, false);
  assert.equal(r.preset, "Mobile");
  // out extension still tracks the release flag, not the preset name
  assert.match(r.out.replaceAll("\\", "/"), /\/proj\/\.export\/android\/release\.aab$/);
});

test("parseArgs: --project overrides the default-out project; a positional sets out", () => {
  assert.match(
    parseArgs(["--project", "C:/other"], "C:/proj").out.replaceAll("\\", "/"),
    /\/other\/\.export\/android\/dbg\.apk$/,
  );
  assert.equal(
    parseArgs(["C:/abs/build.apk"], "C:/proj").out.replaceAll("\\", "/").endsWith("/abs/build.apk"),
    true,
  );
});

test("parseArgs: --track defaults to production (fail-closed) and is overridable", () => {
  assert.equal(parseArgs(["--release"], "C:/proj").track, "production");
  assert.equal(parseArgs(["--release", "--track", "internal"], "C:/proj").track, "internal");
});

// ── release gates: the placeholder provenance gate fails the EXPORT, not just the upload ─────────
function gateFixture() {
  const root = makeTempDir("export-gates-");
  const out = join(root, "release.aab");
  writeFileSync(out, "AAB-BYTES");
  return { root, out };
}
const AUDIT_OK = () => ({ ok: true, checked: 0, missing: [], warnings: [], skipped: [] });

test("runReleaseGates: art without an approval is a finding, and recorded as failed for the upload", async () => {
  const { root, out } = gateFixture();
  try {
    const gate = await runReleaseGates(out, root, {
      verifyManifest: false, // recorded skip — the placeholder gate must still run
      log: () => {},
      auditFn: AUDIT_OK,
      placeholderFn: () => ({
        ok: false,
        binding: "artifact",
        reason: "placeholder gate BLOCKED (stub)",
        counts: { art: 1, unknown: 1 },
        items: [{ digest: "a".repeat(32), path: "x.ctex", reason: "unknown-provenance" }],
      }),
      recordOpts: { root },
    });
    assert.equal(gate.pass, false);
    assert.ok(
      gate.findings.some((f) => /1 art file\(s\) without an approval: x\.ctex/.test(f.text)),
    );
    assert.match(gate.reason, /placeholder provenance gate FAILED/);
    const ledger = JSON.parse(
      readFileSync(join(root, ".playdreams", "var", "state", "release-verify.json"), "utf8"),
    );
    const rec = ledger[ledger.length - 1];
    assert.equal(rec.placeholderGate.ok, false, "the verdict is recorded against the artifact");
    assert.equal(rec.placeholderGate.evaluatedTrack, "production");
    assert.equal(rec.placeholderGate.blocking[0].reason, "unknown-provenance");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runReleaseGates: --track internal turns the same verdict into a warning (export proceeds)", async () => {
  const { root, out } = gateFixture();
  try {
    const seen = [];
    const gate = await runReleaseGates(out, root, {
      verifyManifest: false,
      track: "internal",
      log: () => {},
      auditFn: AUDIT_OK,
      placeholderFn: (a) => {
        seen.push(a);
        // the REAL verdict fn returns ok:true at warn-level tracks; the stub mirrors that contract
        return { ok: true, binding: "artifact", reason: "WARNING", counts: {}, items: [] };
      },
      recordOpts: { root },
    });
    assert.equal(seen[0].trackClass, "internal");
    assert.equal(gate.pass, true, gate.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runReleaseGates: an ERROR inside the placeholder check is a finding, recorded ok:false", async () => {
  const { root, out } = gateFixture();
  try {
    const gate = await runReleaseGates(out, root, {
      verifyManifest: false,
      log: () => {},
      auditFn: AUDIT_OK,
      placeholderFn: () => {
        throw new Error("boom");
      },
      recordOpts: { root },
    });
    assert.equal(gate.pass, false);
    assert.match(gate.reason, /placeholder provenance gate FAILED/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSignatureVerify reads v2/v3 booleans from apksigner output", () => {
  const ok =
    "Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nVerified using v3 scheme (APK Signature Scheme v3): true\n";
  assert.deepEqual(parseSignatureVerify(ok), { v2: true, v3: true });
  assert.deepEqual(parseSignatureVerify(""), { v2: false, v3: false });
  assert.deepEqual(parseSignatureVerify("…v2 scheme (APK Signature Scheme v2): false…"), {
    v2: false,
    v3: false,
  });
});

test("parseJarsignerVerify detects the 'jar verified.' success line for .aab", () => {
  assert.equal(parseJarsignerVerify("\ns = signature was verified\n\njar verified.\n"), true);
  assert.equal(parseJarsignerVerify("jar is unsigned."), false);
  assert.equal(parseJarsignerVerify(""), false);
});

test("isSignedOk: --no-verify waives; otherwise needs apksigner present AND a v2/v3 signature", () => {
  assert.equal(
    isSignedOk({ verify: false, apksignerPresent: false, v2: false, v3: false }),
    true,
    "--no-verify waives",
  );
  assert.equal(
    isSignedOk({ verify: true, apksignerPresent: false, v2: false, v3: false }),
    false,
    "no apksigner ⇒ can't confirm ⇒ not ok",
  );
  assert.equal(
    isSignedOk({ verify: true, apksignerPresent: true, v2: false, v3: false }),
    false,
    "no signature ⇒ not ok",
  );
  assert.equal(isSignedOk({ verify: true, apksignerPresent: true, v2: true, v3: false }), true);
  assert.equal(isSignedOk({ verify: true, apksignerPresent: true, v2: false, v3: true }), true);
});

// ── engine/binary version agreement (I069) ───────────────────────────────────
// A fresh box or worktree resolves GODOT_BIN to whatever engine is installed. When that disagrees with
// the project, Godot fails with an EXPORT TEMPLATE error that reads like a templates problem — so the
// mismatch gets debugged in the wrong place. Catch it before spawning, and pick a matching engine when
// the box has one.

test("projectEngineVersion reads the major.minor a project declares", () => {
  assert.equal(
    projectEngineVersion('config/features=PackedStringArray("4.7", "Forward Plus")'),
    "4.7",
  );
  assert.equal(projectEngineVersion('config/features=PackedStringArray("4.6.2", "Mobile")'), "4.6");
  assert.equal(projectEngineVersion('config/features=PackedStringArray("C#", "4.7")'), "4.7");
  assert.equal(projectEngineVersion('[application]\nconfig/name="X"'), null);
  assert.equal(projectEngineVersion(""), null);
});

test("pickGodotBin prefers the per-version override for the project's own version", () => {
  const env = { GODOT_BIN: "C:/godot/4.6/godot.exe", GODOT_BIN_4_7: "C:/godot/4.7/godot.exe" };
  const picked = pickGodotBin({ projectMajorMinor: "4.7", env });
  assert.equal(picked.bin, "C:/godot/4.7/godot.exe");
  assert.equal(picked.source, "GODOT_BIN_4_7");
});

test("pickGodotBin falls back to GODOT_BIN, then to PATH", () => {
  assert.deepEqual(pickGodotBin({ projectMajorMinor: "4.7", env: { GODOT_BIN: "g.exe" } }), {
    bin: "g.exe",
    source: "GODOT_BIN",
  });
  assert.deepEqual(pickGodotBin({ projectMajorMinor: "4.7", env: {} }), {
    bin: "godot",
    source: "PATH",
  });
  // No per-version override is consulted when the project declares no version.
  assert.equal(
    pickGodotBin({ projectMajorMinor: null, env: { GODOT_BIN_4_7: "x", GODOT_BIN: "y" } }).bin,
    "y",
  );
});

test("engineVersionCompat reports a real mismatch and names the fix", () => {
  const r = engineVersionCompat({ projectMajorMinor: "4.7", binMajorMinor: "4.6" });
  assert.equal(r.ok, false);
  assert.equal(r.status, "mismatch");
  assert.match(r.reason, /GODOT_BIN_4_7/);
});

test("engineVersionCompat never invents a failure from an UNKNOWN on either side", () => {
  // The check exists to replace a confusing failure with a clear one, not to add a new way to fail.
  assert.equal(engineVersionCompat({ projectMajorMinor: null, binMajorMinor: "4.6" }).ok, true);
  assert.equal(engineVersionCompat({ projectMajorMinor: "4.7", binMajorMinor: null }).ok, true);
  assert.equal(engineVersionCompat({ projectMajorMinor: "4.7", binMajorMinor: "4.7" }).ok, true);
});

test("parseArgs exposes the engine-check waiver flag, defaulting to verified", () => {
  assert.equal(parseArgs([], "C:/proj").verifyEngine, true);
  assert.equal(parseArgs(["--no-verify-engine"], "C:/proj").verifyEngine, false);
});

// ── the artifact at the output path is the one THIS run wrote (I121) ─────────
// The editor's Export Project writes to the preset's export_path and drifts to `<name>_2.apk` when the
// target exists or is locked, leaving DECOY files that look like the build and fail to install. A green
// exit over stale bytes is how "we fixed the wrong apk" survived several rounds.

test("outputIsFresh refuses a missing output even after a zero exit", () => {
  const r = outputIsFresh({ exists: false, mtimeMs: 0, startedAtMs: 1000 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /wrote no file at the output path/);
});

test("outputIsFresh refuses a STALE artifact from a previous run", () => {
  const started = Date.parse("2026-08-13T12:00:00.000Z");
  const r = outputIsFresh({ exists: true, mtimeMs: started - 3600_000, startedAtMs: started });
  assert.equal(r.ok, false);
  assert.match(r.reason, /OLDER than this run/);
  assert.match(r.reason, /export_path/, "points at the drifted-target cause");
});

test("outputIsFresh accepts a file written during the run, with mtime-granularity slack", () => {
  const started = Date.parse("2026-08-13T12:00:00.000Z");
  assert.equal(
    outputIsFresh({ exists: true, mtimeMs: started + 5000, startedAtMs: started }).ok,
    true,
  );
  assert.equal(
    outputIsFresh({ exists: true, mtimeMs: started - 1000, startedAtMs: started }).ok,
    true,
    "1s before the start is filesystem mtime granularity, not a stale file",
  );
});

// ── the automated path persists the denominator its verdict is about ─────────
// THE DEFECT (2026-08-17 external review, finding #1). Both gate calls here dropped
// `projectChecked` — the count of inputs actually derived FROM THE GAME — while keeping only the
// artifact-side `checked`, which is nonzero on a run that derived nothing. That made a record
// written by the SANCTIONED automated path indistinguishable from a pre-field legacy record to
// release-policy, defeating the defence the field exists for and able to block a legitimate
// minimal project whose `checked` is 0.
//
// The assertion is on the LEDGER, not on the return value: what the policy reads is what is
// written, and the bug was entirely in the write.
const readLedger = (root) =>
  JSON.parse(
    readFileSync(join(root, ".playdreams", "var", "state", "release-verify.json"), "utf8"),
  );
const PLACEHOLDER_OK = () => ({
  ok: true,
  binding: "artifact",
  reason: "ok",
  counts: {},
  items: [],
});

test("FIRES: runReleaseGates records projectChecked for BOTH gates, not just checked", async () => {
  const { root, out } = gateFixture();
  try {
    await runReleaseGates(out, root, {
      log: () => {},
      manifestFn: async () => ({
        ok: true,
        blocked: false,
        manifestDigest: "sha256:m",
        packageName: "com.x.y",
        versionCode: 7,
        checked: 4,
        projectChecked: 2,
      }),
      auditFn: () => ({
        ok: true,
        checked: 5,
        projectChecked: 3,
        missing: [],
        warnings: [],
        skipped: [],
      }),
      placeholderFn: PLACEHOLDER_OK,
      recordOpts: { root },
    });
    const ledger = readLedger(root);
    const rec = ledger[ledger.length - 1];
    assert.equal(
      rec.manifestGate.projectChecked,
      2,
      "the manifest gate's project-derived count is dropped",
    );
    assert.equal(rec.manifestGate.checked, 4);
    assert.equal(
      rec.packageAudit.projectChecked,
      3,
      "the package audit's project-derived count is dropped",
    );
    assert.equal(rec.packageAudit.checked, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The consequence, end to end: a run that derived NOTHING from the project must not clear the
// policy's export stage. Without the fix above the record carries no `projectChecked`, the policy
// falls back to `checked` (4 and 5 here), and this vacuous run passes.
test("FIRES: a gate run that derived nothing from the project does not pass the policy", async () => {
  const { root, out } = gateFixture();
  try {
    const gate = await runReleaseGates(out, root, {
      log: () => {},
      manifestFn: async () => ({
        ok: true,
        blocked: false,
        manifestDigest: "sha256:m",
        packageName: "com.x.y",
        versionCode: 7,
        checked: 4,
        projectChecked: 0,
      }),
      auditFn: () => ({
        ok: true,
        checked: 5,
        projectChecked: 0,
        missing: [],
        warnings: [],
        skipped: [],
      }),
      placeholderFn: PLACEHOLDER_OK,
      recordOpts: { root },
    });
    assert.equal(gate.pass, false);
    assert.match(gate.reason, /derived NOTHING from the project/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Godot export child keeps the release keystore vars and loses every other secret", async () => {
  const { readFileSync } = await import("node:fs");
  const { GODOT_EXPORT_KEEP } = await import("./export-android.mjs");
  const { childEnv } = await import("./lib/env-child.mjs");
  const base = {
    PATH: "/bin",
    GODOT_ANDROID_KEYSTORE_RELEASE_PATH: "/k.jks",
    GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: "fake-pw",
    OPENAI_API_KEY: "fake-o",
    APPLE_ASC_KEY_P8: "/a.p8",
  };
  const out = childEnv({ base, keep: GODOT_EXPORT_KEEP });
  assert.equal(out.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD, "fake-pw");
  assert.equal(out.OPENAI_API_KEY, undefined);
  assert.equal(out.APPLE_ASC_KEY_P8, undefined);
  const src = readFileSync(new URL("./export-android.mjs", import.meta.url), "utf8");
  assert.match(src, /keepEnv:\s*GODOT_EXPORT_KEEP/);
});

// ── B22 / I041: apksigner verify reads stdout, stderr AND the exit status ──────────────────────────
test("apksignerVerdict: EMPTY output is unverifiable, never 'v2=NO'", () => {
  const v = apksignerVerdict({ status: 0, stdout: "", stderr: "" });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /printed nothing/);
});

test("apksignerVerdict: a launcher failure (spawn error / no status / no verdict) is unverifiable", () => {
  const enoent = Object.assign(new Error("spawn apksigner ENOENT"), { code: "ENOENT" });
  assert.equal(apksignerVerdict({ status: null, error: enoent }).status, "unverifiable");
  assert.equal(
    apksignerVerdict({ status: null, signal: "SIGKILL", stdout: "x" }).status,
    "unverifiable",
  );
  // A .bat shim whose java is missing exits non-zero WITHOUT apksigner's own verdict line.
  const launcher = apksignerVerdict({
    status: 1,
    stdout: "",
    stderr: "'java' is not recognized as an internal or external command",
  });
  assert.equal(launcher.status, "unverifiable");
  assert.match(launcher.reason, /not recognized/);
});

test("apksignerVerdict: apksigner's own DOES NOT VERIFY is a real fail; v2/v3 true is a pass", () => {
  const bad = apksignerVerdict({ status: 1, stdout: "", stderr: "DOES NOT VERIFY\nERROR: no sig" });
  assert.equal(bad.status, "fail");
  const good = apksignerVerdict({
    status: 0,
    stdout: "Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\n",
    stderr: "",
  });
  assert.deepEqual([good.status, good.v2, good.v3], ["pass", true, false]);
  // Scheme lines on stderr are read too.
  const split = apksignerVerdict({
    status: 0,
    stdout: "Verifies\n",
    stderr: "Verified using v3 scheme (APK Signature Scheme v3): true\n",
  });
  assert.equal(split.status, "pass");
  // Exit 0, scheme lines present, neither v2 nor v3 => v1-only => fail.
  const v1 = apksignerVerdict({
    status: 0,
    stdout:
      "Verifies\nVerified using v1 scheme (JAR signing): true\nVerified using v2 scheme (APK Signature Scheme v2): false\nVerified using v3 scheme (APK Signature Scheme v3): false\n",
  });
  assert.equal(v1.status, "fail");
  // Exit 0 with output that carries no scheme line at all => nothing established.
  assert.equal(apksignerVerdict({ status: 0, stdout: "Verifies\n" }).status, "unverifiable");
});

// ── B22 / I042: --install-android-build-template is timeout-supervised with a named remedy ──────────
const QUIET = { stdout: { write() {} }, stderr: { write() {} } };

test("parseArgs: --install-android-build-template is opt-in and carries a timeout", () => {
  assert.equal(parseArgs([], "C:/proj").installTemplate, false);
  const r = parseArgs(["--install-android-build-template", "--template-timeout", "90"], "C:/proj");
  assert.equal(r.installTemplate, true);
  assert.equal(r.templateTimeoutMs, 90000);
});

test("templateStep: installs only when asked AND android/build is absent", () => {
  assert.equal(templateStep({ requested: false, installed: false }).install, false);
  assert.equal(templateStep({ requested: true, installed: true }).install, false);
  assert.equal(templateStep({ requested: true, installed: false }).install, true);
});

test("runTemplateExport: a HUNG Godot is killed at the timeout and fails with the named remedy", async () => {
  const project = makeTempDir("tpl-hang-");
  const r = await runTemplateExport({
    cmd: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
    project,
    timeoutMs: 300,
    io: QUIET,
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, "template_install_timeout");
  assert.ok(r.reason.includes(TEMPLATE_REMEDY));
});

test("runTemplateExport: exit 0 with no android/build is NOT a success", async () => {
  const project = makeTempDir("tpl-none-");
  const run = () =>
    runTemplateExport({
      cmd: process.execPath,
      args: ["-e", "0"],
      project,
      timeoutMs: 20000,
      io: QUIET,
    });
  const missing = await run();
  assert.equal(missing.status, "template_not_installed");
  assert.ok(missing.reason.includes(TEMPLATE_REMEDY));
  mkdirSync(join(project, "android", "build"), { recursive: true });
  writeFileSync(join(project, "android", "build", "build.gradle"), "// tpl");
  assert.equal((await run()).ok, true);
});
