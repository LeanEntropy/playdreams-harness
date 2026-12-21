// Which verify-record section a run-smoke invocation may stamp. The turn-end gate reads `smoke` as
// THE boot smoke, so only a boot-smoke target writes it; a one-file GUT compile run (the validate
// skill's compile gate) records nothing, and --record-tests owns `tests`.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { verifyPathFor } from "./feature-verify-record.mjs";
import { readConfig } from "./game-dir.mjs";
import {
  captureUserDirFn,
  createIsolatedUserDir,
  userDataRoot,
  userRootVar,
  withIsolatedUser,
} from "./lib/isolated-user-dir.mjs";
import { parseRunnerArgs } from "./lib/runner-cli.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { CAPTURE_CLI_SPEC } from "./run-capture-cli.mjs";
import { runShot, SHOT_CLI_SPEC } from "./run-capture-shot.mjs";
import { recordSmokeRun, resolveSmokeArgs, smokeIsolation } from "./run-smoke-cli.mjs";

const RAN = { ok: true, status: "ran", exitCode: 0, errorCount: 0 };
const read = (root) => JSON.parse(readFileSync(verifyPathFor(root), "utf8"));

function seeded() {
  const root = makeTempDir("smoke-record-");
  const file = verifyPathFor(root);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ smoke: { ok: false, status: "fail", marker: 1 } })}\n`);
  return root;
}

const record = (root, argv) =>
  recordSmokeRun(RAN, { ...resolveSmokeArgs(argv), repoRoot: root, projectDir: root });

test("the record section: boot smoke -> smoke, suite -> tests, any other target -> none", () => {
  assert.equal(resolveSmokeArgs([]).recordSection, "smoke");
  assert.equal(
    resolveSmokeArgs(["res://tests/integration/test_boot_smoke.gd"]).recordSection,
    "smoke",
  );
  assert.equal(resolveSmokeArgs(["--record-tests"]).recordSection, "tests");
  assert.equal(resolveSmokeArgs(["res://tests/test_board.gd"]).recordSection, null);
  assert.equal(resolveSmokeArgs(["res://tests/unit/"]).recordSection, null);
});

test("--record-tests preserves suite evidence on focused files and subdirectories", () => {
  const root = seeded();
  assert.equal(record(root, ["--record-tests", "res://tests/"]).ok, true);
  const before = readFileSync(verifyPathFor(root), "utf8");
  for (const target of [
    "res://tests/test_board.gd",
    "res://tests/integration/test_boot_smoke.gd",
    "res://tests/unit/",
  ]) {
    const argv = ["--record-tests", target];
    assert.equal(resolveSmokeArgs(argv).recordSection, null);
    assert.equal(record(root, argv), null);
    assert.equal(readFileSync(verifyPathFor(root), "utf8"), before);
  }
});

test("a one-file GUT run leaves feature-verify.json smoke unchanged", () => {
  const root = seeded();
  const w = record(root, ["res://tests/test_board.gd", "--timeout-ms", "120000"]);
  assert.equal(w, null, "nothing written");
  assert.deepEqual(read(root).smoke, { ok: false, status: "fail", marker: 1 });
});

test("a one-file GUT run on a fresh tree creates no record at all", () => {
  const root = makeTempDir("smoke-record-");
  record(root, ["res://tests/test_board.gd"]);
  assert.ok(!existsSync(verifyPathFor(root)));
});

test("a boot-smoke run still writes the smoke record", () => {
  const root = seeded();
  const w = record(root, []);
  assert.equal(w.ok, true);
  const s = read(root).smoke;
  assert.equal(s.ok, true);
  assert.equal(s.status, "ran");
  assert.equal(s.marker, undefined, "replaced, not merged with the stale record");
});

test("boot smoke, GUT suite and one-file runs isolate user:// by default", () => {
  assert.equal(smokeIsolation(["--record-tests"], {}, null), true);
  assert.equal(smokeIsolation(["res://tests/unit/test_save.gd"], {}, null), true);
  assert.equal(smokeIsolation([], {}, null), true);
  assert.equal(smokeIsolation(["--shared-user"], {}, null), false);
  assert.equal(smokeIsolation([], { PLAYDREAMS_ISOLATE_USER: "0" }, null), false);
  assert.equal(smokeIsolation([], {}, { runners: { isolateUser: false } }), false);
  assert.equal(smokeIsolation(["--isolate-user"], {}, null), true);
  assert.equal(smokeIsolation(["--record-tests", "--shared-user"], {}, null), false);
  assert.equal(smokeIsolation(["--record-tests"], { PLAYDREAMS_ISOLATE_USER: "0" }, null), false);
});

test("both capture modes accept the shared-user override only as a runner flag", () => {
  for (const spec of [CAPTURE_CLI_SPEC, SHOT_CLI_SPEC]) {
    const parsed = parseRunnerArgs(["--shared-user"], spec);
    assert.equal(parsed.error, null);
    assert.equal(captureUserDirFn(parsed.flags, {}, null), null);
    assert.equal(captureUserDirFn({}, { PLAYDREAMS_ISOLATE_USER: "0" }, null), null);
    assert.equal(captureUserDirFn({}, {}, { runners: { isolateUser: false } }), null);
    const force = parseRunnerArgs(["--isolate-user"], spec);
    assert.equal(force.error, null);
    assert.equal(
      captureUserDirFn(force.flags, { PLAYDREAMS_ISOLATE_USER: "0" }, null),
      createIsolatedUserDir,
    );
  }
  const forwarded = parseRunnerArgs(["--game-arg", "--shared-user"], CAPTURE_CLI_SPEC);
  assert.equal(captureUserDirFn(forwarded.flags, {}, null), createIsolatedUserDir);
});

test("default boot, GUT and capture children leave the shared sentinel save untouched", async () => {
  const config = readConfig(HARNESS_ROOT);
  const shared = makeTempDir("shared-profile-");
  const save = (dir) => path.join(userDataRoot(dir), "Game", "savegame.json");
  mkdirSync(path.dirname(save(shared)), { recursive: true });
  writeFileSync(save(shared), "sentinel");
  const writeSave = (_bin, _args, opts) => {
    const file = save(opts?.env?.[userRootVar()] ?? shared);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "test save");
  };
  for (const factory of [
    smokeIsolation([], {}, config) ? createIsolatedUserDir : null,
    smokeIsolation(["--record-tests"], {}, config) ? createIsolatedUserDir : null,
    captureUserDirFn({}, {}, config),
  ]) {
    const { spawnFn, finalize } = withIsolatedUser(factory, writeSave);
    spawnFn("godot", []);
    const result = await finalize(Promise.resolve({}));
    assert.equal(readFileSync(save(shared), "utf8"), "sentinel");
    assert.deepEqual(result.isolation.savedFiles, ["Game/savegame.json"]);
  }
});

test("named shots also isolate the Godot child and clean up its private root", async () => {
  let dir;
  const result = await runShot({
    projectDir: makeTempDir("shot-project-"),
    resolved: { viewport: { width: 32, height: 32 }, fps: 30 },
    statusFn: () => ({ stale: false }),
    spawnFn: (_bin, _args, opts) => {
      dir = opts?.env?.[userRootVar()];
      const child = new EventEmitter();
      setImmediate(() => child.emit("close", 0));
      return child;
    },
  });
  assert.ok(dir);
  assert.equal(result.isolation.enabled, true);
  assert.equal(existsSync(dir), false);
});
