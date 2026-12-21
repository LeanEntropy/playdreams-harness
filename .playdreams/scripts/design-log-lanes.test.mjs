// 3.3: lanes append to their OWN inbox; Civi alone merges them into the numbered design log.
// Done-when: a concurrent append from two lanes loses no entry.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  allLaneEntries,
  appendLaneEntry,
  autoMerge,
  laneFile,
  mergedIds,
  mergeLanes,
  pendingEntries,
  retractLaneEntry,
} from "./design-log-lanes.mjs";
import { designLogNumbers } from "./design-verify.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { DESIGN_LOG } from "./paths.mjs";

const execFileP = promisify(execFile);
const MOD = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), "design-log-lanes.mjs"),
).href;
const PER_LANE = 30;

// One child process per lane, each appending PER_LANE entries as fast as it can.
const laneWriter = (root, lane) =>
  execFileP(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(MOD)});
       for (let i = 0; i < ${PER_LANE}; i++)
         m.appendLaneEntry(${JSON.stringify(lane)}, { title: "entry " + i, body: "body " + i }, { root: ${JSON.stringify(root)} });`,
    ],
    { windowsHide: true },
  );

const logText = (root) => readFileSync(join(root, DESIGN_LOG), "utf8");

function assertWellFormed(text, expected) {
  const nums = designLogNumbers(text);
  assert.equal(new Set(nums).size, nums.length, "entry numbers are unique");
  assert.ok(
    nums.every((n, i) => i === 0 || n > nums[i - 1]),
    "entry numbers increase",
  );
  const ids = [...mergedIds(text)];
  assert.equal(ids.length, expected, "every lane entry merged exactly once");
}

test("a concurrent append from two lanes loses no entry", async () => {
  const root = makeTempDir("pd-lanes-");
  try {
    await Promise.all([laneWriter(root, "lane-a"), laneWriter(root, "lane-b")]);
    const entries = allLaneEntries(root);
    assert.equal(entries.length, 2 * PER_LANE);
    const res = mergeLanes({ root });
    assert.equal(res.merged, 2 * PER_LANE);
    const text = logText(root);
    assertWellFormed(text, 2 * PER_LANE);
    for (const r of entries) assert.ok(text.includes(`<!-- lane-entry: ${r.id} `), r.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a merge racing the two lane writers still ends with every entry, once", async () => {
  const root = makeTempDir("pd-lanes-race-");
  try {
    const writers = Promise.all([laneWriter(root, "lane-a"), laneWriter(root, "lane-b")]);
    let racing = true;
    writers.finally(() => {
      racing = false;
    });
    while (racing) {
      mergeLanes({ root });
      await new Promise((r) => setTimeout(r, 5));
    }
    await writers;
    mergeLanes({ root }); // the final sweep picks up whatever landed after the last racing merge
    assertWellFormed(logText(root), 2 * PER_LANE);
    assert.deepEqual(pendingEntries(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("merge numbers after the existing log, is idempotent, and leaves lane files untouched", () => {
  const root = makeTempDir("pd-lanes-idem-");
  try {
    const log = join(root, DESIGN_LOG);
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "# Design Log\n\n## 7. Earlier decision\n\n> kept\n");
    appendLaneEntry("x", { title: "First", body: "one" }, { root, now: () => new Date(1000) });
    appendLaneEntry("y", { title: "Second\nline title", body: "two\n\nparas" }, { root });
    const laneBefore = readFileSync(laneFile(root, "y"), "utf8");
    assert.deepEqual(mergeLanes({ root }).numbers, [8, 9]);
    assert.deepEqual(mergeLanes({ root }), { merged: 0, numbers: [], ids: [] });
    const text = logText(root);
    assert.match(text, /## 7\. Earlier decision/);
    assert.match(text, /## 9\. Second line title\n/);
    assert.match(text, /> two\n>\n> paras/);
    assert.equal(readFileSync(laneFile(root, "y"), "utf8"), laneBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a torn lane line is skipped, not lost: it merges once completed", () => {
  const root = makeTempDir("pd-lanes-torn-");
  try {
    const r = appendLaneEntry("z", { title: "ok", body: "fine" }, { root });
    const f = laneFile(root, "z");
    const full = readFileSync(f, "utf8");
    const torn = JSON.stringify({ id: "z.1.torn", lane: "z", ts: r.ts, title: "late", body: "b" });
    writeFileSync(f, `${full}${torn.slice(0, 20)}`);
    assert.equal(mergeLanes({ root }).merged, 1);
    writeFileSync(f, `${full}${torn}\n`);
    assert.equal(mergeLanes({ root }).merged, 1);
    assertWellFormed(logText(root), 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invalid lanes and empty entries are refused", () => {
  const root = makeTempDir("pd-lanes-bad-");
  try {
    assert.throws(
      () => appendLaneEntry("../civi", { title: "t", body: "b" }, { root }),
      /invalid lane/,
    );
    assert.throws(() => appendLaneEntry("a", { title: " ", body: "b" }, { root }), /--title/);
    assert.throws(() => appendLaneEntry("a", { title: "t", body: "" }, { root }), /--body/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a retracted entry and a lesson already in the log are never merged; autoMerge is quiet when idle", () => {
  const root = makeTempDir("pd-lanes-retract-");
  try {
    assert.equal(autoMerge(root), null, "no lanes dir: nothing to do");
    const gone = appendLaneEntry("lessons", { title: "Lesson", body: "> rolled back" }, { root });
    retractLaneEntry("lessons", gone.id, { root });
    const raw = {
      title: "Lesson — 2026-09-03",
      body: "> kept\n\nSource: lesson L-1, event e",
      raw: true,
      lessonId: "L-1",
    };
    appendLaneEntry("lessons", raw, { root });
    appendLaneEntry("lessons", raw, { root }); // a crash-and-retry duplicate of the same lesson
    assert.match(autoMerge(root), /merged 1 lane entry/);
    const text = logText(root);
    assert.doesNotMatch(text, /rolled back/);
    assert.match(text, /## 1\. Lesson — 2026-09-03\n\n> kept\n\nSource: lesson L-1, event e\n$/);
    appendLaneEntry("lessons", raw, { root });
    assert.equal(autoMerge(root), null, "the lesson is already in the log");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
