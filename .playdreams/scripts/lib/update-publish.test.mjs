import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  readJournal,
  recover,
  resultLines,
  stateOf,
  undo,
  writeJournal,
} from "../../hooks/update-recover.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { publish } from "./update-publish.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "../../hooks/update-recover.mjs");
const put = (root, rel, text) => {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), text);
};
const read = (root, rel) => fs.readFileSync(join(root, rel), "utf8");

// A project (old), a copy with the update (dir) and the difference.
function update() {
  const root = makeTempDir("publish-");
  const dir = makeTempDir("publish-new-");
  put(root, ".claude/settings.json", "old settings");
  put(root, ".playdreams/scripts/a.mjs", "old a");
  put(root, ".playdreams/scripts/old/gone.mjs", "gone");
  put(root, "mine.txt", "mine");
  put(dir, ".claude/settings.json", "new settings");
  put(dir, ".playdreams/scripts/a.mjs", "new a");
  put(dir, ".playdreams/scripts/fresh/b.mjs", "b");
  put(dir, ".playdreams/hooks/update-recover.mjs", fs.readFileSync(HOOK, "utf8"));
  const paths = [
    ".claude/settings.json",
    ".playdreams/hooks/update-recover.mjs",
    ".playdreams/scripts/a.mjs",
    ".playdreams/scripts/fresh/b.mjs",
    ".playdreams/scripts/old/gone.mjs",
  ];
  const changes = paths.map((path) => ({
    path,
    before: stateOf(root, path),
    after: stateOf(dir, path),
  }));
  const isOld = () => paths.every((p, i) => stateOf(root, p) === changes[i].before);
  const isNew = () => paths.every((p, i) => stateOf(root, p) === changes[i].after);
  return { root, dir, changes, isOld, isNew, versions: { from: "1.0.0", to: "2.0.0" } };
}

test("the whole update lands, the recovery hook and the settings first, deletions last", () => {
  const u = update();
  const order = [];
  assert.deepEqual(publish({ ...u, ...u.versions, onWrite: (p) => order.push(p) }), { ok: true });
  assert.ok(u.isNew());
  assert.deepEqual(order.slice(0, 2), [
    ".playdreams/hooks/update-recover.mjs",
    ".claude/settings.json",
  ]);
  assert.equal(order.at(-1), ".playdreams/scripts/old/gone.mjs");
  assert.ok(!fs.existsSync(join(u.root, ".playdreams/scripts/old")));
  assert.equal(readJournal(u.root).state, "done");
});

test("in a Codex project the hook entries come first too, and Codex is what to restart", () => {
  const u = update();
  put(u.dir, ".codex/hooks.json", "{}");
  put(u.root, ".playdreams/config.json", '{"host":"codex"}');
  u.changes.push({
    path: ".codex/hooks.json",
    before: null,
    after: stateOf(u.dir, ".codex/hooks.json"),
  });
  const order = [];
  publish({ ...u, ...u.versions, onWrite: (p) => order.push(p) });
  assert.ok(order.indexOf(".codex/hooks.json") < order.indexOf(".playdreams/scripts/a.mjs"));
  assert.match(resultLines(undo(u.root), "Undo").join("\n"), /1\.0\.0\. Close Codex and start it/);
  assert.ok(!fs.existsSync(join(u.root, ".codex")));
});

test("a file that changed meanwhile stops the update before the first write", () => {
  const u = update();
  put(u.root, ".playdreams/scripts/a.mjs", "edited just now");
  const r = publish({ ...u, ...u.versions });
  assert.deepEqual(r, { ok: false, moved: [".playdreams/scripts/a.mjs"] });
  assert.equal(readJournal(u.root), null);
  assert.equal(read(u.root, ".claude/settings.json"), "old settings");
});

test("a write that fails puts every file back", () => {
  const u = update();
  const r = publish({
    ...u,
    ...u.versions,
    onWrite: (p) => {
      if (p.endsWith("gone.mjs")) throw new Error("disk full");
    },
  });
  assert.equal(r.error, "disk full");
  assert.ok(r.restored.done);
  assert.ok(u.isOld());
  assert.ok(!fs.existsSync(join(u.root, ".playdreams/scripts/fresh")));
});

