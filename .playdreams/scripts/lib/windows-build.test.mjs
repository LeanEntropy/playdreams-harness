// The debug check end to end with stand-in programs: what must be there, what must fail, and what may
// only ever be "not checked". The stand-ins are real processes (windows-build-testkit.mjs).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { exportSmokeVerdict, runExport } from "../export-smoke.mjs";
import { startBlocker, windowsDebugSmoke } from "./windows-build.mjs";
import { makePck, makeProject, PRESET_TEXT, spawnStandIn } from "./windows-build-testkit.mjs";
import { checkWindowsFiles, gdextensionDlls } from "./windows-files.mjs";
import { resolveWindowsPreset } from "./windows-preset.mjs";

const START = { platform: "win32", cpu: "x64", spawnFn: spawnStandIn };
const presetOf = (text = PRESET_TEXT) => resolveWindowsPreset(text).preset;
const smoke = (project, startOpts = {}) =>
  windowsDebugSmoke({
    godotBin: "godot",
    projectDir: project.dir,
    preset: presetOf(readFileSync(path.join(project.dir, "export_presets.cfg"), "utf8")),
    exportFn: (o) => runExport({ ...o, spawnFn: spawnStandIn }),
    startOpts: { ...START, root: project.dir, ...startOpts },
  });
const judge = (row) =>
  exportSmokeVerdict({ declared: ["windows"], results: [{ target: "windows", ...row }] });

test("a clean build passes, is labelled a debug build, and leaves both logs", async () => {
  const p = makeProject();
  const row = await smoke(p);
  assert.equal(row.ok, true, row.reason);
  assert.equal(row.label, "debug build, not for players");
  assert.equal(row.start.exitCode, 0);
  assert.match(readFileSync(row.log, "utf8"), /mode --export-debug preset Windows Desktop/);
  const log = readFileSync(row.start.log, "utf8");
  assert.match(log, /args --headless --quit-after 120/);
  const saves = /saves (.+) cwd/.exec(log)[1];
  assert.notEqual(saves, process.env.APPDATA, "the developer's own saved games are not touched");
  assert.equal(existsSync(saves), false, "and the temporary ones are gone");
  assert.equal(judge(row).status, "pass");
});

test("yesterday's build never passes for today's", async () => {
  const p = makeProject({ omit: "exe" });
  const dir = path.join(p.dir, ".export/windows/debug");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "dbg.exe"), "MZ{}");
  writeFileSync(path.join(dir, "dbg.pck"), makePck({}));
  const row = await smoke(p);
  assert.equal(row.ok, false);
  assert.match(row.reason, /dbg\.exe was not written/);
  assert.equal(existsSync(path.join(dir, "dbg.exe")), false);
  assert.equal(judge(row).status, "fail");
});

for (const [name, project, re] of [
  ["a missing .pck", { omit: "pck" }, /dbg\.pck is missing/],
  [
    "a .pck that is not one",
    { omit: "pck", extra: { "NAME.pck": "nope" } },
    /not a Godot game pack/,
  ],
  [
    "a missing template",
    { exportError: "No export template found at the expected path:", exportExit: 1 },
    /export failed: No export template/,
  ],
  ["a failed export", { exportExit: 3 }, /export failed: .*exit code 3/],
  [
    "a script error at start",
    { game: { error: "SCRIPT ERROR: Invalid call." } },
    /1 error\(s\) at start: SCRIPT ERROR/,
  ],
  ["a crash at start", { game: { exit: 139 } }, /stopped with exit code 139/],
])
  test(`${name} fails, with the reason`, async () => {
    const row = await smoke(makeProject(project));
    assert.equal(row.ok, false);
    assert.match(row.reason, re);
    assert.equal(judge(row).status, "fail");
  });

test("a game that never ends is stopped at the time limit", async () => {
  const row = await smoke(makeProject({ game: { hang: true } }), { timeoutMs: 1500 });
  assert.equal(row.ok, null, "a slow start is no failure of the game");
  assert.match(row.reason, /did not finish 120 frames in 1\.5 s/);
});

