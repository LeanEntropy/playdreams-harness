// @policy-exempt: unit and CLI tests of release-attest
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  attestHumanDevice,
  attestLayerD,
  attestTestLab,
  parseArgs,
  REMEDIES,
  resolveArtifact,
} from "./release-attest.mjs";
import { writeContract } from "./release-contract.mjs";
import { REQUIREMENTS } from "./release-policy.mjs";
import {
  latestRecordFor,
  readRecords,
  recordLaunchSmoke,
  recordManifestGate,
  recordPackageAudit,
  sha256File,
  verifyForUpload,
} from "./release-verify-record.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "release-attest.mjs");
const FIXED = () => new Date("2026-08-15T00:00:00.000Z");

function tmp() {
  return makeTempDir("ph-attest-");
}
function file(root, name, body) {
  const path = join(root, name);
  writeFileSync(path, body);
  return { path, hash: sha256File(path) };
}

// A build that has passed everything a CLOSED-track upload needs EXCEPT Tier 3 — the exact state an
// operator is in when the gate blocks and tells them to record an attestation.
function seed(root, { name = "app.aab", versionCode = 42 } = {}) {
  const art = file(root, name, `AAB-BYTES-${name}-${versionCode}`);
  const shot = file(root, `smoke-${name}.png`, "SMOKE-PNG");
  const opts = { root, now: FIXED };
  recordManifestGate(
    {
      artifactHash: art.hash,
      ok: true,
      projectChecked: 2,
      manifestDigest: "sha256:manifest-abc",
      packageName: "com.x.y",
      versionCode,
      platform: "android",
      artifactKind: "aab",
      artifactPath: art.path,
    },
    opts,
  );
  // `checked`/`projectChecked` are part of every record the real recorder writes, and the policy
  // now requires the project-derived count to be nonzero: a PASS that checked nothing project-derived
  // is the vacuous audit, not a clean one. A seed without them is a shape audit-package never emits.
  recordPackageAudit(
    { artifactHash: art.hash, ok: true, missing: [], checked: 12, projectChecked: 9 },
    opts,
  );
  recordLaunchSmoke(
    {
      artifactHash: art.hash,
      ok: true,
      blankFrameCheck: "pass",
      framesWalked: ["boot", "menu"],
      screenshotHash: shot.hash,
      screenshotPath: shot.path,
      deviceType: "physical",
    },
    opts,
  );
  return art;
}
const closedOk = (root, artifactPath) =>
  verifyForUpload({ artifactPath, store: "play", track: "closed", root });

// ── artifact binding: the wrong-build refusals ───────────────────────────────

test("refuses without --artifact, and says the hash is read from the file", () => {
  assert.throws(() => resolveArtifact(undefined, { root: tmp() }), /--artifact <path> is required/);
  assert.throws(() => resolveArtifact("", { root: tmp() }), /there is no --artifact-hash/);
});

test("refuses an artifact file that is not on this machine", () => {
  const root = tmp();
  assert.throws(
    () => resolveArtifact(join(root, "nope.aab"), { root }),
    /--artifact: no file at .*nope\.aab/,
  );
});

test("refuses an artifact the ledger has never seen (the wrong-build case) and writes nothing", () => {
  const root = tmp();
  seed(root);
  const stray = file(root, "some-other.aab", "NOT-THE-BUILD");
  const before = readRecords(root).length;
  assert.throws(
    () =>
      attestHumanDevice(
        { artifact: stray.path, who: "civi", screenshot: stray.path },
        { root, now: FIXED },
      ),
    /no ledger record matches[\s\S]*WRONG FILE[\s\S]*Nothing was written/,
  );
  assert.equal(readRecords(root).length, before);
});

// ── human-device ─────────────────────────────────────────────────────────────

test("human-device refuses an unattributable record", () => {
  const root = tmp();
  const art = seed(root);
  const shot = file(root, "human.png", "HUMAN-PNG");
  assert.throws(
    () => attestHumanDevice({ artifact: art.path, screenshot: shot.path }, { root, now: FIXED }),
    /--who <name> is required/,
  );
  assert.equal(latestRecordFor(readRecords(root), art.hash).humanVerifiedOnDevice, undefined);
});

test("human-device refuses a PASSING ack with no screenshot — the gate blocks without one", () => {
  const root = tmp();
  const art = seed(root);
  assert.throws(
    () => attestHumanDevice({ artifact: art.path, who: "civi" }, { root, now: FIXED }),
    /--screenshot <path> is required for a passing attestation/,
  );
});

test("human-device refuses a screenshot path that does not exist", () => {
  const root = tmp();
  const art = seed(root);
  assert.throws(
    () =>
      attestHumanDevice(
        { artifact: art.path, who: "civi", screenshot: join(root, "ghost.png") },
        { root, now: FIXED },
      ),
    /--screenshot: no file at .*ghost\.png/,
  );
});

