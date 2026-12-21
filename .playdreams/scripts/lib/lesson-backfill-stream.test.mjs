// THE BACKFILL STAGES AS IT READS. It used to hold every marked message in full and collect every
// transcript before staging began, so memory grew with the whole history (Sol). It is now one async
// iterator: each record is staged (or counted) as soon as it is read, before the next transcript is
// even opened.
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sanitizedDirName } from "../../hooks/transcript-locate.mjs";
import { NEUTRAL, project } from "./agent-lesson.fixtures.test.mjs";
import { backfill, subagentRecords } from "./lesson-backfill.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const TS = "2026-11-02T10:00:00.000Z";
const say = (text) =>
  `${JSON.stringify({ timestamp: TS, type: "assistant", message: { content: [{ type: "text", text }] } })}\n`;
const CLAIMS = [
  NEUTRAL,
  "Cache the nav mesh per level, because rebuilding it on load stalls the first frame.",
  "Name the save slots by their date, because players recognise a day, not an index.",
];

function threeTranscripts(root) {
  const projects = makeTempDir("pd-backfill-stream-");
  const sub = join(projects, sanitizedDirName(root), "s1", "subagents");
  mkdirSync(sub, { recursive: true });
  for (const [i, c] of CLAIMS.entries())
    writeFileSync(join(sub, `agent-a${i}.jsonl`), say(`lesson: [method universal] ${c}`));
  return projects;
}

test("each record is staged before the next transcript is opened", async () => {
  const root = project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
  const projects = threeTranscripts(root);
  let opened = 0;
  const fsLike = {
    ...nodeFs,
    createReadStream: (...a) => {
      opened++;
      return nodeFs.createReadStream(...a);
    },
  };
  const seenAtStage = [];
  const stage = async () => {
    seenAtStage.push(opened);
    return { staged: ["x"], upgraded: [], marks: 0 };
  };
  const r = await backfill(root, { since: "2026-01-01", projectsDir: projects, fsLike, stage });
  assert.equal(r.staged, 3);
  assert.equal(r.agents, 3);
  assert.deepEqual(seenAtStage, [1, 2, 3], "staged as read, never after collecting everything");
});

test("subagentRecords is an async iterator yielding one record at a time", async () => {
  const root = project();
  const it = subagentRecords(root, { sinceMs: 0, projectsDir: threeTranscripts(root) });
  assert.equal(typeof it[Symbol.asyncIterator], "function");
  const first = await it.next();
  assert.equal(first.done, false);
  assert.match(first.value.text, /lesson:/);
  assert.equal(first.value.observedAt, TS);
  await it.return();
});
