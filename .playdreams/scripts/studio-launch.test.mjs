import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fakeWinFs } from "./lib/fake-win-fs.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { escapeCmdArgument, escapeCmdCommand } from "./lib/win-cmd.mjs";
import { argvProblem, launchArgv, resolveClaude, runLauncher } from "./studio-launch.mjs";

const FLAG = ["--dangerously-load-development-channels", "server:playdreams"];

// A PATH dir holding the named files, outside any cwd the resolver refuses.
function binDir(names) {
  const dir = makeTempDir("studio-launch-");
  const bin = nodePath.join(dir, "bin");
  mkdirSync(bin);
  for (const n of names) writeFileSync(nodePath.join(bin, n), "");
  return { bin, cwd: nodePath.join(dir, "project") };
}

function fakeSpawn(exitCode = 0) {
  const calls = [];
  const impl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    setImmediate(() => child.emit("exit", exitCode, null));
    return child;
  };
  return { impl, calls };
}

test("studio-launch builds argv [--dangerously-load-development-channels, server:playdreams, ...passthrough]", () => {
  assert.deepEqual(launchArgv([]), FLAG);
  assert.deepEqual(launchArgv(["--resume", "abc"]), [...FLAG, "--resume", "abc"]);
  assert.deepEqual(launchArgv(["--resume", "abc"], { channel: false }), ["--resume", "abc"]);
});

test("studio-launch refuses a leading plain word or a bare -- (the channel list would eat them)", async () => {
  assert.equal(argvProblem([]), null);
  assert.equal(argvProblem(["--resume", "abc", "hello there"]), null);
  assert.match(argvProblem(["hello"]), /channel name/);
  assert.match(argvProblem(["--continue", "--", "x"]), /bare "--"/);
  const spawn = fakeSpawn();
  const out = [];
  const code = await runLauncher({
    argv: ["hello"],
    spawnImpl: spawn.impl,
    log: (s) => out.push(s),
  });
  assert.equal(code, 1);
  assert.equal(spawn.calls.length, 0, "nothing started");
});

test("studio-launch without the channel: no flag pair, no marker, extra env, onChild at spawn", async () => {
  const win = process.platform === "win32";
  const { bin, cwd } = binDir([win ? "claude.exe" : "claude"]);
  const env = { PATH: bin, PATHEXT: ".COM;.EXE;.BAT;.CMD", PLAYDREAMS_CHANNEL_FLAG: "1" };
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    setImmediate(() => {
      child.emit("spawn");
      child.emit("exit", 0, null);
    });
    return child;
  };
  const seen = [];
  const code = await runLauncher({
    ...{ argv: ["prompt only"], env, platform: process.platform, cwd, spawnImpl },
    ...{ channel: false, extraEnv: { PLAYDREAMS_STUDIO_LAUNCH: "3.abc" }, log: () => {} },
    onChild: (c) => seen.push(c),
  });
  assert.equal(code, 0);
  assert.deepEqual(calls[0].args, ["prompt only"]);
  assert.equal(calls[0].opts.env.PLAYDREAMS_CHANNEL_FLAG, undefined);
  assert.equal(calls[0].opts.env.PLAYDREAMS_STUDIO_LAUNCH, "3.abc");
  assert.equal(seen.length, 1);
});

test("studio-launch spawns the resolved claude with that argv, stdio inherit, no shell, and forwards the exit code", async () => {
  const win = process.platform === "win32";
  const { bin, cwd } = binDir([win ? "claude.exe" : "claude"]);
  const env = win ? { PATH: bin, PATHEXT: ".COM;.EXE;.BAT;.CMD" } : { PATH: bin };
  const spawn = fakeSpawn(7);
  const out = [];
  const code = await runLauncher({
    argv: ["--continue"],
    env,
    platform: process.platform,
    cwd,
    spawnImpl: spawn.impl,
    log: (s) => out.push(s),
  });
  assert.equal(code, 7);
  assert.equal(spawn.calls.length, 1);
  const [call] = spawn.calls;
  assert.equal(call.cmd, nodePath.join(bin, win ? "claude.exe" : "claude"));
  assert.deepEqual(call.args, [...FLAG, "--continue"]);
  assert.equal(call.opts.stdio, "inherit");
  assert.ok(!call.opts.shell, "never shell: true");
  assert.deepEqual(
    call.opts.env,
    { ...env, PLAYDREAMS_CHANNEL_FLAG: "1" },
    "the channel-flag marker",
  );
  assert.equal(env.PLAYDREAMS_CHANNEL_FLAG, undefined, "the caller env is not mutated");
});

