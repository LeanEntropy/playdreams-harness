// APPROVE AS A TRANSACTION: the log preamble, the preview binding (an approval must match the
// diff that was shown) and the auto-rollback on a failing targeted test. The proposal semantics are
// in lesson-propose.test.mjs; the shared fixtures in lesson-propose.fixtures.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import nodeFs, { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { approve, rollback, rollbackPath } from "./lesson-apply.mjs";
import { readAudit, readCandidate } from "./lesson-events.mjs";
import { base, NOW, okRun, preview, project, telemetry } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate } from "./lesson-propose.mjs";
import { LOG_PREAMBLE } from "./lesson-routes.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { DESIGN_LOG } from "./paths.mjs";

const FAST = { waitMs: 30, sleep: () => {} };
const REPLAY_CLI = join(dirname(fileURLToPath(import.meta.url)), "memory-replay.mjs");

test("a new log opens with the data-not-instructions preamble", () => {
  const root = project();
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  approve(root, "L-1", { by: "civi", now: NOW, run: okRun });
  const text = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.ok(text.startsWith(`# Design Log\n\n${LOG_PREAMBLE}\n\n## 1. Lesson — 2026-09-03\n\n> `));
});

test("approve is refused when the destination changed after show, until show runs again", () => {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), "# Design Log\n\n## 1. A\n\nx\n");
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  writeFileSync(join(root, DESIGN_LOG), "# Design Log\n\n## 1. A\n\nx\n\n## 2. Hand edit\n");
  assert.throws(
    () => approve(root, "L-1", { by: "civi", now: NOW, run: okRun }),
    /candidate or destination changed since lesson L-1 was shown — run show L-1 again/,
  );
  assert.equal(readCandidate(root, "L-1").status, "proposed");
  // A candidate edited on disk after show is refused the same way.
  preview(root, "L-1");
  const p = join(root, ".playdreams/var/lessons/L-1.json");
  const c = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...c, lesson: "Something else entirely." }));
  assert.throws(
    () => approve(root, "L-1", { by: "civi", now: NOW, run: okRun }),
    /changed since lesson L-1 was shown/,
  );
  preview(root, "L-1");
  assert.equal(approve(root, "L-1", { by: "civi", now: NOW, run: okRun }).ok, true);
  assert.match(
    readFileSync(join(root, DESIGN_LOG), "utf8"),
    /## 3\. Lesson — 2026-09-03\n\n> Something else entirely\./,
  );
});

test("a failing targeted test ROLLS THE APPLY BACK: pre-image restored, proposed again, audited", () => {
  const root = project();
  mkdirSync(join(root, ".playdreams/scripts"), { recursive: true });
  writeFileSync(join(root, ".playdreams/scripts/design-verify.test.mjs"), "// stub\n");
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  const r = approve(root, "L-1", {
    by: "user",
    now: NOW,
    run: (argv) => ({ ok: false, argv, output: "1 failing" }),
  });
  assert.equal(r.test.ok, false);
  assert.equal(r.test.output, "1 failing");
  assert.equal(r.rolledBack, true);
  assert.equal(existsSync(join(root, DESIGN_LOG)), false, "the new file is gone again");
  const c = readCandidate(root, "L-1");
  assert.equal(c.status, "proposed", "back to proposed, not left applied");
  assert.deepEqual(c.lastFailure, {
    at: NOW(),
    test: ".playdreams/scripts/design-verify.test.mjs",
    output: "1 failing",
  });
  assert.deepEqual(
    readAudit(root).map((a) => [a.action, a.by, a.reason]),
    [
      ["applied", "user", undefined],
      ["rolled-back", "auto", "test failed"],
    ],
  );
  assert.deepEqual(
    telemetry(root).map((e) => e.action),
    ["proposed", "approved", "rolled-back"],
  );
  // The pre-image blob was written BEFORE the destination changed, so a crash between the two
  // would still have left a recoverable record: it exists even after the auto-rollback.
  assert.equal(JSON.parse(readFileSync(rollbackPath(root, "L-1"), "utf8")).preImage, null);

  // Opt-in: --keep-on-fail leaves the apply standing and says so in the audit.
  const k = approve(root, "L-1", {
    by: "user",
    keepOnFail: true,
    now: NOW,
    run: (argv) => ({ ok: false, argv, output: "still failing" }),
  });
  assert.equal(k.rolledBack, false);
  assert.equal(k.keptOnFail, true);
  assert.equal(readCandidate(root, "L-1").status, "applied");
  assert.ok(existsSync(join(root, DESIGN_LOG)));
  assert.ok(readAudit(root).some((a) => a.action === "kept-on-fail" && a.id === "L-1"));
});

