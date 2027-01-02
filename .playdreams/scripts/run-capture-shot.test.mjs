import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveShot } from "./godot-shots.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import {
  DRIVER_GD,
  ensureShotsDir,
  outPathFor,
  parseShotOutput,
  runShot,
  shotArgs,
} from "./run-capture-shot.mjs";

const resolved = resolveShot({
  id: "hero",
  scene: "res://main.tscn",
  simTimeMs: 500,
  fps: 30,
  seed: 4,
});

test("shotArgs: engine flags before --script, the shot after a bare -- (base64 round-trips)", () => {
  const a = shotArgs({ projectDir: "/p", resolved, outPath: "/p/o.png", runId: "r1" });
  const iScript = a.indexOf("--script");
  const iSep = a.indexOf("--");
  assert.equal(a[iScript + 1], DRIVER_GD);
  for (const f of ["--path", "--fixed-fps", "--resolution", "--position"])
    assert.ok(a.indexOf(f) < iScript, `${f} precedes --script`);
  assert.equal(a[a.indexOf("--fixed-fps") + 1], "30");
  assert.equal(a[a.indexOf("--resolution") + 1], "1280x720");
  assert.ok(iSep > iScript);
  const b64 = a.find((x) => x.startsWith("--shot=")).slice("--shot=".length);
  assert.deepEqual(JSON.parse(Buffer.from(b64, "base64").toString("utf8")), resolved);
  assert.ok(a.includes("--out=/p/o.png") && a.includes("--run-id=r1"));
  assert.equal(a.includes("--headless"), false, "headless renders nothing capturable");
});

test("parseShotOutput reads only this run's markers", () => {
  const out = [
    "[SHOT] saved=C:\\old dir\\x.png run_id=stale",
    '[SHOT-INFO] {"run_id":"r1","godot":"4.7.1"}',
    "[SHOT] saved=C:\\a dir\\hero.png run_id=r1",
  ].join("\r\n");
  const m = parseShotOutput(out, "r1");
  assert.equal(m.saved, "C:\\a dir\\hero.png");
  assert.equal(m.info.godot, "4.7.1");
  assert.equal(
    parseShotOutput("[SHOT] error=camera_not_found:X run_id=r1", "r1").error,
    "camera_not_found:X",
  );
  assert.equal(parseShotOutput(out, "other").saved, null);
});

test("output paths stay inside the project; a .gdignore keeps the importer out", () => {
  const dir = makeTempDir("gshot-out-");
  const p = outPathFor(dir, "hero", "before");
  assert.equal(p, path.join(dir, "screenshots", "shots", "hero-before.png"));
  assert.ok(!escapesDir(path.relative(dir, p)));
  ensureShotsDir(dir);
  assert.ok(existsSync(path.join(dir, "screenshots", "shots", ".gdignore")));
  const dir2 = makeTempDir("gshot-out2-");
  mkdirSync(path.join(dir2, "screenshots"));
  writeFileSync(path.join(dir2, "screenshots", ".gdignore"), "");
  ensureShotsDir(dir2);
  assert.equal(existsSync(path.join(dir2, "screenshots", "shots", ".gdignore")), false);
});

function fakeChild(lines, code) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  setImmediate(() => {
    child.stdout.emit("data", Buffer.from(`${lines.join("\n")}\n`));
    child.emit("close", code);
  });
  return child;
}
const cold = () => ({ stale: false });

test("runShot: ok needs the saved marker AND the file; driver errors surface verbatim", async () => {
  const dir = makeTempDir("gshot-run-");
  const png = path.join(dir, "x.png");
  writeFileSync(png, "x");
  const base = {
    godotBin: "godot",
    projectDir: dir,
    resolved,
    outPath: png,
    runId: "r",
    statusFn: cold,
  };
  const ok = await runShot({
    ...base,
    spawnFn: () => fakeChild([`[SHOT] saved=${png} run_id=r`], 0),
  });
  assert.equal(ok.status, "ok");
  assert.equal(ok.pngPath, png);
  const missing = path.join(dir, "missing.png");
  const ghost = await runShot({
    ...base,
    spawnFn: () => fakeChild([`[SHOT] saved=${missing} run_id=r`], 0),
  });
  assert.equal(ghost.status, "no_marker");
  const err = await runShot({
    ...base,
    spawnFn: () => fakeChild(["[SHOT] error=draw_timeout run_id=r"], 1),
  });
  assert.deepEqual([err.status, err.error], ["error", "draw_timeout"]);
  const thrown = await runShot({
    ...base,
    spawnFn: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(thrown.status, "godot_missing");
});
