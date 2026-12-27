// lib/update-held.mjs: which version a project is at after a Git rollback, the held files a repeat
// run still lists, and the .claude/ regeneration after a merge run by hand.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { heldFileLines, regenerateAfterMerge, trackedRecord } from "./update-held.mjs";

const PROJECTOR = ".playdreams/scripts/projection-build.mjs";
const put = (root, rel, text = "x") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("trackedRecord: a version file that disagrees with the tracked manifest loses its commit", () => {
  const rec = { version: "2.0.0", commit: "c2", source: "SRC", envKeysSeen: ["A"] };
  assert.equal(trackedRecord(rec, "2.0.0").record, rec);
  assert.equal(trackedRecord(rec, null).record, rec, "no tracked version decides nothing");
  assert.equal(trackedRecord(null, "1.0.0").record, null);
  const back = trackedRecord(rec, "1.0.0");
  assert.deepEqual(back.record, { ...rec, version: "1.0.0", commit: null });
  assert.match(back.line, /v1\.0\.0.*v2\.0\.0/);
});

test("heldFileLines: names each file and the command; nothing held prints nothing", () => {
  assert.deepEqual(heldFileLines([]), []);
  const lines = heldFileLines([{ file: "a.mjs" }, { file: "b.mjs" }]).join("\n");
  assert.match(lines, /2 file\(s\)/);
  assert.match(lines, /a\.mjs\.harness-new/);
  assert.match(lines, /b\.mjs\.harness-new/);
  assert.match(lines, /resolve-sidecars\.mjs/);
});

test("regenerateAfterMerge: runs the projector only for a file .claude/ is generated from", () => {
  const root = makeTempDir("update-held-");
  const calls = [];
  const run = (...a) => calls.push(a);
  const merged = (...files) => regenerateAfterMerge(root, files, { run });
  merged(".playdreams/skills/plan/SKILL.md");
  assert.equal(calls.length, 0, "no projector installed: nothing to run");
  put(root, PROJECTOR);
  merged(".playdreams/scripts/a.mjs", "CLAUDE.md");
  assert.equal(calls.length, 0);
  for (const f of [
    ".playdreams/skills/plan/SKILL.md",
    ".playdreams/contexts/c.md",
    ".playdreams/personas/jen/agent.md",
    ".playdreams/engines/web/personas/jen/agent.md",
    ".playdreams/profiles/art/personas/jen/agent.md",
    PROJECTOR,
  ])
    merged(f);
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[0][1].slice(1), ["--prune"]);
  assert.equal(calls[0][2].cwd, root);
});

test("regenerateAfterMerge: a failure names the command and never throws", () => {
  const root = makeTempDir("update-held-");
  put(root, PROJECTOR);
  const logs = [];
  const run = () => {
    throw new Error("boom");
  };
  regenerateAfterMerge(root, [".playdreams/skills/p/SKILL.md"], { run, log: (l) => logs.push(l) });
  assert.match(logs.join("\n"), /node \.playdreams\/scripts\/projection-build\.mjs --prune/);
});
