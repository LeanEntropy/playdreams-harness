// The bounded write's two BOUNDS: the recovery overflow (what it holds, what it had to discard,
// and that it never half-recovers an entry) and the write lock (concurrent sessions cannot erase
// one another, and the lock still never refuses the write). The primitive's core behaviour is in
// memory-write.test.mjs.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { memoryWarnings } from "./memory-status.mjs";
import { boundedWrite, overflowPathFor, trimOverflow } from "./memory-write.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

// The lock's wait is a DEADLINE on Date.now(), checked between attempts. On the real clock a
// scheduler stall under a loaded full suite spends the whole 40 ms before the second attempt (or
// after breaking a stale lock), so the tests judged the machine. Freeze the clock; the injected
// sleep is the only thing that advances it — every retry, break and give-up is then decided by the
// lock's own logic. boundedWrite is synchronous, so nothing else observes the frozen clock.
function onVirtualClock(fn) {
  const real = Date.now;
  let t = real();
  const slept = [];
  Date.now = () => t;
  try {
    return fn((ms) => {
      slept.push(ms);
      t += ms;
    }, slept);
  } finally {
    Date.now = real;
  }
}

const bullets = (n, tag = "fact") =>
  Array.from({ length: n }, (_, i) => `- ${tag} ${i} ${"x".repeat(200)}\n`).join("");

test("overflow is bounded, trimmed at ENTRY boundaries, and says what it discarded", () => {
  // It used to slice at a character offset, so the oldest surviving entry was decapitated and
  // nothing anywhere said that entries had been thrown away. Whole entries go, oldest first,
  // and the count reaches the warning, the overflow header and the SessionStart line.
  const dir = makeTempDir("pd-memw-cap-");
  const target = join(dir, "notes.md");
  const overflow = join(dir, "overflow", "notes.md.overflow.md");
  const r = boundedWrite({
    path: target,
    content: `# Notes\n\n${bullets(400)}`,
    budgetChars: 1000,
    overflowCapChars: 3000,
    overflowPath: overflow,
  });
  const record = readFileSync(overflow, "utf8");
  assert.ok(record.length < 3300, `overflow unbounded: ${record.length}`);
  assert.ok(record.includes("fact 399"), "trimming keeps the newest content");
  assert.match(record, /overflow is full; \d+ oldest entries discarded/);
  assert.match(r.warning, /Overflow is full; \d+ oldest entries discarded\./);
  assert.ok(r.discarded > 0);

  // No entry is left half-written: every bullet line below the notice is a whole planted entry.
  const body = record.split("\n").filter((l) => l.startsWith("- "));
  assert.ok(body.length > 0);
  for (const line of body)
    assert.match(
      line,
      /^- fact \d+ x{200}$/,
      `entry split by the overflow trim: ${line.slice(0, 40)}`,
    );
});

test("trimOverflow: under the cap it is the identity; over it, whole units go oldest-first", () => {
  const content = `# Notes\n\n${bullets(5)}`;
  assert.deepEqual(trimOverflow(content, 100_000), { text: content, discarded: 0 });
  const t = trimOverflow(content, 700);
  assert.ok(t.discarded >= 1, "entries were discarded");
  assert.ok(t.text.length <= 700, `over cap: ${t.text.length}`);
  assert.ok(t.text.includes("- fact 4 "), "the newest entry is kept");
  assert.ok(!t.text.includes("- fact 0 "), "the oldest entry is gone");
  assert.ok(!t.text.includes("# Notes"), "trimming is oldest-first, structure included");
});

test("SessionStart announces the overflow as one aggregate line; discard count stays in the record", () => {
  const root = makeTempDir("pd-memw-discard-warn-");
  const rel = "notes.md";
  const overflow = join(root, overflowPathFor(rel));
  boundedWrite({
    path: join(root, rel),
    content: `# Notes\n\n${bullets(400)}`,
    budgetChars: 1000,
    overflowCapChars: 3000,
    label: rel,
    overflowPath: overflow,
  });
  // The SessionStart line is now ONE aggregate status line (no per-file discard count in it).
  const lines = memoryWarnings(root);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /overflow: 1 file\(s\)/);
  assert.match(lines[0], /--prune-overflow/);
  // The discard count still lives in the overflow record's own header, recoverable on disk.
  assert.match(readFileSync(overflow, "utf8"), /overflow is full, \d+ oldest entries discarded/);
});

test("concurrency: a lock held by another session delays the write, never refuses it", () => {
  // The transaction is read -> derive -> write; the rename was atomic but the transaction was
  // not, so a concurrent compaction could write from the same pre-image and erase the other
  // session's entries. The lock closes that — and, because the save must ALWAYS land, gives up
  // after a bounded wait and says so instead of declining.
  const dir = makeTempDir("pd-memw-lock-");
  const target = join(dir, "notes.md");
  const attempts = [];
  const fsLike = {
    existsSync,
    readdirSync,
    readFileSync,
    mkdirSync,
    rmSync,
    renameSync,
    // A fresh lock file, held by somebody else, for the whole wait.
    statSync: (p) => (String(p).endsWith(".lock") ? { mtimeMs: Date.now() } : statSync(p)),
    writeFileSync: (p, data, opts) => {
      if (opts?.flag === "wx" && String(p).endsWith(".lock")) {
        attempts.push(p);
        const err = new Error("EEXIST: file already exists");
        err.code = "EEXIST";
        throw err;
      }
      return writeFileSync(p, data, opts);
    },
  };
  const { r, slept } = onVirtualClock((sleep, slept) => ({
    r: boundedWrite({
      path: target,
      content: "# Notes\n\n- one fact\n",
      budgetChars: 5000,
      fsLike,
      lockWaitMs: 40,
      sleep,
    }),
    slept,
  }));
  assert.ok(attempts.length >= 2, `the lock was not retried: ${attempts.length} attempt(s)`);
  const waited = slept.reduce((a, b) => a + b, 0);
  assert.ok(waited >= 40, `gave up after ${waited} ms of a 40 ms wait`);
  assert.equal(r.written, true, "the write must never be refused");
  assert.equal(readFileSync(target, "utf8"), "# Notes\n\n- one fact\n");
  assert.match(r.warning, /write lock .*stayed held for 40ms — writing without it/);
});

test("concurrency: a STALE lock is broken rather than waited out", () => {
  const dir = makeTempDir("pd-memw-stale-");
  const target = join(dir, "notes.md");
  writeFileSync(`${target}.lock`, "9999 old\n");
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(`${target}.lock`, old, old);
  const r = onVirtualClock((sleep) =>
    boundedWrite({
      path: target,
      content: "# Notes\n\n- after the crash\n",
      budgetChars: 5000,
      lockWaitMs: 40,
      sleep,
    }),
  );
  assert.equal(r.warning, null, "a stale lock is broken silently — it is nobody's transaction");
  assert.equal(readFileSync(target, "utf8"), "# Notes\n\n- after the crash\n");
  assert.equal(existsSync(`${target}.lock`), false, "the lock is released in a finally");
});