test("an update killed after any write is taken back at the next session start", () => {
  for (let stop = 1; stop <= 5; stop++) {
    const u = update();
    const args = JSON.stringify({ root: u.root, dir: u.dir, changes: u.changes, ...u.versions });
    const code = `
      const { publish } = await import(${JSON.stringify(pathToFileURL(join(HERE, "update-publish.mjs")).href)});
      let n = 0;
      publish({ ...${args}, onWrite: () => { if (++n > ${stop}) process.kill(process.pid, "SIGKILL"); } });
      process.kill(process.pid, "SIGKILL");`;
    spawnSync(process.execPath, ["--input-type=module", "-e", code], { windowsHide: true });
    const hook = join(u.root, ".playdreams/hooks/update-recover.mjs");
    const started = stop < 5 || readJournal(u.root).state === "writing";
    const r = spawnSync(process.execPath, [hook], {
      encoding: "utf8",
      cwd: u.root,
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    if (started) {
      const { additionalContext } = JSON.parse(r.stdout).hookSpecificOutput;
      assert.match(additionalContext, /back on harness 1\.0\.0/, `after write ${stop}`);
      assert.ok(u.isOld(), `after write ${stop}`);
    } else assert.ok(u.isNew());
  }
});

test("nothing is taken back while another update is still writing", () => {
  const u = update();
  publish({ ...u, ...u.versions });
  writeJournal(u.root, { ...readJournal(u.root), state: "writing", pid: process.ppid });
  assert.equal(recover(u.root), null);
  assert.ok(u.isNew());
});

test("undo restores the old files and keeps what changed since", () => {
  const u = update();
  const stamp = ".playdreams/var/state/post-steps.json";
  put(u.root, stamp, "old stamp");
  put(u.dir, stamp, "new stamp");
  u.changes.push({ path: stamp, before: stateOf(u.root, stamp), after: stateOf(u.dir, stamp) });
  publish({ ...u, ...u.versions });
  put(u.root, ".playdreams/scripts/a.mjs", "my later edit");
  put(u.root, stamp, "written again by the after-steps");
  const r = undo(u.root);
  assert.deepEqual(r.kept, [".playdreams/scripts/a.mjs"]);
  assert.equal(read(u.root, ".playdreams/scripts/a.mjs"), "my later edit");
  assert.equal(read(u.root, ".claude/settings.json"), "old settings");
  assert.equal(read(u.root, ".playdreams/scripts/old/gone.mjs"), "gone");
  assert.equal(read(u.root, stamp), "old stamp");
  assert.equal(undo(u.root), null);
});

test("a trial copy left by a killed update is removed at the next start, a running one is not", () => {
  const u = update();
  const tmp = ".playdreams/var/tmp";
  const dead = spawnSync(process.execPath, ["-e", ""], { windowsHide: true }).pid;
  put(u.root, ".playdreams/hooks/update-recover.mjs", fs.readFileSync(HOOK, "utf8"));
  put(u.root, ".playdreams/scripts/node_modules/p/index.js", "package");
  put(u.root, `${tmp}/pd-update-try-${dead}-abc/.playdreams/scripts/a.mjs`, "a");
  const link = join(u.root, `${tmp}/pd-update-try-${dead}-abc/.playdreams/scripts/node_modules`);
  fs.symlinkSync(join(u.root, ".playdreams/scripts/node_modules"), link, "junction");
  put(u.root, `${tmp}/pd-update-try-${process.pid}-abc/a.txt`, "running");
  put(u.root, `${tmp}/pd-update-old/a.txt`, "a release copy");
  fs.utimesSync(join(u.root, `${tmp}/pd-update-old`), 1, 1);
  put(u.root, `${tmp}/pd-update-new/a.txt`, "a release copy in use");
  put(u.root, `${tmp}/other/a.txt`, "not the updater's");
  const hook = join(u.root, ".playdreams/hooks/update-recover.mjs");
  assert.equal(spawnSync(process.execPath, [hook], { cwd: u.root, windowsHide: true }).status, 0);
  assert.deepEqual(fs.readdirSync(join(u.root, tmp)).sort(), [
    "other",
    "pd-update-new",
    `pd-update-try-${process.pid}-abc`,
  ]);
  assert.equal(read(u.root, ".playdreams/scripts/node_modules/p/index.js"), "package");
});
