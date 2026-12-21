// The guarded replace every persona-log rewrite goes through: right before the rename the log must
// still hold the pre-image the writer derived from, and afterwards exactly what it wrote —
// otherwise a retriable conflict. It is not an atomic CAS; the one loss it cannot see (a write
// inside the re-read-to-rename window) is staged in lesson-reconcile.test.mjs.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { lockPathFor, withLock } from "./memory-lock.mjs";
import { guardedReplace, LogConflictError } from "./persona-log-write.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const logIn = (content) => {
  const p = join(makeTempDir("pd-plw-"), "log.md");
  if (content !== null) writeFileSync(p, content);
  return p;
};
const isConflict = (e) =>
  e instanceof LogConflictError && e.retriable === true && e.unverifiable === true;

test("guardedReplace writes when the log still holds the pre-image (absent counts as null)", () => {
  const p = logIn("a\n");
  guardedReplace(p, "a\n", "a\nb\n");
  assert.equal(readFileSync(p, "utf8"), "a\nb\n");
  const q = logIn(null);
  guardedReplace(q, null, "new\n");
  assert.equal(readFileSync(q, "utf8"), "new\n");
  guardedReplace(q, "new\n", null); // a null post-image removes the file (a rollback to absent)
  assert.equal(existsSync(q), false);
});

test("guardedReplace refuses a log that changed since the read, and writes nothing", () => {
  const p = logIn("a\nsomeone else\n");
  assert.throws(() => guardedReplace(p, "a\n", "a\nmine\n"), isConflict);
  assert.equal(readFileSync(p, "utf8"), "a\nsomeone else\n");
  const gone = logIn(null);
  assert.throws(() => guardedReplace(gone, "a\n", "b\n"), isConflict);
  assert.equal(existsSync(gone), false);
});

test("guardedReplace verifies the write landed: a replace that raced in after it is a conflict", () => {
  const p = logIn("a\n");
  const fsLike = {
    ...nodeFs,
    renameSync: (from, to) => {
      nodeFs.renameSync(from, to);
      nodeFs.writeFileSync(to, "a\nlate writer\n"); // overwrites ours right after the rename
    },
  };
  assert.throws(() => guardedReplace(p, "a\n", "a\nmine\n", { fsLike }), isConflict);
});

test("release race: a lock deleted by its old owner lets two writers in — the content check keeps both entries", () => {
  const p = logIn("# Log\n");
  const lock = lockPathFor(p);
  // Writer B took the lock over; A's release reads its own token, then B's lock appears before
  // the unlink — A deletes B's lock (the documented residual) and C walks in beside B.
  let replaced = false;
  const releasing = {
    ...nodeFs,
    readFileSync: (f, o) => {
      const content = nodeFs.readFileSync(f, o);
      if (f === lock && !replaced) {
        replaced = true;
        nodeFs.writeFileSync(lock, "B's token\n");
      }
      return content;
    },
  };
  withLock(p, () => {}, { exclusive: true, fsLike: releasing });
  const bRead = readFileSync(p, "utf8"); // B, "holding", has read its pre-image
  withLock(p, () => guardedReplace(p, readFileSync(p, "utf8"), "# Log\nC\n"), { exclusive: true });
  assert.throws(
    () => guardedReplace(p, bRead, `${bRead}B\n`),
    isConflict,
    "B conflicts, retriably",
  );
  guardedReplace(p, readFileSync(p, "utf8"), `${readFileSync(p, "utf8")}B\n`); // B's retry
  assert.equal(readFileSync(p, "utf8"), "# Log\nC\nB\n", "both entries after B's retry");
});
