// A LESSON LINE THAT DOES NOT PARSE IS REPORTED, NOT SILENTLY DROPPED. 4 of 12 field lines were lost
// without a trace (over 300 chars, an unknown kind, a bad `ev=`). Each refusal is recorded once in
// withheld.jsonl with its reason (a hash of the line, never its text), counted in the staging stats,
// and the SessionStart lesson banner shows how many were refused in the last 7 days.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonBanner } from "../lesson-events.mjs";
import { NEUTRAL, project, stage } from "./agent-lesson.fixtures.test.mjs";
import { parseAgentLines } from "./agent-lesson-line.mjs";
import { readLines, WITHHELD } from "./agent-lesson-store.mjs";

const SOON = Date.parse("2026-10-27T00:00:00.000Z"); // a day after the fixture clock
const LONG = `${"word ".repeat(70)}because length.`;
const BAD = [
  `lesson: [method universal] ${LONG}`,
  `lesson: [insight universal] ${NEUTRAL}`,
  `lesson: [method universal ev=commit:abc] ${NEUTRAL}`,
  `lesson: [method planet] ${NEUTRAL}`,
].join("\n");

test("parseAgentLines names the reason of every lesson line it refuses", () => {
  const { lessons, refused } = parseAgentLines(BAD);
  assert.equal(lessons.length, 0);
  assert.deepEqual(
    refused.map((r) => r.reason),
    ["too-long", "unknown-kind", "bad-ev", "unknown-scope"],
  );
});

test("a fourth lesson in one message is refused as over the per-message limit", () => {
  const four = [1, 2, 3, 4].map(
    (n) => `lesson: [method universal] Claim number ${n} holds, because n.`,
  );
  const { lessons, refused } = parseAgentLines(four.join("\n"));
  assert.equal(lessons.length, 3);
  assert.deepEqual(
    refused.map((r) => r.reason),
    ["over-limit"],
  );
});

test("staging records each refusal once in withheld.jsonl, without the line's text", async () => {
  const root = project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
  await stage(root, BAD);
  await stage(root, BAD); // a resumed agent repeating itself
  const rows = readLines(root, WITHHELD).filter((w) => w.stage === "parse");
  assert.equal(rows.length, 4);
  for (const w of rows) {
    assert.match(w.fingerprint, /^line:[0-9a-f]{16}$/);
    assert.match(w.reason, /^line refused: /);
    assert.doesNotMatch(JSON.stringify(w), /Pool projectiles/);
  }
  assert.ok(
    lessonBanner(root, { nowMs: SOON }).some((l) =>
      /4 lesson lines refused at staging in the last 7 days/.test(l),
    ),
  );
});

test("no refusal, no banner line", async () => {
  const root = project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
  await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  assert.equal(
    lessonBanner(root, { nowMs: SOON }).some((l) => /refused at staging/.test(l)),
    false,
  );
});
