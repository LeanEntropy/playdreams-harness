// The protected start around a stand-in for its Windows helper: what is taken from the helper, what
// from the program, and when it counts as closed. The real helper runs in characters-godot-preview-live.test.mjs.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  eachLine,
  previewHome,
  protectedStart,
  quoteArg,
  withoutSecrets,
} from "./godot-protected-start.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { systemTool } from "./windows-tools.mjs";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const GONE = 2 ** 30; // no such process
// Off Windows a stand-in for its system folder, so the same checks run there.
const windowsTool = (name) =>
  systemTool(
    name,
    process.platform === "win32"
      ? {}
      : { root: () => "C:\\Windows", stat: () => ({ isFile: () => true }) },
  );

function setup(over = {}) {
  const home = makeTempDir("protected-");
  const lines = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    kill() {
      child.killed = true;
    },
  });
  const calls = [];
  const program = protectedStart({
    bin: "C:\\Godot\\godot.exe",
    args: ["--path", "C:\\My Game\\"],
    folder: join(home, "private"),
    home,
    platform: "win32",
    tool: windowsTool,
    prepare: async () => {},
    onLine: (l) => lines.push(l),
    spawnFn(cmd, args, options) {
      const file = args[args.indexOf("-CmdFile") + 1];
      calls.push({ cmd, args, options, file, command: readFileSync(file, "utf8") });
      return child;
    },
    ...over,
  });
  return { home, lines, child, calls, program };
}

test("the command goes through a file outside the private folder, and the user folder moves into it", async () => {
  const s = setup();
  await tick();
  const [{ cmd, options, file, command, args }] = s.calls;
  const system = windowsTool("powershell");
  assert.deepEqual([cmd, options.cwd], [system.file, system.options.cwd], "never a bare name");
  assert.equal(
    cmd.toLowerCase().endsWith("\\system32\\windowspowershell\\v1.0\\powershell.exe"),
    true,
  );
  assert.equal(command, '"C:\\Godot\\godot.exe" "--path" "C:\\My Game\\\\"');
  assert.equal(file.startsWith(join(s.home, "private")), false);
  assert.equal(args[args.indexOf("-Dll") + 1].startsWith(join(s.home, "helper-")), true);
  assert.equal(options.env.APPDATA, process.env.APPDATA, "PowerShell keeps the user's own");
  assert.equal(args[args.indexOf("-UserFolder") + 1], join(s.home, "private"));
  s.child.stdout.write('[HELPER] {"pid":7}\n[HELPER] {"pid":8}\nhello\n');
  assert.deepEqual(await s.program.ready, { pid: 7 });
  await tick();
  assert.deepEqual(s.lines, ['[HELPER] {"pid":8}', "hello"], "only the first line is the helper's");
  assert.equal(existsSync(file), false);
  assert.deepEqual(readdirSync(s.home), []);
});

test("a helper that cannot protect the program reports why, and nothing runs", async () => {
  const s = setup();
  await tick();
  s.child.stdout.write('[HELPER] {"error":"low integrity: Access is denied"}\n');
  assert.equal((await s.program.ready).error, "low integrity: Access is denied");
  const other = setup({ platform: "linux" });
  assert.match((await other.program.ready).error, /Windows only/);
  assert.equal(other.calls.length, 0);
  const locked = setup({
    prepare: async () => {
      throw Error("the private folder could not be prepared");
    },
  });
  assert.match((await locked.program.ready).error, /private folder/);
  assert.equal(locked.calls.length, 0);
});

test("without Windows' own PowerShell nothing is made or started", async () => {
  let made = 0;
  const s = setup({
    prepare: async () => made++,
    tool: () => {
      throw Error("Windows' own powershell was not found");
    },
  });
  assert.match((await s.program.ready).error, /was not found/);
  assert.deepEqual([made, s.calls.length], [0, 0]);
});

test("the helper is never loaded from a folder that the environment names", () => {
  const { LOCALAPPDATA, USERPROFILE } = process.env;
  const before = previewHome();
  Object.assign(process.env, { LOCALAPPDATA: "C:\\game", USERPROFILE: "C:\\game" });
  try {
    assert.equal(previewHome(), before);
  } finally {
    Object.assign(process.env, { LOCALAPPDATA, USERPROFILE });
  }
});

test("no folder when Windows does not say who the user is", () => {
  const refuses = () => {
    throw new Error("uv_os_get_passwd returned ENOMEM"); // seen inside Codex's sandbox
  };
  assert.equal(previewHome(refuses), null);
});

test("closed only when the helper says that nothing is left", async () => {
  const s = setup({ closeMs: 40 });
  await tick();
  s.child.stdout.write(`[HELPER] {"pid":${GONE}}\n`);
  await s.program.ready;
  assert.equal(await s.program.close(), false);
  assert.equal(s.child.killed, true, "the job closes with its helper");
  s.child.emit("close", null);
  assert.deepEqual(await s.program.closed, { crashed: true, confirmed: false });
  assert.equal(await s.program.close(), true);
  for (const [code, crashed] of [
    [0, false],
    [10, true],
  ]) {
    const t = setup();
    await tick();
    t.child.stdout.write(`[HELPER] {"pid":${GONE}}\n`);
    await t.program.ready;
    t.child.emit("close", code);
    assert.deepEqual(await t.program.closed, { crashed, confirmed: true });
  }
});

test("an endless line from the game does not fill the studio's memory", () => {
  const stream = new PassThrough();
  const lines = [];
  eachLine(stream, (l) => lines.push(l), 8);
  for (const part of ["ab", "c\r\n", "x".repeat(50), "y".repeat(50), "z\nlast\n"])
    stream.write(part);
  assert.deepEqual(lines, ["abc", "xxxxxxxx", "last"]);
});

test("arguments are quoted for Windows, and one that cannot be is refused", () => {
  assert.equal(quoteArg("a b"), '"a b"');
  assert.throws(() => quoteArg('a" --script "b'));
});

test("the game's environment has no keys or tokens in it", () => {
  const env = { PATH: "p", MY_API_KEY: "k", Some_Token: "t", DB_PASSWORD: "x", APPDATA: "a" };
  assert.deepEqual(withoutSecrets(env), { PATH: "p", APPDATA: "a" });
});
