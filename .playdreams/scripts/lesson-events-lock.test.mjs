// The edge ledger's dedupe is read-then-append; the shared write lock makes it one transaction —
// and, like every memory write, a held lock is WAITED on and then bypassed with a warning, never
// thrown into the stamping command.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readLedger, recordEvent, recordTransition } from "./lesson-events.mjs";
import { lockPathFor } from "./lib/memory-lock.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { LESSON_EVENTS } from "./paths.mjs";
import { initState, stampGate } from "./scope-state.mjs";

const NOW = () => "2026-09-03T12:00:00.000Z";
const EDGE = { kind: "gate", name: "B_gdd", from: "pending", to: "approved" };

function holdLock(root) {
  const lock = lockPathFor(join(root, LESSON_EVENTS));
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, `${process.pid} held\n`);
  return lock;
}

test("recordEvent takes the ledger lock and releases it; the write lands as before", () => {
  const root = makeTempDir("pd-lesson-lock-");
  const r = recordEvent(root, EDGE, { now: NOW, session: "s1" });
  assert.equal(r.recorded, true);
  assert.equal(r.warning, undefined);
  assert.equal(existsSync(lockPathFor(join(root, LESSON_EVENTS))), false, "released");
  assert.equal(readLedger(root).length, 1);
});

test("a held lock is waited on briefly, then bypassed WITH a warning — the event still lands", () => {
  const root = makeTempDir("pd-lesson-lock-held-");
  const lock = holdLock(root);
  const t0 = Date.now();
  const r = recordEvent(root, EDGE, { now: NOW, session: "s1", lock: { waitMs: 40 } });
  assert.ok(Date.now() - t0 >= 30, "it backed off before proceeding");
  assert.equal(r.recorded, true);
  assert.match(r.warning, /write lock .* stayed held for 40ms — writing without it/);
  assert.equal(readLedger(root).length, 1);
  assert.ok(existsSync(lock), "a lock we did not take is not ours to remove");
  rmSync(lock, { force: true });
});

test("recordTransition surfaces the lock warning on stderr and never throws into the stamp", () => {
  const root = makeTempDir("pd-lesson-lock-stamp-");
  holdLock(root);
  const errs = [];
  const s0 = initState({ name: "t" }, NOW);
  const s1 = stampGate(s0, "A_artDirection", NOW);
  // The default wait is 2s; recordTransition has no knob for it, so this test accepts the wait.
  const r = recordTransition(
    { kind: "gate", before: s0, after: s1, name: "A_artDirection", root, session: "x", now: NOW },
    { error: (m) => errs.push(m) },
  );
  assert.equal(r.recorded, true);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^\[lessons\] \[memory\] the write lock .* stayed held/);
});