test("human-device writes a corroborated Tier 3 record that satisfies a closed upload", () => {
  const root = tmp();
  const art = seed(root);
  const shot = file(root, "human.png", "HUMAN-PNG");
  assert.equal(closedOk(root, art.path).ok, false);
  const r = attestHumanDevice(
    { artifact: art.path, who: "civi", screenshot: shot.path },
    { root, now: FIXED },
  );
  const slot = r.res.entry.humanVerifiedOnDevice;
  assert.equal(slot.source, "human-device");
  assert.equal(slot.ok, true);
  assert.equal(slot.who, "civi");
  // The hash is DERIVED from the file, never typed.
  assert.equal(slot.screenshotHash, shot.hash);
  const v = closedOk(root, art.path);
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "human-device");
});

test("WRONG ARTIFACT: an attestation satisfies its own build and no other", () => {
  const root = tmp();
  const a = seed(root, { name: "a.aab", versionCode: 1 });
  const b = seed(root, { name: "b.aab", versionCode: 2 });
  const shot = file(root, "human.png", "HUMAN-PNG");
  attestHumanDevice({ artifact: a.path, who: "civi", screenshot: shot.path }, { root, now: FIXED });
  assert.equal(closedOk(root, a.path).ok, true);
  const other = closedOk(root, b.path);
  assert.equal(other.ok, false);
  assert.match(other.reason, /Tier 3 on-device verification required/);
});

test("human-device --fail records an honest negative (no screenshot required)", () => {
  const root = tmp();
  const art = seed(root);
  const r = attestHumanDevice({ artifact: art.path, who: "civi", ok: false }, { root, now: FIXED });
  assert.equal(r.res.entry.humanVerifiedOnDevice.ok, false);
  assert.equal(closedOk(root, art.path).ok, false);
});

// ── test-lab ─────────────────────────────────────────────────────────────────

const farm = (art, shot, over = {}) => ({
  artifact: art.path,
  who: "civi",
  runRef: "matrix/abc123",
  devices: ["redfin-30"],
  deviceType: "physical",
  logcatRef: "gs://results/logcat.txt",
  screenshot: shot.path,
  ...over,
});

test("test-lab refuses every incomplete farm claim, by flag name", () => {
  const root = tmp();
  const art = seed(root);
  const shot = file(root, "farm.png", "FARM-PNG");
  const cases = [
    [{ who: undefined }, /--who <name> is required/],
    [{ runRef: undefined }, /--run-ref <matrix-id\|results-uri> is required/],
    [{ devices: [] }, /--device <model> is required \(repeatable\)/],
    [
      { deviceType: undefined },
      /--device-type: invalid value null — expected one of: physical, virtual/,
    ],
    [{ deviceType: "emulator" }, /--device-type: invalid value "emulator" — expected one of/],
    [{ logcatRef: undefined }, /--logcat <path\|uri> is required/],
    [{ screenshot: undefined }, /--screenshot <path> is required/],
  ];
  for (const [over, re] of cases)
    assert.throws(() => attestTestLab(farm(art, shot, over), { root, now: FIXED }), re);
  assert.equal(latestRecordFor(readRecords(root), art.hash).testLabVerifiedOnDevice, undefined);
});

test("test-lab writes the complete claim and satisfies a closed upload", () => {
  const root = tmp();
  const art = seed(root);
  const shot = file(root, "farm.png", "FARM-PNG");
  const r = attestTestLab(farm(art, shot), { root, now: FIXED });
  const slot = r.res.entry.testLabVerifiedOnDevice;
  assert.equal(slot.source, "test-lab");
  assert.deepEqual(slot.devices, ["redfin-30"]);
  assert.equal(slot.deviceType, "physical");
  assert.equal(slot.logcatRef, "gs://results/logcat.txt");
  assert.equal(slot.screenshotHash, shot.hash);
  assert.deepEqual(r.warnings, []);
  const v = closedOk(root, art.path);
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "test-lab");
});

test("test-lab WARNS at record time when the matrix misses the declared base device", () => {
  const root = tmp();
  const art = seed(root);
  const shot = file(root, "farm.png", "FARM-PNG");
  writeFileSync(
    join(root, ".playdreams/var/state/scope-state.json"),
    JSON.stringify({ baseDevice: { android: { model: "sunfish", label: "Pixel 4a" } } }),
  );
  const r = attestTestLab(farm(art, shot), { root, now: FIXED });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /does not include the declared base target device "Pixel 4a"/);
  // Recorded, not refused — which track it has to satisfy is release-policy's answer, not the CLI's.
  assert.equal(r.res.entry.testLabVerifiedOnDevice.ok, true);
});

