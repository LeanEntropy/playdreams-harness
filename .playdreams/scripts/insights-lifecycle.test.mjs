import assert from "node:assert/strict";
import { test } from "node:test";
import {
  archiveLines,
  classifiedStillActive,
  fingerprintedLines,
  fingerprintInsight,
  parseIdList,
  queueStatus,
} from "./insights-lifecycle.mjs";

const rec = (category, observation, ts) =>
  JSON.stringify({
    ts,
    project: "p",
    category,
    observation,
    suggestion: "",
    severity: "major",
    fingerprint: fingerprintInsight(category, observation),
  });

const OPEN_A = rec("gotcha", "still open A", "2026-08-06T00:00:00.000Z");
const OPEN_B = rec("friction", "still open B", "2026-08-05T00:00:00.000Z");
const DONE_A = rec("gotcha", "shipped A", "2026-06-01T00:00:00.000Z");
const DONE_B = rec("assumption", "shipped B", "2026-06-02T00:00:00.000Z");
const fp = (line) => JSON.parse(line).fingerprint;

test("fingerprintedLines exposes fingerprint + ts, and keeps an unparseable line", () => {
  const out = fingerprintedLines(`${OPEN_A}\nnot json\n`);
  assert.equal(out.length, 2);
  assert.equal(out[0].fingerprint, fp(OPEN_A));
  assert.equal(out[0].ts, "2026-08-06T00:00:00.000Z");
  assert.deepEqual(out[1], { line: "not json", fingerprint: null, ts: null });
});

test("archiveLines with no fingerprints moves everything (the full reset)", () => {
  const r = archiveLines(`${DONE_A}\n${OPEN_A}\n`, "");
  assert.equal(r.movedCount, 2);
  assert.equal(r.keptCount, 0);
  assert.equal(r.activeText, "");
});

test("archiveLines --ids moves ONLY the named set and keeps open work active", () => {
  const active = `${DONE_A}\n${OPEN_A}\n${DONE_B}\n${OPEN_B}\n`;
  const ids = new Set([fp(DONE_A), fp(DONE_B)]);
  const r = archiveLines(active, "", { fingerprints: ids });
  assert.equal(r.movedCount, 2);
  assert.equal(r.keptCount, 2);
  assert.equal(r.archiveText, `${DONE_A}\n${DONE_B}\n`);
  // Open entries survive, in their original order.
  assert.equal(r.activeText, `${OPEN_A}\n${OPEN_B}\n`);
});

test("archiveLines --ids dedups against the existing archive but still clears active", () => {
  const r = archiveLines(`${DONE_A}\n${OPEN_A}\n`, `${DONE_A}\n`, {
    fingerprints: new Set([fp(DONE_A)]),
  });
  assert.equal(r.movedCount, 1);
  assert.equal(r.addedCount, 0, "already archived, so nothing new is appended");
  assert.equal(r.archiveText, `${DONE_A}\n`);
  assert.equal(r.activeText, `${OPEN_A}\n`);
});

test("archiveLines --ids keeps an unparseable line rather than discarding it", () => {
  const r = archiveLines(`${DONE_A}\nnot json\n`, "", { fingerprints: new Set([fp(DONE_A)]) });
  assert.equal(r.activeText, "not json\n");
  assert.equal(r.archiveText, `${DONE_A}\n`);
});

test("archiveLines --ids with a fingerprint that matches nothing is a no-op on active", () => {
  const r = archiveLines(`${OPEN_A}\n`, "", { fingerprints: new Set(["0".repeat(40)]) });
  assert.equal(r.movedCount, 0);
  assert.equal(r.activeText, `${OPEN_A}\n`);
  assert.equal(r.archiveText, "");
});

test("archiveLines stamps a resolution block onto the moved row and leaves the rest bare", () => {
  const resolutions = new Map([[fp(DONE_A), { verdict: "shipped", form: "test", at: "T" }]]);
  const r = archiveLines(`${DONE_A}\n${DONE_B}\n`, "", {
    fingerprints: new Set([fp(DONE_A), fp(DONE_B)]),
    resolutions,
  });
  const [a, b] = r.archiveText
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(a.resolution, { verdict: "shipped", form: "test", at: "T" });
  assert.equal(a.fingerprint, fp(DONE_A), "the fingerprint survives the re-serialisation");
  assert.equal(b.resolution, undefined);
});

test("parseIdList takes sha1s, skips comments/blanks, ignores trailing annotation", () => {
  const a = "a".repeat(40);
  const b = "B".repeat(40);
  const set = parseIdList(`# header\n\n${a}  U001 shipped\n${b}\nnot-a-hash\n`);
  assert.deepEqual([...set].sort(), [a, b.toLowerCase()].sort());
});

test("parseIdList on an empty or comment-only file yields an empty set", () => {
  assert.equal(parseIdList("").size, 0);
  assert.equal(parseIdList("# only a comment\n").size, 0);
});

const NOW = () => new Date("2026-08-08T00:00:00.000Z");

test("queueStatus reports counts and the oldest active entry's age", () => {
  const s = queueStatus(`${OPEN_A}\n${DONE_A}\n`, `${DONE_B}\n`, { now: NOW });
  assert.match(s, /^queue: 2 active \(oldest 2026-06-01, 68d old\) · archived: 1$/);
});

test("queueStatus on an empty queue says so", () => {
  assert.equal(queueStatus("", `${DONE_A}\n`, { now: NOW }), "queue: empty · archived: 1");
  assert.equal(queueStatus("", "", { now: NOW }), "queue: empty · archived: 0");
});

test("queueStatus never warns on age alone — old open work is the normal shape", () => {
  // DONE_A (June) is far older than the newest archived entry, and that is not an error.
  const s = queueStatus(`${DONE_A}\n`, `${OPEN_A}\n`, { now: NOW });
  assert.doesNotMatch(s, /REMINDER|forgot|stale|predate/i);
});

test("classifiedStillActive finds entries a recorded harvest already classified", () => {
  const ids = `# harvest\n${fp(DONE_A)}  U001 shipped\n${fp(DONE_B)}\n`;
  const stuck = classifiedStillActive(`${OPEN_A}\n${DONE_A}\n`, ids);
  assert.deepEqual(stuck, [fp(DONE_A)], "only the classified one is flagged, not the open one");
});

test("classifiedStillActive is empty once the archive has run", () => {
  const ids = `${fp(DONE_A)}\n`;
  assert.deepEqual(classifiedStillActive(`${OPEN_A}\n${OPEN_B}\n`, ids), []);
});

test("classifiedStillActive is empty with no ids file (an installed game project)", () => {
  assert.deepEqual(classifiedStillActive(`${OPEN_A}\n${DONE_A}\n`, ""), []);
});
