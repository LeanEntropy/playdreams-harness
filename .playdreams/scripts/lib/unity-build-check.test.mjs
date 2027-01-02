// The output checks and the start test of a Unity build. The programs are fakes; the player logs were
// recorded from a Unity 6000.7.0f1 build (__fixtures__/unity/build/).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { checkWindowsFolder, isPrivateOutput, startWindows } from "./unity-build-check.mjs";

const fixture = (f) =>
  readFileSync(new URL(`../__fixtures__/unity/build/${f}`, import.meta.url), "utf8");

test("checkWindowsFolder: program, data and UnityPlayer.dll; empty or wrong files do not count", () => {
  const dir = makeTempDir("ubk-");
  const exe = join(dir, "G.exe");
  const data = join(dir, "G_Data");
  mkdirSync(data);
  writeFileSync(exe, "MZ");
  writeFileSync(join(dir, "UnityPlayer.dll"), "MZ");
  assert.match(checkWindowsFolder(exe).reason, /missing: G_Data$/);
  writeFileSync(join(data, "app.info"), "x");
  assert.match(checkWindowsFolder(exe).reason, /missing: G_Data\/globalgamemanagers/);
  writeFileSync(join(data, "data.unity3d"), "x");
  assert.equal(checkWindowsFolder(exe).status, "pass");
  writeFileSync(join(dir, "UnityPlayer.dll"), "");
  assert.match(checkWindowsFolder(exe).reason, /missing: UnityPlayer\.dll/);
  rmSync(exe);
  assert.equal(checkWindowsFolder(exe).status, "fail");
});

test("isPrivateOutput: Unity's debug folders beside a build", () => {
  assert.ok(isPrivateOutput("G_BackUpThisFolder_ButDontShipItWithYourGame"));
  assert.ok(isPrivateOutput("G_BurstDebugInformation_DoNotShip"));
  assert.ok(!isPrivateOutput("G_Data"));
});

/** A program that writes `text` and then ends with `code`, or keeps running (code null). */
async function start({ text = "", code = null, error = null, platform = "win32" }) {
  const logFile = join(makeTempDir("ubk-"), "p.log");
  writeFileSync(logFile, "Initialize engine version: old\nUnloadTime: 1 ms\n");
  let killed = false;
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), {
      kill: () => {
        killed = true;
      },
    });
    setImmediate(() => {
      if (error) return child.emit("error", { code: error });
      if (text) writeFileSync(logFile, text);
      if (code != null) child.emit("exit", code);
    });
    return child;
  };
  const deps = { spawn, platform };
  const v = await startWindows("G.exe", { logFile, loadMs: 60, watchMs: 20, pollMs: 5, deps });
  return { ...v, killed };
}

test("startWindows: passes once the first scene is loaded, and stops the program", async () => {
  const v = await start({ text: fixture("player-start.log") });
  assert.deepEqual([v.status, v.killed], ["pass", true]);
  assert.equal((await start({ text: fixture("player-start.log"), code: 0 })).status, "pass");
});

test("NEGATIVE CONTROL: nothing else is a pass", async () => {
  const loaded = fixture("player-start.log");
  const table = [
    [{ text: fixture("player-exception.log") }, "fail", /InvalidOperationException: b2 boom/],
    [{ text: loaded, code: 3 }, "fail", /exit code 3/],
    [{ error: "ENOENT" }, "fail", /did not start: ENOENT/],
    [{ text: loaded.replace(/^UnloadTime.*$/m, "") }, "unverifiable", /no loaded scene after/],
    [{}, "unverifiable", /no loaded scene/], // the old log was deleted
    [{ text: loaded, platform: "linux" }, "unverifiable", /not checked here/],
  ];
  for (const [o, status, want] of table) {
    const v = await start(o);
    assert.equal(v.status, status, JSON.stringify(o).slice(0, 80));
    assert.match(v.reason, want);
  }
});