test("on another system the start is not checked, and that is never a pass", async () => {
  const row = await smoke(makeProject(), { platform: "linux" });
  assert.equal(row.ok, null);
  assert.equal(row.start.status, "not-checked");
  const v = judge(row);
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /windows: built, but start not checked here: it needs Windows/);
});

test("a processor that can't run it, or a project with its messages off, is not judged either", () => {
  const base = { arch: "x86_64", platform: "win32", cpu: "x64" };
  assert.equal(startBlocker(base), null);
  assert.equal(startBlocker({ ...base, cpu: "arm64" }), null, "Windows on ARM runs x64 programs");
  assert.match(startBlocker({ ...base, arch: "arm64" }), /arm64/);
  const projectGodotText = "[application]\nrun/disable_stderr=true\n";
  assert.match(startBlocker({ ...base, projectGodotText }), /turns off/);
});

test("a pack inside the program is found, signed or not, and only when the preset asks for it", () => {
  const { dir } = makeProject();
  const embed = presetOf(PRESET_TEXT.replace("embed_pck=false", "embed_pck=true"));
  const check = (bytes, preset = embed) => {
    writeFileSync(path.join(dir, "g.exe"), bytes);
    return checkWindowsFiles({ dir, exeName: "g.exe", mode: "release", preset });
  };
  const pck = makePck({ "main.tscn.remap": "x" });
  // A program header with one section, "pck", whose data starts at byte 512.
  const pe = Buffer.alloc(512);
  pe.write("MZ");
  pe.writeUInt32LE(64, 60);
  pe.write("PE\0\0", 64);
  pe.writeUInt16LE(1, 70);
  pe.write("pck", 88);
  pe.writeUInt32LE(512, 108);
  const tail = Buffer.alloc(12);
  tail.writeBigUInt64LE(BigInt(pck.length));
  tail.write("GDPC", 8);
  const unsigned = check(Buffer.concat([Buffer.from("MZ...."), pck, tail]));
  assert.deepEqual(unsigned.paths, ["main.tscn.remap"]);
  assert.equal(unsigned.ok, true);
  const signed = check(Buffer.concat([pe, pck, tail, Buffer.from("SIGNATURE")]));
  assert.deepEqual(signed.paths, ["main.tscn.remap"]);
  assert.match(check(pe).problems[0], /neither inside/);
  assert.match(check(Buffer.concat([pe, pck, tail]), presetOf()).problems[0], /g\.pck is missing/);
});

const GDEXT = `[configuration]
entry_symbol = "x"

[libraries]
macos.debug = "res://a/lib.framework"
windows.debug.x86_64 = "res://a/bin/x.debug.dll"
windows.release.x86_64 = "res://a/bin/x.release.dll"
windows.release.arm64 = "res://a/bin/x.arm.dll"

[dependencies]
windows.x86_64 = {
  "res://a/bin/helper.dll" : ""
}
`;

test("the .dll files a GDExtension needs are those of this build type and processor", () => {
  const dlls = (mode, arch) => gdextensionDlls(GDEXT, { mode, arch });
  assert.deepEqual(dlls("release", "x86_64"), ["x.release.dll", "helper.dll"]);
  assert.deepEqual(dlls("debug", "x86_64"), ["x.debug.dll", "helper.dll"]);
  assert.deepEqual(dlls("release", "arm64"), ["x.arm.dll"]);
  const android = '[libraries]\nandroid.debug = "a.so"\n';
  assert.deepEqual(gdextensionDlls(android, { mode: "debug", arch: "x86_64" }), []);
});

test("a missing .dll fails; one beside the program passes", async () => {
  const packed = { "main.tscn.remap": "x", "a/x.gdextension": GDEXT };
  const row = await smoke(makeProject({ packed, extra: { "x.debug.dll": "d" } }));
  assert.equal(row.ok, false);
  assert.match(row.reason, /^helper\.dll is missing/);
  const good = await smoke(
    makeProject({ packed, extra: { "x.debug.dll": "d", "helper.dll": "d" } }),
  );
  assert.equal(good.ok, true, good.reason);
});
