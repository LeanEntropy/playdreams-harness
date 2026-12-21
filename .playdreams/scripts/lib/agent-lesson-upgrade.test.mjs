// A later proof (1.14): no new candidate and no question; the proof label rises in place, one
// confirms mark, and — only when the lesson's envelope is in the outbox and the lesson is not
// rolled back or withdrawn — one text-free upgrade row.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { apply, NEUTRAL, project, stage, staged } from "./agent-lesson.fixtures.test.mjs";
import { MARKS } from "./agent-lesson-store.mjs";
import { readOutboxRows, UPGRADE_KEYS } from "./knowledge-outbox.mjs";

const UNPROVEN = `lesson: [method universal] ${NEUTRAL}`;
const PROVEN = `lesson: [method universal ev=feature:f-1] ${NEUTRAL}`;
const upgrades = (root) => readOutboxRows(root).filter((r) => r.kind === "upgrade");
const confirms = (root) =>
  existsSync(join(root, MARKS))
    ? readFileSync(join(root, MARKS), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((m) => m.mark === "confirms")
    : [];

test("a queued unproven lesson later proven -> upgraded in place, one confirms, one text-free row", async () => {
  const root = await staged(UNPROVEN);
  const r = await stage(root, PROVEN);
  assert.equal(r.staged.length, 0);
  assert.equal(readCandidates(root).length, 1);
  const c = readCandidates(root)[0];
  assert.equal(c.proof, "feature-done");
  assert.deepEqual(c.proofHistory, ["unproven"]);
  assert.equal(confirms(root).length, 1);
  const rows = upgrades(root);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), [...UPGRADE_KEYS].sort());
  assert.ok(!JSON.stringify(rows[0]).includes("projectiles"));
  await stage(root, PROVEN); // run twice -> still one row
  assert.equal(upgrades(root).length, 1);
});

test("no row with no envelope, rolled back or withdrawn; an unproven ev= changes nothing", async () => {
  const local = await staged(UNPROVEN);
  writeFileSync(join(local, ".playdreams/var/knowledge/outbox.jsonl"), "");
  const c = readCandidates(local)[0];
  writeCandidate(local, { ...c, kb: { ...c.kb, sendable: false } });
  await stage(local, PROVEN);
  assert.equal(upgrades(local).length, 0);
  for (const status of ["rolled-back", "withdrawn"]) {
    const gone = await staged(UNPROVEN);
    writeCandidate(gone, { ...readCandidates(gone)[0], status });
    await stage(gone, PROVEN);
    assert.equal(upgrades(gone).length, 0, status);
    assert.equal(readCandidates(gone)[0].proof, "unproven", status);
  }
  const same = await staged(UNPROVEN);
  await stage(same, `lesson: [method universal ev=feature:f-404] ${NEUTRAL}`);
  assert.equal(readCandidates(same)[0].proof, "unproven");
  assert.equal(upgrades(same).length, 0);
});

test("a still-staged candidate gets the new proof before it is applied; no upgrade row", async () => {
  const root = project();
  await stage(root, UNPROVEN);
  await stage(root, PROVEN);
  assert.equal(readCandidates(root).length, 1);
  assert.equal(readCandidates(root)[0].proof, "feature-done");
  await apply(root);
  assert.equal(upgrades(root).length, 0);
  assert.equal(readOutboxRows(root)[0].meta.proof, "feature-done");
});

test("a foreign ev= ref upgrades nothing: another session, or a unit this session never touched", async () => {
  const other = await staged(UNPROVEN);
  await stage(other, PROVEN, { session: "s2" });
  assert.equal(readCandidates(other)[0].proof, "unproven");
  assert.equal(upgrades(other).length, 0);
  const root = await staged(UNPROVEN, {
    feature: { id: "f-1", status: "done" },
    features: [{ id: "f-9", status: "done" }],
  });
  await stage(root, `lesson: [method universal ev=feature:f-9] ${NEUTRAL}`);
  assert.equal(readCandidates(root)[0].proof, "unproven");
  assert.equal(upgrades(root).length, 0);
  assert.equal(confirms(root).length, 0);
});

test("a new lesson citing a foreign ev= ref is staged unproven", async () => {
  const root = project();
  await stage(root, PROVEN, { session: "s2" });
  assert.equal(readCandidates(root)[0].proof, "unproven");
});
