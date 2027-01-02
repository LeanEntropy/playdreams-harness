// The folder that a protected game can write to, against a game that puts links in it (security review
// 2026-12-24). The links are real junctions, which need no special rights; no Godot is started.
import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { spawn, spawnSync } from "./env-child.mjs";
import { copyCaches, lockOf, privateFolder, removeTree } from "./godot-private-folder.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { systemTool } from "./windows-tools.mjs";

function setup(level = async () => {}) {
  const root = makeTempDir("private-");
  const put = (path, text = "x") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const outside = join(root, "outside");
  put(join(outside, "keep.txt"), "precious");
  put(join(outside, "sub/keep.png"), "precious");
  put(join(outside, "shader_cache/secret.bin"), "secret");
  const safe = () => {
    assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "precious");
    assert.equal(readFileSync(join(outside, "sub/keep.png"), "utf8"), "precious");
    assert.equal(readFileSync(join(outside, "shader_cache/secret.bin"), "utf8"), "secret");
  };
  const home = join(root, "home");
  mkdirSync(home);
  const room = () => privateFolder({ home, key: "abc", level });
  return {
    root,
    home,
    outside,
    put,
    safe,
    room,
    link: (at) => symlinkSync(outside, at, "junction"),
  };
}

test("a junction in the folder, or in place of it, is removed and never followed", async () => {
  const s = setup();
  const inside = s.room();
  await inside.prepare();
  s.link(join(inside.folder, "saves"));
  s.link(join(inside.pictures, "deep"));
  await inside.finish({ drew: true });
  assert.equal(existsSync(inside.folder), false);
  s.safe();

  const swapped = s.room();
  await swapped.prepare();
  rmSync(swapped.folder, { recursive: true });
  s.link(swapped.folder);
  await swapped.finish({ drew: true });
  assert.equal(lstatSync(swapped.folder, { throwIfNoEntry: false }), undefined);
  s.safe();
  assert.equal(existsSync(join(s.home, "cache/abc/shader_cache/secret.bin")), false);
});

