import assert from "node:assert/strict";
import { test } from "node:test";
import {
  escapeCmdArgument,
  escapeCmdCommand,
  resolvePosixCommand,
  resolveWinCommand,
  winLaunch,
} from "./win-cmd.mjs";

// Expected strings follow cross-spawn's lib/util/escape.js (qntm.org/cmd): backslashes before a quote
// or the end doubled, `"` → `\"`, the whole argument quoted, then every cmd metacharacter caret-escaped
// (twice for a .cmd/.bat that re-parses %*).
test("escapeCmdArgument: quotes, backslashes and every metacharacter", () => {
  assert.equal(escapeCmdArgument("plain"), '^"plain^"');
  assert.equal(escapeCmdArgument('x" & whoami & rem "'), '^"x\\^"^ ^&^ whoami^ ^&^ rem^ \\^"^"');
  assert.equal(escapeCmdArgument("%OPENAI_API_KEY%"), '^"^%OPENAI_API_KEY^%^"');
  assert.equal(escapeCmdArgument("!V!"), '^"^!V^!^"');
  assert.equal(escapeCmdArgument("a|b<c>d^e"), '^"a^|b^<c^>d^^e^"');
  assert.equal(escapeCmdArgument("trail\\"), '^"trail\\\\^"');
  assert.equal(escapeCmdArgument('b\\"q'), '^"b\\\\\\^"q^"');
  assert.equal(escapeCmdArgument(""), '^"^"');
});

test("escapeCmdArgument: the double pass for a .cmd/.bat shim escapes the carets again", () => {
  assert.equal(escapeCmdArgument("%K%", true), '^^^"^^^%K^^^%^^^"');
  assert.equal(escapeCmdArgument("a&b", true), '^^^"a^^^&b^^^"');
});

test("escapeCmdCommand caret-escapes metacharacters in the command path", () => {
  assert.equal(escapeCmdCommand("C:\\a b\\x&y.cmd"), "C:\\a^ b\\x^&y.cmd");
});

const fakeFs = (files) => ({ existsSync: (p) => files.has(p.toLowerCase()) });

test("resolveWinCommand: PATH × PATHEXT, case-insensitive Path key, no cwd lookup", () => {
  const fs = fakeFs(new Set(["c:\\tools\\npm.cmd", "c:\\bin\\node.exe", ".\\evil.cmd"]));
  const env = { Path: "C:\\bin;C:\\tools", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  assert.equal(resolveWinCommand("npm", { env, fs }), "C:\\tools\\npm.cmd");
  assert.equal(resolveWinCommand("node", { env, fs }), "C:\\bin\\node.exe");
  assert.equal(resolveWinCommand("evil", { env, fs }), null);
  assert.equal(resolveWinCommand("C:\\tools\\npm", { env, fs }), "C:\\tools\\npm.cmd");
});

test("resolveWinCommand: relative PATH entries and relative command paths never resolve", () => {
  const fs = fakeFs(new Set(["evil.cmd", ".\\evil.cmd", "tools\\evil.cmd", "c:\\abs\\ok.cmd"]));
  for (const PATH of [".", "", ";", "tools", ".;tools", "..\\x"])
    assert.equal(resolveWinCommand("evil", { env: { PATH }, fs }), null, `PATH=${PATH}`);
  for (const cmd of [".\\evil", "tools\\evil", "tools/evil.cmd", "..\\tools\\evil", "\\evil"])
    assert.equal(resolveWinCommand(cmd, { env: { PATH: "C:\\abs" }, fs }), null, cmd);
  assert.equal(resolveWinCommand("ok", { env: { PATH: "tools;C:\\abs" }, fs }), "C:\\abs\\ok.cmd");
  assert.equal(resolveWinCommand("C:\\abs\\ok", { env: {}, fs }), "C:\\abs\\ok.cmd");
});

test("resolveWinCommand: a PATH hit whose REAL path is inside the canonical cwd is skipped", () => {
  const files = new Set(["c:\\trusted\\npm.cmd", "c:\\sys\\npm.cmd"]);
  const real = { "c:\\trusted\\npm.cmd": "C:\\repo\\npm.cmd", "c:\\repo": "C:\\repo" };
  const fs = {
    existsSync: (p) => files.has(p.toLowerCase()),
    realpathSync: { native: (p) => real[p.toLowerCase()] ?? p },
  };
  const env = { PATH: "C:\\trusted;C:\\sys" };
  assert.equal(resolveWinCommand("npm", { env, fs, cwd: "C:\\repo" }), "C:\\sys\\npm.cmd");
  assert.equal(resolveWinCommand("npm", { env, fs, cwd: "C:\\other" }), "C:\\trusted\\npm.cmd");
});

test("resolvePosixCommand: only absolute PATH entries and absolute paths", () => {
  const files = new Set(["/usr/bin/npm", "evil", "./evil", "tools/evil"]);
  const fs = {
    statSync: (p) => {
      if (!files.has(p)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { isFile: () => true };
    },
  };
  for (const PATH of [".", "", "tools", ".:tools", "::"])
    assert.equal(resolvePosixCommand("evil", { env: { PATH }, fs }), null, `PATH=${PATH}`);
  for (const cmd of ["./evil", "tools/evil"])
    assert.equal(resolvePosixCommand(cmd, { env: { PATH: "/usr/bin" }, fs }), null, cmd);
  assert.equal(resolvePosixCommand("npm", { env: { PATH: ".:/usr/bin" }, fs }), "/usr/bin/npm");
  assert.equal(resolvePosixCommand("/usr/bin/npm", { env: {}, fs }), "/usr/bin/npm");
});

test("winLaunch: .exe spawns directly; .cmd goes through cmd.exe /d /s /c with verbatim args", () => {
  const fs = fakeFs(new Set(["c:\\tools\\npm.cmd", "c:\\bin\\node.exe"]));
  const env = { PATH: "C:\\bin;C:\\tools", PATHEXT: ".EXE;.CMD" };
  const exe = winLaunch("node", ["%K%"], { env, fs, comspec: "C:\\W\\cmd.exe" });
  assert.deepEqual(exe, { file: "C:\\bin\\node.exe", args: ["%K%"], options: {} });
  const cmd = winLaunch("npm", ["a&b"], { env, fs, comspec: "C:\\W\\cmd.exe" });
  assert.equal(cmd.file, "C:\\W\\cmd.exe");
  assert.deepEqual(cmd.args, ["/d", "/s", "/c", '"C:\\tools\\npm.cmd ^^^"a^^^&b^^^""']);
  assert.deepEqual(cmd.options, { windowsVerbatimArguments: true });
  // not on PATH → no file: spawning the bare name would let libuv search the cwd first
  assert.equal(winLaunch("evil", [], { env, fs }).file, null);
});

test("escapesDir: `..name` is a child dir, `..` and `../x` escape", async () => {
  const { escapesDir } = await import("./win-cmd.mjs");
  const { win32, posix } = await import("node:path");
  assert.equal(escapesDir("..x\\bin", win32), false);
  assert.equal(escapesDir("..\\bin", win32), true);
  assert.equal(escapesDir("..", win32), true);
  assert.equal(escapesDir("..x/bin", posix), false);
  assert.equal(escapesDir("../bin", posix), true);
  assert.equal(escapesDir("/abs", posix), true);
});
