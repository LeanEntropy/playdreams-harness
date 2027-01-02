import assert from "node:assert/strict";
import { win32 } from "node:path";
import { test } from "node:test";
import {
  blenderPreflight,
  candidatePaths,
  installHint,
  parseVersion,
  probe,
} from "./blender-bin.mjs";

const PF = "C:\\Program Files";
const list = (dir) =>
  dir === win32.join(PF, "Blender Foundation")
    ? ["Blender 3.6", "Blender 4.10", "Blender 4.2"]
    : [];

test("BLENDER_BIN comes first, whole, spaces included; installs are newest first", () => {
  const bin = "D:\\Tools\\Blender Foundation\\Blender 4.2\\blender.exe";
  const c = candidatePaths("win32", { BLENDER_BIN: bin, ProgramFiles: PF }, list);
  assert.equal(c[0], bin);
  assert.equal(c[1], "blender.exe");
  const installs = c.slice(2).filter((p) => p.includes("Blender Foundation\\Blender "));
  assert.deepEqual(installs.slice(0, 3), [
    win32.join(PF, "Blender Foundation", "Blender 4.10", "blender.exe"),
    win32.join(PF, "Blender Foundation", "Blender 4.2", "blender.exe"),
    win32.join(PF, "Blender Foundation", "Blender 3.6", "blender.exe"),
  ]);
});

test("macOS and Linux have their fixed locations", () => {
  assert.ok(
    candidatePaths("darwin", {}).includes("/Applications/Blender.app/Contents/MacOS/Blender"),
  );
  assert.ok(candidatePaths("linux", {}).includes("/snap/bin/blender"));
});

test("parseVersion reads the banner", () => {
  assert.equal(parseVersion("Blender 4.2.3 LTS\n\tbuild date: x").major, 4);
  assert.equal(parseVersion("Blender 5.2").minor, 2);
  assert.equal(parseVersion("nope"), null);
});

test("a missing absolute path is never spawned", () => {
  const run = () => {
    throw new Error("must not spawn");
  };
  assert.equal(probe("C:\\missing\\blender.exe", { run, exists: () => false }), null);
});

test("preflight takes the first new-enough Blender and reports old ones", () => {
  const env = { BLENDER_BIN: "/opt/old/blender" };
  const versions = { "/opt/old/blender": "Blender 3.6.2", blender: "Blender 4.2.1 LTS" };
  const run = (bin) => versions[bin] ?? "";
  const ok = blenderPreflight({ platform: "linux", env, run, exists: () => true, list: () => [] });
  assert.equal(ok.ok, true);
  assert.equal(ok.bin, "blender");
  const none = blenderPreflight({
    platform: "linux",
    env: {},
    run: () => "",
    exists: () => false,
    list: () => [],
  });
  assert.equal(none.ok, false);
  assert.match(none.hint, /BLENDER_BIN/);
  const old = blenderPreflight({
    platform: "linux",
    env,
    run: () => "Blender 3.6.2",
    exists: () => true,
    list: () => [],
  });
  assert.match(old.reason, /older than 4\.2/);
});

test("every OS gets an install hint naming BLENDER_BIN", () => {
  for (const p of ["win32", "darwin", "linux"]) assert.match(installHint(p), /BLENDER_BIN/);
});