test("/learn round trip: an --expires lesson replays until its expiry day, then drops", () => {
  const root = project();
  addCandidate(root, base({ lesson: "Expiring lesson text.", expires: "2026-09-24" }), {
    now: NOW,
    id: "L-EXP",
  });
  preview(root, "L-EXP");
  approve(root, "L-EXP", { by: "civi", now: NOW, run: okRun });
  const replay = (now) =>
    execFileSync(process.execPath, [REPLAY_CLI, "--agent", "civi", "--root", root, "--now", now], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
    });
  assert.match(replay("2026-09-23"), /Expiring lesson text\./);
  assert.doesNotMatch(replay("2026-09-24"), /Expiring lesson text\./);
  assert.doesNotMatch(replay("2026-09-23"), /<!-- meta:/);
});

test("HIGH-3: a held persona-log lock is never bypassed — approve fails retriably and writes nothing", () => {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  const lock = `${join(root, DESIGN_LOG)}.lock`;
  writeFileSync(lock, "999 held\n");
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  assert.throws(
    () => approve(root, "L-1", { by: "civi", now: NOW, run: okRun, lockOpts: FAST }),
    (e) => e.retriable === true && e.unverifiable === true && /retry/.test(e.message),
  );
  assert.equal(existsSync(join(root, DESIGN_LOG)), false, "nothing appended");
  assert.equal(existsSync(rollbackPath(root, "L-1")), false, "no rollback blob either");
  assert.equal(readCandidate(root, "L-1").status, "proposed");
  assert.equal(readFileSync(lock, "utf8"), "999 held\n", "a lock we did not take is not ours");
});

test("HIGH-3: two concurrent approvals — the second is refused while the first holds the log, and both entries survive", () => {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), "# Design Log\n\n## 1. Seed\n\n> seed\n");
  addCandidate(root, base({ lesson: "First lesson." }), { now: NOW, id: "L-A" });
  addCandidate(root, base({ lesson: "Second lesson." }), { now: NOW, id: "L-B" });
  preview(root, "L-A");
  preview(root, "L-B");
  const dest = join(root, DESIGN_LOG);
  let inner = null;
  // Interleave: A has READ the log (under its lock, if it holds one) and not yet written; B's
  // whole approval runs right then. Without real exclusion A's stale write would drop B's entry.
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, o) => {
      const content = nodeFs.readFileSync(p, o);
      if (p === dest && inner === null && nodeFs.existsSync(`${dest}.lock`)) {
        try {
          inner = approve(root, "L-B", { by: "civi", now: NOW, run: okRun, lockOpts: FAST });
        } catch (e) {
          inner = e;
        }
      }
      return content;
    },
  };
  assert.equal(approve(root, "L-A", { by: "civi", now: NOW, run: okRun, fsLike }).ok, true);
  assert.ok(inner instanceof Error && inner.retriable === true, "B was refused, retriably");
  assert.equal(readCandidate(root, "L-B").status, "proposed");
  preview(root, "L-B"); // the destination changed under B, so B is shown again, then retried
  assert.equal(approve(root, "L-B", { by: "civi", now: NOW, run: okRun }).ok, true);
  const log = readFileSync(dest, "utf8");
  assert.match(log, /## 2\. Lesson — 2026-09-03\n\n> First lesson\./);
  assert.match(log, /## 3\. Lesson — 2026-09-03\n\n> Second lesson\./);
  assert.equal(existsSync(`${dest}.lock`), false, "released");
});

test("auto-rollback never rewinds over an entry that landed while the targeted test ran", () => {
  const root = project();
  mkdirSync(join(root, ".playdreams/scripts"), { recursive: true });
  writeFileSync(join(root, ".playdreams/scripts/design-verify.test.mjs"), "// stub\n");
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  const dest = join(root, DESIGN_LOG);
  const run = (argv) => {
    writeFileSync(dest, `${readFileSync(dest, "utf8")}\n## 2. Landed meanwhile\n\n> keep me\n`);
    return { ok: false, argv, output: "1 failing" };
  };
  assert.throws(
    () => approve(root, "L-1", { by: "civi", now: NOW, run }),
    /changed since lesson L-1 was applied — auto-rollback refused/,
  );
  assert.match(readFileSync(dest, "utf8"), /> keep me/);
  assert.equal(readCandidate(root, "L-1").status, "applied");
});

test("rollback of a persona-log lesson takes the exclusive lock: held -> retriable, nothing restored", () => {
  const root = project();
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  approve(root, "L-1", { by: "civi", now: NOW, run: okRun });
  const dest = join(root, DESIGN_LOG);
  const applied = readFileSync(dest, "utf8");
  writeFileSync(`${dest}.lock`, "999 held\n");
  assert.throws(
    () => rollback(root, "L-1", { by: "civi", now: NOW, lockOpts: FAST }),
    (e) => e.retriable === true,
  );
  assert.equal(readFileSync(dest, "utf8"), applied);
  assert.equal(readCandidate(root, "L-1").status, "applied");
});
