// A RESERVATION IS RECOVERABLE. The atomic claim (lib/lesson-claims.mjs) is taken before the candidate
// is written; if that write fails (a crash, Windows EBUSY) the claim must not orphan the lesson — Sol
// reproduced zero candidates forever. A failure the stage handles releases its claim; a claim whose
// owner process is gone, or that is older than the stale age, and never completed, is reclaimed; a
// completed claim, or one a live process holds right now, is still a duplicate.
import assert from "node:assert/strict";
import nodeFs, { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readCandidates } from "../lesson-events.mjs";
import { NEUTRAL, project, stage } from "./agent-lesson.fixtures.test.mjs";
import { claimKey } from "./agent-lesson-line.mjs";
import { claimPath, reserve, STALE_MS } from "./lesson-claims.mjs";

const LINE = `lesson: [method universal] ${NEUTRAL}`;
const godot = () =>
  project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });

test("a candidate write that fails releases its claim; the next capture stages the lesson", async () => {
  const root = godot();
  const busy = {
    ...nodeFs,
    writeFileSync(p, ...rest) {
      if (/[\\/]lessons[\\/]L-[^\\/]*\.json$/.test(String(p)))
        throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      return nodeFs.writeFileSync(p, ...rest);
    },
  };
  const first = await stage(root, LINE, { fsLike: busy });
  assert.equal(first.staged.length, 0);
  assert.equal(readCandidates(root).length, 0);
  const second = await stage(root, LINE);
  assert.equal(second.staged.length, 1, "the failed attempt did not orphan the claim");
});

test("an abandoned claim (dead owner, or stale) with no completed record is reclaimed", async () => {
  const root = godot();
  const p = claimPath(root, "claim", claimKey(NEUTRAL));
  nodeFs.mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify({ pid: 2 ** 30, at: Date.now() })); // no such process
  assert.equal((await stage(root, LINE)).staged.length, 1);
  const root2 = godot();
  const p2 = claimPath(root2, "claim", claimKey(NEUTRAL));
  nodeFs.mkdirSync(join(p2, ".."), { recursive: true });
  writeFileSync(p2, JSON.stringify({ pid: process.pid, at: Date.now() - STALE_MS - 1000 }));
  assert.equal((await stage(root2, LINE)).staged.length, 1, "stale even with a live pid");
});

test("a completed claim, or a fresh one a live process holds, is still a duplicate", () => {
  const root = godot();
  const h = reserve(root, "claim", "k1");
  assert.ok(h);
  assert.equal(reserve(root, "claim", "k1"), null, "in flight in a live process");
  h.complete();
  assert.equal(reserve(root, "claim", "k1"), null, "completed");
  const h2 = reserve(root, "claim", "k2");
  h2.release();
  assert.ok(reserve(root, "claim", "k2"), "released -> free again");
});
