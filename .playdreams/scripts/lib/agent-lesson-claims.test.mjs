// A RESERVATION IS RECOVERABLE. The atomic claim (lib/lesson-claims.mjs) is taken before the record it
// guards is written. A claim whose owner process is gone, or that is older than the stale age, and never
// completed, is reclaimed; a completed claim, or one a live process holds right now, is a duplicate.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { project } from "./agent-lesson.fixtures.test.mjs";
import { claimPath, reserve, STALE_MS } from "./lesson-claims.mjs";

const godot = () => project();

test("an abandoned claim (dead owner, or stale) with no completed record is reclaimed", () => {
  for (const held of [
    { pid: 2 ** 30, at: Date.now() }, // no such process
    { pid: process.pid, at: Date.now() - STALE_MS - 1000 }, // stale even with a live pid
  ]) {
    const root = godot();
    const p = claimPath(root, "claim", "k0");
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, JSON.stringify(held));
    assert.ok(reserve(root, "claim", "k0"));
  }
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