// ── layer-d ──────────────────────────────────────────────────────────────────

const CONTRACT = {
  contractVersion: 1,
  frozenBy: "test",
  referenceTraceSha: "sha256:trace-abc",
  scenarioSetSha: "sha256:scen-abc",
  tolerancePolicySha: "sha256:tol-abc",
  loadBearingMapSha: "sha256:lb-abc",
  minCoverage: 0.6,
  perf: { deviceClasses: ["baseline"], budgetDigest: "sha256:budget-abc" },
};

test("layer-d refuses a verdict it was not given, naming the legal set", () => {
  const root = tmp();
  const art = seed(root);
  assert.throws(
    () => attestLayerD({ artifact: art.path, who: "civi" }, { root, now: FIXED }),
    /--verdict: invalid value null — expected one of: approved, rejected/,
  );
  assert.throws(
    () => attestLayerD({ artifact: art.path, who: "civi", verdict: "ok" }, { root, now: FIXED }),
    /--verdict: invalid value "ok"/,
  );
  assert.throws(
    () => attestLayerD({ artifact: art.path, verdict: "approved" }, { root, now: FIXED }),
    /--who <name> is required/,
  );
});

test("layer-d refuses an APPROVAL with no frozen contract, and names the freeze command", () => {
  const root = tmp();
  const art = seed(root);
  assert.throws(
    () =>
      attestLayerD({ artifact: art.path, verdict: "approved", who: "civi" }, { root, now: FIXED }),
    /no frozen release contract[\s\S]*release-contract\.mjs freeze --trace/,
  );
  assert.equal(latestRecordFor(readRecords(root), art.hash).layerDVerdict, undefined);
});

test("layer-d binds the approval to the FROZEN contract's trace, not to a typed value", () => {
  const root = tmp();
  const art = seed(root);
  writeContract(root, CONTRACT);
  const r = attestLayerD(
    { artifact: art.path, verdict: "approved", who: "civi", notes: "plays like the reference" },
    { root, now: FIXED },
  );
  assert.equal(r.res.entry.layerDVerdict.ok, true);
  assert.equal(r.res.entry.layerDVerdict.referenceTraceSha, CONTRACT.referenceTraceSha);
  assert.equal(r.res.entry.layerDVerdict.who, "civi");
});

test("layer-d records a REJECTION without requiring a frozen contract", () => {
  const root = tmp();
  const art = seed(root);
  const r = attestLayerD(
    { artifact: art.path, verdict: "rejected", who: "civi" },
    { root, now: FIXED },
  );
  assert.equal(r.res.entry.layerDVerdict.verdict, "rejected");
  assert.equal(r.res.entry.layerDVerdict.ok, false);
});

// ── every blocking requirement resolves to a runnable command ────────────────

test("every requirement the gate can block on has a remedy command, and its script exists", () => {
  const ids = [...REQUIREMENTS.map((q) => q.id), "frozenContract"];
  for (const id of ids) {
    assert.ok(
      REMEDIES[id],
      `requirement "${id}" can block an upload with no command to satisfy it`,
    );
    const script = /node (\S+\.mjs)/.exec(REMEDIES[id])?.[1];
    assert.ok(script, `remedy for "${id}" does not name a runnable script: ${REMEDIES[id]}`);
    assert.ok(
      existsSync(join(HERE, "..", "..", script)),
      `remedy script missing on disk: ${script}`,
    );
  }
});