test("a junction to a volume's own name is no way out either", {
  skip: process.platform !== "win32" && "Windows volumes",
}, async () => {
  const s = setup();
  // Node sees such a junction as a plain folder: its target has no drive letter.
  const { options } = systemTool("icacls");
  const run = (name, args) =>
    spawnSync(join(options.cwd, name), args, { ...options, encoding: "utf8" }).stdout;
  const volume = run("mountvol.exe", [s.root.slice(0, 3), "/L"]).trim();
  assert.match(volume, /^\\\\\?\\Volume\{/);
  const link = (at) =>
    run("cmd.exe", ["/d", "/c", "mklink", "/J", at, volume + s.outside.slice(3)]);
  const inside = s.room();
  await inside.prepare();
  link(join(inside.folder, "saves"));
  assert.equal(lstatSync(join(inside.folder, "saves")).isDirectory(), true);
  await inside.finish({ drew: true });
  assert.equal(existsSync(inside.folder), false);
  s.safe();
  const swapped = s.room();
  await swapped.prepare();
  rmSync(swapped.folder, { recursive: true });
  link(swapped.folder);
  await swapped.finish({ drew: true });
  assert.equal(existsSync(swapped.folder), false);
  s.safe();
});

test("each start gets a new folder, and leftovers of a studio that is gone are swept without following", async () => {
  const s = setup();
  const [a, b] = [s.room(), s.room()];
  assert.notEqual(a.folder, b.folder);
  await a.prepare();
  const parent = dirname(a.folder);
  const [left, linked] = ["abc-999999999-aa", "abc-999999999-bb"].map((n) => join(parent, n));
  s.put(join(left, "x/save.txt"));
  s.link(join(left, "out"));
  s.link(linked);
  await b.prepare();
  assert.deepEqual(
    readdirSync(parent).sort(),
    [a, b].map((r) => r.folder.slice(parent.length + 1)).sort(),
  );
  s.safe();
});

test("a picture is read only when it is the plain file at that place", async () => {
  const s = setup();
  const r = s.room();
  await r.prepare();
  s.put(join(r.pictures, "a.png"), "picture");
  assert.equal((await r.read("a.png")).toString(), "picture");
  assert.equal(await r.read("none.png"), null);
  linkSync(join(s.outside, "keep.txt"), join(r.pictures, "hard.png"));
  assert.equal(await r.read("hard.png"), null, "the same bytes under another name");
  assert.equal(await r.read("../../../../outside/keep.txt"), null);
  rmSync(r.pictures, { recursive: true });
  symlinkSync(join(s.outside, "sub"), r.pictures, "junction");
  assert.equal(await r.read("keep.png"), null);
  s.safe();
});

test("shader caches survive a restart, saves do not, and nothing linked is copied", async () => {
  const s = setup();
  const a = s.room();
  await a.prepare();
  s.put(join(a.folder, "app/shader_cache/one/s.cache"), "shader");
  s.put(join(a.folder, "app/save.txt"));
  s.link(join(a.folder, "app/vulkan"));
  linkSync(join(s.outside, "keep.txt"), join(a.folder, "app/shader_cache/hard.cache"));
  await a.finish({ drew: true });
  const b = s.room();
  await b.prepare();
  assert.equal(readFileSync(join(b.folder, "app/shader_cache/one/s.cache"), "utf8"), "shader");
  assert.deepEqual(readdirSync(join(b.folder, "app")), ["shader_cache"]);
  assert.deepEqual(readdirSync(join(b.folder, "app/shader_cache")), ["one"]);
  await copyCaches(join(s.root, "none"), b.folder);
  removeTree(join(s.root, "none"));
  s.safe();
});

test("the folder is filled before it is opened, so a link planted at once changes nothing", async () => {
  const steps = [];
  let s;
  // Another protected game that waits for the moment the folder can be written to.
  const level = async (folder, to) => {
    steps.push([
      to,
      existsSync(join(folder, "pictures")),
      existsSync(join(folder, "app/shader_cache/a")),
    ]);
    if (to !== "low") return;
    rmSync(join(folder, "app"), { recursive: true });
    s.link(join(folder, "app"));
  };
  s = setup(level);
  s.put(join(s.home, "cache/abc/app/shader_cache/a"), "kept");
  const r = s.room();
  await r.prepare();
  assert.deepEqual(steps, [["low", true, true]]);
  assert.equal(
    existsSync(join(s.outside, "shader_cache/a")),
    false,
    "nothing was written through it",
  );
  await r.finish({ drew: true });
  assert.equal(steps[1][0], "normal", "closed before anything is copied or removed");
  s.safe();
});

test("a folder is not made below a link, and caches of a game that crashed are dropped", async () => {
  const s = setup();
  const r = s.room();
  await r.prepare();
  s.put(join(r.folder, "app/shader_cache/a"), "x");
  await r.finish({ drew: true });
  const again = s.room();
  await again.prepare();
  await again.finish({ drew: true, died: true });
  assert.equal(existsSync(join(s.home, "cache/abc")), false);
  const late = s.room();
  rmSync(join(s.home, "private"), { recursive: true });
  s.link(join(s.home, "private"));
  await assert.rejects(late.prepare(), /plain folder/);
  assert.deepEqual(readdirSync(s.outside).sort(), ["keep.txt", "shader_cache", "sub"]);
});

test("a leftover is swept only when its helper has ended too", {
  skip: process.platform !== "win32" && "Windows locks",
}, async () => {
  const s = setup();
  await s.room().prepare();
  const left = join(s.home, "private/abc-999999999-aa");
  s.put(join(left, "save.txt"));
  const { file, options } = systemTool("powershell");
  const hold =
    "$f = [IO.File]::Open($env:LOCK, 'Create', 'Write', 'None'); 'held'; [Console]::In.ReadLine()";
  const helper = spawn(file, ["-NoProfile", "-Command", hold], {
    ...options,
    env: { ...options.env, LOCK: lockOf(left) },
  });
  await new Promise((r) => helper.stdout.once("data", r));
  await s.room().prepare();
  assert.equal(existsSync(join(left, "save.txt")), true);
  const ended = new Promise((r) => helper.once("close", r));
  helper.stdin.end("\n");
  await ended;
  await s.room().prepare();
  assert.deepEqual([existsSync(left), existsSync(lockOf(left))], [false, false]);
});

test("a program at low integrity gets the folder and not its parent", {
  skip: process.platform !== "win32" && "Windows only",
}, async () => {
  const s = setup();
  const r = privateFolder({ home: s.home, key: "abc" });
  await r.prepare();
  const { file, options } = systemTool("icacls");
  const levels = (path) => spawnSync(file, [path], { ...options, encoding: "utf8" }).stdout;
  assert.match(levels(r.folder), /Low Mandatory Level|\(NW\)/);
  assert.match(levels(r.pictures), /Low Mandatory Level|\(NW\)/);
  assert.doesNotMatch(levels(dirname(r.folder)), /\(NW\)/);
  s.put(join(r.folder, "made/by/game.txt"));
  await r.finish();
  assert.equal(existsSync(r.folder), false);
});
