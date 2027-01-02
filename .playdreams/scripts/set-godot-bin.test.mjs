import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide } from "../hooks/block-secret-reads.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { setGodotBin } from "./set-godot-bin.mjs";

const SECRET = "never-shown-1234";
const FILE = ".env"; // a fixture's own, made here
const execFn = () => "4.7.1.stable.official.abc";
function project(text) {
  const root = makeTempDir("set-godot-bin-");
  mkdirSync(join(root, "Godot 4.7"));
  const bin = join(root, "Godot 4.7", "godot.exe");
  writeFileSync(bin, "");
  if (text !== undefined) writeFileSync(join(root, FILE), text);
  return { root, bin, read: () => readFileSync(join(root, FILE), "utf8") };
}

test("changes the one line and keeps every other byte", () => {
  const p = project(
    `# keys\r\nOPENAI_API_KEY=${SECRET}\r\nGODOT_BIN=GODOT_BIN=C:/old.exe\r\n\r\nX= 1 `,
  );
  const r = setGodotBin({ root: p.root, path: p.bin, execFn });
  assert.equal(r.ok, true, r.message);
  assert.equal(p.read(), `# keys\r\nOPENAI_API_KEY=${SECRET}\r\nGODOT_BIN="${p.bin}"\r\n\r\nX= 1 `);
  assert.match(r.message, /Godot 4\.7\.1/);
  assert.doesNotMatch(r.message, new RegExp(SECRET));
  assert.deepEqual(readdirSync(p.root).sort(), [FILE, "Godot 4.7"], "no copy or lock is left");
});

test("a pasted name, quotes and spaces around the path are taken off", () => {
  const p = project("");
  for (const path of [`GODOT_BIN=${p.bin}`, `GODOT_BIN=GODOT_BIN="${p.bin}"`, ` "${p.bin}" `]) {
    assert.equal(setGodotBin({ root: p.root, path, execFn }).ok, true);
    assert.ok(p.read().includes(`GODOT_BIN="${p.bin}"`));
  }
});

test("no file yet: it is made with this one line", () => {
  const p = project();
  assert.equal(setGodotBin({ root: p.root, path: p.bin, execFn }).ok, true);
  assert.equal(p.read().trim(), `GODOT_BIN="${p.bin}"`);
});

test("a missing program, a folder, a file that is not Godot, no path: refused, nothing written", () => {
  const p = project("A=1\n");
  const bad = [
    [join(p.root, "gone.exe"), execFn, /does not exist: .*gone\.exe/],
    [join(p.root, "Godot 4.7"), execFn, /is a folder/],
    [p.bin, () => "hello", /is not a Godot program/],
    ["", execFn, /usage/],
    [`${p.bin}\nEVIL=1`, execFn, /one line/],
  ];
  for (const [path, fn, why] of bad) {
    const r = setGodotBin({ root: p.root, path, execFn: fn });
    assert.equal(r.ok, false);
    assert.match(r.message, why);
  }
  assert.equal(p.read(), "A=1\n");
});

test("a file git could commit is not written", () => {
  const p = project("A=1\n");
  spawnSync("git", ["init", "-q"], { cwd: p.root, windowsHide: true });
  const r = setGodotBin({ root: p.root, path: p.bin, execFn });
  assert.equal(r.ok, false);
  assert.match(r.message, /ignore/i);
  assert.equal(p.read(), "A=1\n");
});

test("the command line: a refusal exits 1 and prints no other line of the file", () => {
  const p = project(`K=${SECRET}\n`);
  const cli = fileURLToPath(new URL("./set-godot-bin.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [cli, join(p.root, "gone.exe")], {
    cwd: p.root,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, HARNESS_PROJECT_DIR: p.root },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /does not exist/);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET));
  assert.ok(existsSync(join(p.root, FILE)));
});

test("the secret guard allows this command, and still refuses the file itself", () => {
  const ask = (tool_name, command) => decide({ tool_name, tool_input: { command } });
  const allowed = (d) => !d || d.decision === "allow" || d.block === false;
  const path = '"C:/Program Files/Godot/Godot_v4.7.1-stable_win64.exe"';
  for (const tool of ["Bash", "PowerShell"]) {
    const run = `node .playdreams/scripts/set-godot-bin.mjs ${path}`;
    assert.ok(allowed(ask(tool, run)), `${tool}: ${run}`);
    assert.ok(!allowed(ask(tool, `${run}; cat .env`)), `${tool}: with a read behind it`);
    assert.ok(!allowed(ask(tool, "cat .env")));
  }
  assert.ok(
    allowed(
      ask("Bash", `node "$HARNESS_PROJECT_DIR/.playdreams/scripts/set-godot-bin.mjs" ${path}`),
    ),
  );
});