// "THE SCRIPT EXISTS" IS NOT "THIS COMMAND RUNS". The test above passed while both gate remedies
// omitted the `--project` that had just become mandatory, so following the printed remediation
// exited 2 and recorded nothing (2026-08-17 external review, finding #5).
//
// A script that makes a flag mandatory says so in its own corrective line — `re-run as: node <s>
// … --flag <v>` — printed on the refusal path right before it exits. That line is the script's
// published contract for a runnable invocation, so every flag in it must appear in the remedy.
// REACH IS ASSERTED, not assumed: a run that matched zero such lines would be this file's own
// vacuous pass, so the count is checked against the scripts that actually publish one.
test("FIRES: a remedy missing a flag its script declares mandatory fails", () => {
  const RERUN_RE = /re-run as: node (\S+\.mjs)([^"`\n]*)/g;
  const contracts = new Map(); // basename -> Set(flags the script's own re-run line names)
  for (const f of readdirSync(HERE).filter((n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs"))) {
    for (const m of readFileSync(join(HERE, f), "utf8").matchAll(RERUN_RE)) {
      const flags = new Set([...m[2].matchAll(/--[a-z][a-z-]*/g)].map((x) => x[0]));
      if (flags.size) contracts.set(m[1], new Set([...(contracts.get(m[1]) ?? []), ...flags]));
    }
  }
  assert.ok(
    contracts.size >= 2,
    `only ${contracts.size} script(s) publish a "re-run as:" contract — this assertion would examine almost nothing, which is the vacuous shape it exists to catch`,
  );

  let examined = 0;
  for (const [id, cmd] of Object.entries(REMEDIES)) {
    const named = /node (?:\S*[/\\])?(\S+\.mjs)/.exec(cmd)?.[1];
    const required = contracts.get(named);
    if (!required) continue;
    examined += 1;
    for (const flag of required)
      assert.ok(
        cmd.includes(`${flag} `),
        `remedy for "${id}" omits ${flag}, which ${named} itself declares mandatory in its "re-run as:" line — an operator following it exits 2 and records nothing: ${cmd}`,
      );
  }
  assert.ok(
    examined >= 2,
    `only ${examined} remedy/remedies were examined against a script contract`,
  );
});

// ── argument surface ─────────────────────────────────────────────────────────

test("the flags that would let an operator TYPE evidence are refused by name", () => {
  const spec = ["artifact", "who", "screenshot"];
  assert.throws(
    () => parseArgs(["--artifact-hash", "sha256:x"], spec),
    /--artifact-hash does not exist: the artifact hash is computed from --artifact/,
  );
  assert.throws(
    () => parseArgs(["--screenshot-hash", "sha256:x"], spec),
    /--screenshot-hash does not exist/,
  );
  assert.throws(
    () => parseArgs(["--reference-trace-sha", "sha256:x"], spec),
    /--reference-trace-sha does not exist/,
  );
  assert.throws(() => parseArgs(["--nope", "x"], spec), /unknown flag --nope/);
  assert.throws(() => parseArgs(["--who"], spec), /--who: missing value/);
  assert.throws(() => parseArgs(["--who", "--screenshot", "a"], spec), /--who: missing value/);
  assert.deepEqual(parseArgs(["--who", "civi"], spec), { who: ["civi"] });
});

// ── CLI: exit codes and no stack traces ──────────────────────────────────────

function cli(args, root) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args, "--project", root], {
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return { code: e.status, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

test("CLI: --help exits 0, an unknown command exits 2, a refusal exits 1 with no stack trace", () => {
  const root = tmp();
  const art = seed(root);
  const help = execFileSync(process.execPath, [CLI, "--help"], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.match(help, /usage: release-attest\.mjs <command>/);

  const unknown = cli(["approve"], root);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /\[release-attest\] unknown command "approve"/);

  const noWho = cli(["human-device", "--artifact", art.path], root);
  assert.equal(noWho.code, 1);
  assert.match(noWho.stderr, /\[release-attest\] --who <name> is required/);
  assert.doesNotMatch(noWho.stderr, /at .*release-attest\.mjs:\d+/);

  const typed = cli(
    ["human-device", "--artifact", art.path, "--screenshot-hash", "sha256:x"],
    root,
  );
  assert.equal(typed.code, 2);
  assert.match(typed.stderr, /--screenshot-hash does not exist/);
});

test("CLI: a successful write names the build it covers; status exits 1 while blocked", () => {
  const root = tmp();
  const art = seed(root);
  const shot = file(root, "human.png", "HUMAN-PNG");
  const blocked = cli(["status", "--artifact", art.path, "--track", "closed"], root);
  assert.equal(blocked.code, 1);
  assert.match(blocked.stdout, /\[X\] humanAck/);
  assert.match(blocked.stdout, /fix: node \.playdreams\/scripts\/release-attest\.mjs human-device/);

  const wrote = cli(
    ["human-device", "--artifact", art.path, "--who", "civi", "--screenshot", shot.path],
    root,
  );
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.match(wrote.stdout, /\[V\] Tier 3 human-device attestation \(ok\) recorded/);
  assert.match(wrote.stdout, /build {6}com\.x\.y versionCode 42 \(aab/);
  assert.match(wrote.stdout, new RegExp(art.hash.replace(/[^\w:]/g, ".")));

  const after = cli(["status", "--artifact", art.path, "--track", "closed"], root);
  assert.equal(after.code, 0, after.stdout + after.stderr);
  assert.match(after.stdout, /policy {5}upload\/closed: \[V\] satisfied/);
  assert.match(after.stdout, /tier 3 {5}human-device/);
});

test("CLI: an invalid --track is named, not guessed", () => {
  const root = tmp();
  const art = seed(root);
  const r = cli(["status", "--artifact", art.path, "--track", "beta-ish"], root);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--track: invalid value "beta-ish" — expected one of: internal, closed/);
});
