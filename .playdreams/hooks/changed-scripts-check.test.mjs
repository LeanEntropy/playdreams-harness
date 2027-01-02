// The turn-end check of changed Godot scripts: a script a SHELL command wrote never passes the
// write-time hook, so the Stop dispatcher compares it with the last commit and warns.
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveHarnessVersion } from "../scripts/harness-status.mjs";
import { execFileSync, spawnSync } from "../scripts/lib/env-child.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const VERSION = resolveHarnessVersion(resolve(HOOKS, "..", ".."));
const OLD_LINE = "onready var hud = $Hud"; // Godot 3
const GOOD = "extends Node\n\nfunc _ready() -> void:\n\tpass\n";
const core = async (cwd, o = {}) =>
  (await import("./changed-scripts-check.mjs")).checkChangedScripts({ cwd, ...o });

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
function commitAll(root) {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--no-verify", "-m", "x");
}
function project(files = {}, { repo = true } = {}) {
  const root = makeTempDir("changed-scripts-");
  put(root, "project.godot", 'config_version=5\n\n[autoload]\n\nGameState="*res://g.gd"\n');
  put(root, ".gitignore", ".playdreams/var/\n.playdreams/harness-version.json\n");
  put(root, ".playdreams/harness-version.json", JSON.stringify({ version: VERSION }));
  put(root, ".playdreams/var/state/post-steps.json", JSON.stringify({ ok: true, commit: null }));
  put(
    root,
    ".playdreams/var/state/update-check.json",
    JSON.stringify({ checkedAt: new Date().toISOString() }),
  );
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  if (repo) {
    git(root, "init", "-q");
    git(root, "config", "core.autocrlf", "false");
    commitAll(root);
  }
  return root;
}
function endTurn(root) {
  const env = { ...process.env, HARNESS_TELEMETRY: "0" };
  delete env.HARNESS_NOTICE_FORCE;
  delete env.HARNESS_PROJECT_DIR;
  const r = spawnSync(process.execPath, [join(HOOKS, "stop-dispatch.mjs")], {
    cwd: root,
    env,
    input: JSON.stringify({ session_id: "s1", cwd: root }),
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stderr, /GATE ERROR/);
  return r.stdout ? JSON.parse(r.stdout) : {};
}

test("a shell-written script with old syntax is named in the very first turn, and only once", () => {
  const root = project({ "scripts/old.gd": GOOD });
  put(root, "scripts/player.gd", `extends Node\n${OLD_LINE}\n`);
  const first = endTurn(root);
  assert.equal(first.decision, undefined, "a warning never blocks");
  assert.match(first.systemMessage ?? "", /scripts\/player\.gd:2 \[gdscript\/onready-annotation\]/);
  assert.doesNotMatch(endTurn(root).systemMessage ?? "", /player\.gd/);
});

test("an old finding on a line nobody changed is never reported, CRLF checkouts and moves included", async () => {
  const legacy = `extends Node\n${OLD_LINE}\n`;
  const root = project({ "a.gd": legacy, "b.gd": legacy, "old/c.gd": legacy });
  put(root, "a.gd", `${legacy}var hp: int = 3\n`);
  put(root, "b.gd", `${legacy}var hp: int = 3\n`.replaceAll("\n", "\r\n"));
  mkdirSync(join(root, "new"));
  renameSync(join(root, "old/c.gd"), join(root, "new/c.gd"));
  assert.deepEqual(await core(root), {});
  git(root, "add", "-A");
  assert.deepEqual(await core(root), {}, "a staged move");
  appendFileSync(join(root, "a.gd"), "export var speed = 3\n");
  const { notice } = await core(root);
  assert.match(notice, /a\.gd:4 \[gdscript\/export-annotation\]/);
  assert.doesNotMatch(notice, /onready/);
});

test("`# validate-allow:` is respected; the harness's own scripts are not checked", async () => {
  const root = project();
  put(root, "a.gd", `extends Node\n${OLD_LINE} # validate-allow: gdscript/onready-annotation\n`);
  put(root, ".playdreams/code-templates/x.gd", `extends Node\n${OLD_LINE}\n`);
  assert.deepEqual(await core(root), {});
});

test("five findings a turn, then a count; the rest follow on later turns", async () => {
  const root = project();
  const lines = Array.from({ length: 7 }, (_, i) => `onready var n${i} = $N${i}`);
  put(root, "a.gd", `extends Node\n${lines.join("\n")}\n`);
  const first = (await core(root)).notice;
  assert.equal(first.match(/a\.gd:\d+/g).length, 5);
  assert.match(first, /2 more/);
  const second = (await core(root)).notice;
  assert.deepEqual(second.match(/a\.gd:\d+/g), ["a.gd:7", "a.gd:8"]);
  assert.deepEqual(await core(root), {});
});

test("at most 50 scripts, the newest first, and the number not checked is said", async () => {
  const root = project();
  for (let i = 0; i < 53; i++) put(root, `s/f${i}.gd`, GOOD);
  for (let i = 0; i < 53; i++) utimesSync(join(root, `s/f${i}.gd`), 1000 + i, 1000 + i);
  put(root, "s/f0.gd", `extends Node\n${OLD_LINE}\n`);
  const { notice } = await core(root);
  assert.match(notice, /s\/f0\.gd:2/, "the script written last is among the 50");
  assert.match(notice, /3 changed scripts were not checked/);
  assert.deepEqual(await core(root), {});
});

test("a project below the repository root, and a repository without a commit", async () => {
  const top = project();
  put(top, "games/one/project.godot", "config_version=5\n");
  put(top, "games/one/a.gd", `extends Node\n${OLD_LINE}\n`);
  commitAll(top);
  const one = join(top, "games/one");
  appendFileSync(join(one, "a.gd"), "export var speed = 3\n");
  const { notice } = await core(one);
  assert.match(notice, / a\.gd:3 \[gdscript\/export-annotation\]/);
  assert.doesNotMatch(notice, /onready/);

  const fresh = project({ "a.gd": `extends Node\n${OLD_LINE}\n` }, { repo: false });
  git(fresh, "init", "-q");
  assert.match((await core(fresh)).notice, /a\.gd:2/);
});

test("no Git, no repository or another engine: quiet", async () => {
  const bad = { "a.gd": `extends Node\n${OLD_LINE}\n` };
  assert.deepEqual(await core(project(bad, { repo: false })), {});
  const missing = () => {
    throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
  };
  assert.deepEqual(await core(project(), { run: missing }), {});
  const broken = () => {
    throw Object.assign(new Error("x"), { status: 128, stderr: "fatal: index file corrupt" });
  };
  await assert.rejects(core(project(), { run: broken }), /index file corrupt/);
  const unity = project();
  put(unity, ".playdreams/config.json", JSON.stringify({ engine: "unity" }));
  put(unity, "a.gd", bad["a.gd"]);
  assert.deepEqual(await core(unity), {});
});

test("two sessions ending turns at once keep each other's record", async () => {
  const { SAID_FILE } = await import("./changed-scripts-check.mjs");
  const root = project();
  put(root, "a.gd", `extends Node\n${OLD_LINE}\n`);
  // The other session writes after this one has read the record and before it records its own.
  const other = () => appendFileSync(join(root, SAID_FILE), "other-session\n");
  assert.ok((await core(root, { beforeRecord: other })).notice);
  assert.match(readFileSync(join(root, SAID_FILE), "utf8"), /^other-session\n[0-9a-f]+\n$/);
  assert.deepEqual(await core(root), {});
});