test("studio-launch resolves claude without a shell: a real claude.exe beats an earlier .cmd shim", () => {
  // An in-memory Windows disk: drive paths do not exist on a POSIX one.
  const fs = fakeWinFs({
    "C:\\npm\\claude.cmd": "",
    "C:\\npm\\claude.ps1": "",
    "C:\\npm\\claude": "",
    "C:\\bin\\claude.exe": "",
  });
  const env = { PATH: "C:\\npm;C:\\bin", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const hit = resolveClaude({ env, platform: "win32", fs, cwd: "C:\\project" });
  assert.deepEqual(hit, { kind: "exe", file: "C:\\bin\\claude.exe" });
});

test("studio-launch resolves claude without a shell: only a .ps1 shim prints the exact command and exits 0 without spawning", async () => {
  const fs = fakeWinFs({ "C:\\npm\\claude.ps1": "" });
  const cwd = "C:\\project";
  const env = { PATH: "C:\\npm", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  assert.equal(resolveClaude({ env, platform: "win32", fs, cwd }).kind, "shim");
  const spawn = fakeSpawn();
  const out = [];
  const code = await runLauncher({
    argv: ["--model", "opus"],
    env,
    platform: "win32",
    fs,
    cwd,
    spawnImpl: spawn.impl,
    log: (s) => out.push(s),
  });
  assert.equal(code, 0);
  assert.equal(spawn.calls.length, 0, "a .ps1 is never spawned");
  assert.ok(
    out.some((l) =>
      l.includes("claude --dangerously-load-development-channels server:playdreams --model opus"),
    ),
    out.join("\n"),
  );
});

test("studio-launch with no claude on PATH exits 1 without spawning", async () => {
  const { cwd } = binDir([]);
  const spawn = fakeSpawn();
  const out = [];
  const code = await runLauncher({
    argv: [],
    env: { PATH: "" },
    platform: "linux",
    cwd,
    spawnImpl: spawn.impl,
    log: (s) => out.push(s),
  });
  assert.equal(code, 1);
  assert.equal(spawn.calls.length, 0);
  assert.match(out.join("\n"), /claude.*not found/i);
});

// --- Windows npm-shim chain, on an injected in-memory fs so it runs on every OS. ---
const NPM = "C:\\Users\\u\\AppData\\Roaming\\npm";
const SHIM = `${NPM}\\claude.cmd`;
const NODE = "C:\\Program Files\\nodejs\\node.exe";
const CLI = "node_modules\\@anthropic-ai\\claude-code\\cli.js";
const WIN_ENV = { PATH: `C:\\Windows\\System32;${NPM}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
const npmShim = (rel) => `@ECHO off\r\nCALL :find_dp0\r\n"%_prog%"  "%dp0%\\${rel}" %*\r\n`;

// Each step either fails to start ("error") or exits with the given code.
function scriptedSpawn(steps) {
  const calls = [];
  const impl = (cmd, args, opts) => {
    const step = steps[calls.length] ?? 0;
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    setImmediate(() => {
      if (step === "error") child.emit("error", new Error("spawn EACCES"));
      else child.emit("exit", step, null);
    });
    return child;
  };
  return { impl, calls };
}

const runWin = (fs, spawn, argv = ["--continue"], out = []) =>
  runLauncher({
    argv,
    env: WIN_ENV,
    platform: "win32",
    fs,
    cwd: "C:\\projects\\game",
    execPath: NODE,
    spawnImpl: spawn.impl,
    log: (s) => out.push(s),
  });

test("studio-launch on Windows spawns an npm shim's cli.js target with node directly, no cmd.exe", async () => {
  const fs = fakeWinFs({ [SHIM]: npmShim(CLI), [`${NPM}\\${CLI}`]: "" });
  const spawn = scriptedSpawn([3]);
  assert.equal(await runWin(fs, spawn), 3);
  assert.equal(spawn.calls.length, 1);
  const [call] = spawn.calls;
  assert.equal(call.cmd, NODE);
  assert.deepEqual(call.args, [`${NPM}\\${CLI}`, ...FLAG, "--continue"]);
  assert.equal(call.opts.shell, false);
  assert.equal(call.opts.env.PLAYDREAMS_CHANNEL_FLAG, "1");
});

test("studio-launch on Windows falls back from a failed shim target to the fixed cmd.exe line", async () => {
  const fs = fakeWinFs({ [SHIM]: npmShim(CLI), [`${NPM}\\${CLI}`]: "" });
  const spawn = scriptedSpawn(["error", 0]);
  assert.equal(await runWin(fs, spawn), 0);
  assert.equal(spawn.calls.length, 2);
  assert.equal(spawn.calls[0].cmd, NODE);
  const cmd = spawn.calls[1];
  assert.match(cmd.cmd, /cmd\.exe$/i);
  assert.deepEqual(cmd.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(cmd.opts.windowsVerbatimArguments, true);
  assert.equal(cmd.opts.shell, false);
  assert.equal(cmd.opts.env.PLAYDREAMS_CHANNEL_FLAG, "1");
});

test("studio-launch on Windows sends a foreign .cmd straight to the cmd.exe line, every argument caret-escaped twice", async () => {
  const fs = fakeWinFs({ [SHIM]: '@echo off\r\n"C:\\Tools\\claude.exe" %*\r\n' });
  const nasty = [
    "--append-system-prompt",
    "a b",
    'say "hi"',
    "%USERPROFILE%",
    "x^y",
    "a&calc",
    "bang!",
  ];
  const spawn = scriptedSpawn([0]);
  assert.equal(await runWin(fs, spawn, nasty), 0);
  assert.equal(spawn.calls.length, 1);
  const line = spawn.calls[0].args[3];
  const expected = [
    escapeCmdCommand(SHIM),
    ...[...FLAG, ...nasty].map((a) => escapeCmdArgument(a, true)),
  ];
  assert.equal(line, `"${expected.join(" ")}"`);
  // Literal spot checks of the double escape, independent of the helper.
  assert.ok(line.includes('^^^"a^^^ b^^^"'), line);
  assert.ok(line.includes('^^^"say^^^ \\^^^"hi\\^^^"^^^"'), line);
  assert.ok(line.includes("^^^%USERPROFILE^^^%"), line);
  assert.ok(line.includes("x^^^^y"), line);
  assert.ok(line.includes("a^^^&calc"), line);
  assert.ok(line.includes("bang^^^!"), line);
  for (const m of line.slice(1, -1).matchAll(/[%&!]/g))
    assert.equal(line[m.index], "^", `unescaped ${m[0]} at ${m.index}: ${line}`);
});

test("studio-launch on Windows prints the command and exits 1 when every attempt fails to start", async () => {
  const fs = fakeWinFs({ [SHIM]: npmShim(CLI), [`${NPM}\\${CLI}`]: "" });
  const spawn = scriptedSpawn(["error", "error"]);
  const out = [];
  assert.equal(await runWin(fs, spawn, ["--model", "opus"], out), 1);
  assert.equal(spawn.calls.length, 2);
  assert.ok(
    out.some((l) =>
      l.includes("claude --dangerously-load-development-channels server:playdreams --model opus"),
    ),
    out.join("\n"),
  );
});

test("studio-launch on Windows never resolves claude from the cwd", async () => {
  const cwd = "C:\\projects\\game";
  const fs = fakeWinFs({ [`${cwd}\\claude.cmd`]: npmShim(CLI), [`${cwd}\\${CLI}`]: "" });
  const spawn = scriptedSpawn([0]);
  const out = [];
  const code = await runLauncher({
    argv: [],
    env: { PATH: `${cwd};C:\\Windows`, PATHEXT: ".CMD" },
    platform: "win32",
    fs,
    cwd,
    spawnImpl: spawn.impl,
    log: (s) => out.push(s),
  });
  assert.equal(code, 1);
  assert.equal(spawn.calls.length, 0);
});
