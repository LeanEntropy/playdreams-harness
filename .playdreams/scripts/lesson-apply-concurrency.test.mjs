// A PERSONA-LOG APPROVAL UNDER CONTENTION. The preview binding covers every field that renders
// and is re-checked inside the lock, and the append re-reads the log right before replacing it —
// so an overlap the lock lets through that changes the log BEFORE that final read is a retriable
// conflict with nothing appended. (One that lands inside the final-read-to-rename window is not
// caught here: lesson-reconcile.test.mjs stages it and proves it is detected and restored.)
import assert from "node:assert/strict";
import nodeFs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approve } from "./lesson-apply.mjs";
import { readCandidate } from "./lesson-events.mjs";
import { base, NOW, okRun, preview, project } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate } from "./lesson-propose.mjs";
import { DESIGN_LOG, LESSONS_DIR } from "./paths.mjs";

const SEED = "# Design Log\n\n## 1. Seed\n\n> seed\n";
function seeded(...lessons) {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), SEED);
  for (const [id, lesson] of lessons) {
    addCandidate(root, base({ lesson }), { now: NOW, id });
    preview(root, id);
  }
  return root;
}
const civi = (extra = {}) => ({ by: "civi", now: NOW, run: okRun, ...extra });
const attempt = (fn) => {
  try {
    return fn();
  } catch (e) {
    return e;
  }
};

test("A: a metadata-only edit after show (expires / supersedes / aliases / proposedAt) is refused", () => {
  const root = seeded();
  addCandidate(root, base({ lesson: "Meta lesson.", expires: "2027-01-01" }), {
    now: NOW,
    id: "L-M",
  });
  const file = join(root, LESSONS_DIR, "L-M.json");
  for (const edit of [
    { expires: "2027-06-01" },
    { supersedes: "design-log#1" },
    { aliases: ["hue"] },
    { proposedAt: "2026-10-01T00:00:00.000Z" },
  ]) {
    preview(root, "L-M");
    const c = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...c, ...edit }));
    assert.throws(() => approve(root, "L-M", civi()), /changed since lesson L-M was shown/);
  }
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), SEED);
});

test("B: an approval that waited for the lock re-checks its preview inside it — never appends to an unreviewed log", () => {
  const root = seeded(["L-A", "First lesson."], ["L-B", "Second lesson."]);
  const lock = `${join(root, DESIGN_LOG)}.lock`;
  writeFileSync(lock, "999 held\n");
  let fired = false;
  // While B waits, the holder releases and A's whole approval lands; B then acquires.
  const sleep = () => {
    if (fired) return;
    fired = true;
    rmSync(lock);
    approve(root, "L-A", civi());
  };
  assert.throws(
    () => approve(root, "L-B", civi({ lockOpts: { sleep } })),
    /changed since lesson L-B was shown/,
  );
  const log = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.match(log, /> First lesson\./);
  assert.doesNotMatch(log, /> Second lesson\./);
  assert.equal(readCandidate(root, "L-B").status, "proposed");
  preview(root, "L-B");
  assert.equal(approve(root, "L-B", civi()).ok, true);
  assert.match(
    readFileSync(join(root, DESIGN_LOG), "utf8"),
    /> First lesson\.[\s\S]*> Second lesson\./,
  );
});

test("C: with mutual exclusion DEFEATED, B landing before A's final read makes A a retriable conflict; both land after retry", () => {
  const root = seeded(["L-A", "First lesson."], ["L-B", "Second lesson."]);
  // Every lock "succeeds" and nothing is ever removed: both writers believe they hold it.
  const noLock = (fs) => ({
    ...fs,
    writeFileSync: (p, d, o) =>
      String(p).endsWith(".lock") ? undefined : fs.writeFileSync(p, d, o),
    readFileSync: (p, o) => (String(p).endsWith(".lock") ? "" : fs.readFileSync(p, o)),
    rmSync: (p, o) => (String(p).endsWith(".lock") ? undefined : fs.rmSync(p, o)),
  });
  let inner;
  const blobA = join(root, LESSONS_DIR, "rollback", "L-A.json");
  const racing = noLock({
    ...nodeFs,
    writeFileSync: (p, d, o) => {
      nodeFs.writeFileSync(p, d, o);
      // A has read its pre-image and written its rollback blob; B's approval lands right now.
      if (p === blobA && inner === undefined)
        inner = attempt(() => approve(root, "L-B", civi({ fsLike: noLock(nodeFs) })));
    },
  });
  const a = attempt(() => approve(root, "L-A", civi({ fsLike: racing })));
  assert.equal(inner?.ok, true, "B landed");
  assert.ok(a instanceof Error && a.retriable === true, `A conflicted retriably: ${a?.message}`);
  assert.match(a.message, /changed while .* was being written|conflict/i);
  const mid = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.match(mid, /> Second lesson\./);
  assert.doesNotMatch(mid, /> First lesson\./, "A appended nothing");
  assert.equal(readCandidate(root, "L-A").status, "proposed");
  preview(root, "L-A");
  assert.equal(approve(root, "L-A", civi()).ok, true);
  const log = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.match(log, /> Second lesson\./);
  assert.match(log, /> First lesson\./);
  assert.equal(existsSync(`${join(root, DESIGN_LOG)}.lock`), false);
});
