// The archival planner (lib/memory-archive.mjs): which dead persona-log records move to the
// committed archive, which removals are refused, and the invariant that archiving is replay-neutral.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { archiveIds, archivePathFor, logBaseOf, planArchive } from "./lib/memory-archive.mjs";
import { lintRecords } from "./lib/memory-records.mjs";
import { projectAgentMemory } from "./memory-replay.mjs";

const FX = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "memory-replay");
const read = (n) => readFileSync(join(FX, n), "utf-8");

test("logBaseOf / archivePathFor / archiveIds", () => {
  assert.equal(logBaseOf(".playdreams/var/civi/design-log.md"), "design-log");
  assert.equal(
    archivePathFor(".playdreams/var/civi/design-log.md"),
    ".playdreams/var/civi/archive/design-log.archive.md",
  );
  assert.deepEqual(archiveIds("", "design-log"), []);
  const arch =
    "# X — archive\n\n## 2. A\n\n> a\n<!-- archived: id=design-log#2 at=2026-09-23 reason=expired from=x -->\n\n## Lesson — 2026-09-01 (L-1)\n\n> b\n<!-- archived: id=art-log#ord1 at=2026-09-23 reason=duplicate from=x -->\n";
  assert.deepEqual(archiveIds(arch, "design-log"), ["design-log#2", "art-log#ord1"]);
  assert.ok(read("aliases.sample.md").length > 0);
});

const plan = (logText, archiveText = "", o = {}) =>
  planArchive({
    logText,
    archiveText,
    logBase: "design-log",
    logRel: ".playdreams/var/civi/design-log.md",
    numbered: true,
    now: "2026-09-23T00:00:00Z",
    ...o,
  });

test("planArchive moves superseded/expired/duplicate, blocks max-numbered", () => {
  const p = plan(read("archive-mixed.sample.md"));
  assert.deepEqual(
    p.move.map((m) => [m.record.id, m.reason]),
    [
      ["design-log#1", "superseded"],
      ["design-log#2", "expired"],
      ["design-log#4", "duplicate"],
    ],
  );
  assert.deepEqual(
    p.blocked.map((b) => [b.id, b.reason]),
    [["design-log#6", "max-numbered"]],
  );
  assert.match(p.nextLog, /## 3\./);
  assert.doesNotMatch(p.nextLog, /## 1\.|## 2\.|## 4\./);
  assert.match(p.nextLog, /^# Design Log\n\nEntries below/);
  assert.match(
    p.archiveAppend,
    /^# Design Log — archive\n\nRecords moved out of \.playdreams\/var\/civi\/design-log\.md\. Not replayed; kept for audit\.\n\n/,
  );
  assert.match(
    p.archiveAppend,
    /<!-- archived: id=design-log#1 at=2026-09-23 reason=superseded from=\.playdreams\/var\/civi\/design-log\.md -->/,
  );
});

test("planArchive with nothing to move reproduces the log byte for byte", () => {
  const log = read("design-log.sample.md");
  const p = plan(log);
  assert.equal(p.move.length, 0);
  assert.equal(p.nextLog, log);
  assert.equal(p.archiveAppend, "");
});

test("planArchive blocks a removal an ordinal id follows", () => {
  const p = plan(read("archive-ordinal.sample.md"), "", { logBase: "art-log", numbered: false });
  assert.equal(p.move.length, 0);
  assert.equal(p.blocked[0].reason, "ordinal-follows");
});

test("planArchive keeps a superseder whose superseded target must stay (else the target replays again)", () => {
  const md =
    "# Design Log\n\n## 1. A — 2026-08-01\n\n> old\n\n## 2. B — 2026-08-02\n\n<!-- meta: supersedes=design-log#1 expires=2026-09-01 -->\n> new\n\n## 3. C — 2026-08-03\n\n> tail\n";
  // The target and its expired superseder both move: nothing left for #1 to replay against.
  const p = plan(md);
  assert.deepEqual(p.move.map((m) => m.record.id).sort(), ["design-log#1", "design-log#2"]);
  // A max-numbered superseded target stays, so its expired superseder must stay too.
  const md2 =
    "# Design Log\n\n## 1. B — 2026-08-02\n\n<!-- meta: supersedes=design-log#2 expires=2026-09-01 -->\n> new\n\n## 2. A — 2026-08-01\n\n> old\n";
  const p2 = plan(md2);
  assert.equal(p2.move.length, 0);
  assert.deepEqual(p2.blocked.map((b) => [b.id, b.reason]).sort(), [
    ["design-log#1", "supersedes-kept"],
    ["design-log#2", "max-numbered"],
  ]);
});

test("planArchive is idempotent: already-archived ids are not appended twice", () => {
  const a = plan(read("archive-mixed.sample.md"));
  const b = plan(read("archive-mixed.sample.md"), a.archiveAppend);
  assert.equal(b.move.length, 3);
  assert.equal(b.archiveAppend, "");
  assert.equal(b.nextLog, a.nextLog);
});

test("planArchive on a lint-failing log moves nothing", () => {
  const p = plan("## 1. A\n\n<!-- meta: expires=bad -->\n> x\n");
  assert.equal(p.move.length, 0);
  assert.equal(p.blocked[0].reason, "lint");
  assert.equal(p.nextLog, "## 1. A\n\n<!-- meta: expires=bad -->\n> x\n");
});

test("after a plan, the next log still lints with the archive as knownIds and replays identically", () => {
  const now = "2026-09-23T00:00:00Z";
  const log = read("archive-mixed.sample.md");
  const p = plan(log);
  assert.equal(
    lintRecords(p.nextLog, "design-log", { knownIds: archiveIds(p.archiveAppend, "design-log") })
      .ok,
    true,
  );
  const before = projectAgentMemory({ agent: "civi", logContent: log, memoryContent: "", now });
  const after = projectAgentMemory({
    agent: "civi",
    logContent: p.nextLog,
    memoryContent: "",
    now,
  });
  assert.equal(after.block, before.block); // archiving never changes what a dispatch receives
  assert.match(before.block, /level-5 clear/);
});

test("HIGH-1: an expired record sharing an id with a live one moves nothing and replays identically", () => {
  const now = "2026-09-23T00:00:00Z";
  const log =
    "# Design Log\n\n## 1. A — 2026-08-01\n\n<!-- meta: id=dup expires=2026-09-01 -->\n> old\n\n## 2. B — 2026-08-02\n\n<!-- meta: id=dup -->\n> live entry\n\n## 3. C — 2026-08-03\n\n> tail\n";
  const p = plan(log);
  assert.equal(p.move.length, 0);
  assert.equal(p.blocked[0].reason, "lint");
  assert.equal(p.nextLog, log);
  const block = (t) =>
    projectAgentMemory({ agent: "civi", logContent: t, memoryContent: "", now }).block;
  assert.equal(block(p.nextLog), block(log));
  assert.match(block(p.nextLog), /live entry/);
});

test("MEDIUM-4: a calendar-impossible expiry fails the lint — reported, never silently stuck", () => {
  const log =
    "# Design Log\n\n## 1. A\n\n<!-- meta: expires=2026-02-30 -->\n> x\n\n## 2. B\n\n> y\n";
  const p = plan(log);
  assert.equal(p.move.length, 0);
  assert.deepEqual(
    p.blocked.map((b) => b.reason),
    ["lint"],
  );
  assert.match(p.blocked[0].detail, /2026-02-30/);
});
