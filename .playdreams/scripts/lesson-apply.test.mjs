// APPROVE AS A TRANSACTION: the preview binding (an approval must match the diff that was shown) and
// the auto-rollback on a failing targeted test. The proposal semantics are in lesson-propose.test.mjs;
// the shared fixtures in lesson-propose.fixtures.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approve, rollbackPath } from "./lesson-apply.mjs";
import { readAudit, readCandidate } from "./lesson-events.mjs";
import { base, NOW, okRun, preview, project, telemetry } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate } from "./lesson-propose.mjs";
import { readMemory } from "./lib/agent-memory.mjs";
import { DESIGN_LOG, GAME_MEMORY } from "./paths.mjs";

/** The architect's route is the one approval that still edits a project file (MEMORY.md). */
const PRE = "# Game Memory\n\n## Project-Specific Gotchas\n\n- one\n";
const TEST = ".playdreams/scripts/memory-write.test.mjs";
const by = (extra = {}) => ({ by: "architect", now: NOW, run: okRun, ...extra });
const failing = (argv) => ({ ok: false, argv, output: "1 failing" });
function gotcha({ pre = PRE, test: withTest = false } = {}) {
  const root = project();
  if (pre) writeFileSync(join(root, GAME_MEMORY), pre);
  mkdirSync(join(root, ".playdreams/scripts"), { recursive: true });
  if (withTest) writeFileSync(join(root, TEST), "// stub\n");
  addCandidate(root, base({ role: "architect" }), { now: NOW, id: "L-1" });
  return root;
}

test("a persona lesson never reaches its log; the dev repo is a practice project and stores nothing", () => {
  const root = project();
  addCandidate(root, base(), { now: NOW, id: "L-1" });
  preview(root, "L-1");
  const r = approve(root, "L-1", { by: "civi", now: NOW, run: okRun });
  assert.match(r.warning, /practice project/);
  assert.equal(existsSync(join(root, DESIGN_LOG)), false);
  assert.deepEqual(readMemory(root, "civi"), []);
});

test("approve is refused when the destination or the candidate changed after show", () => {
  const root = gotcha();
  preview(root, "L-1");
  writeFileSync(join(root, GAME_MEMORY), `${PRE}- hand edit\n`);
  assert.throws(
    () => approve(root, "L-1", by()),
    /candidate or destination changed since lesson L-1 was shown — run show L-1 again/,
  );
  assert.equal(readCandidate(root, "L-1").status, "proposed");
  // A candidate edited on disk after show is refused the same way.
  preview(root, "L-1");
  const p = join(root, ".playdreams/var/lessons/L-1.json");
  const c = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...c, lesson: "Something else entirely." }));
  assert.throws(() => approve(root, "L-1", by()), /changed since lesson L-1 was shown/);
  preview(root, "L-1");
  assert.equal(approve(root, "L-1", by()).ok, true);
  assert.match(
    readFileSync(join(root, GAME_MEMORY), "utf8"),
    /- Something else entirely\. \(lesson/,
  );
});

test("a failing targeted test ROLLS THE APPLY BACK: pre-image restored, proposed again, audited", () => {
  const root = gotcha({ pre: null, test: true });
  preview(root, "L-1");
  const r = approve(root, "L-1", by({ by: "user", run: failing }));
  assert.equal(r.test.ok, false);
  assert.equal(r.test.output, "1 failing");
  assert.equal(r.rolledBack, true);
  assert.equal(existsSync(join(root, GAME_MEMORY)), false, "the new file is gone again");
  const c = readCandidate(root, "L-1");
  assert.equal(c.status, "proposed", "back to proposed, not left applied");
  assert.deepEqual(c.lastFailure, { at: NOW(), test: TEST, output: "1 failing" });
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
  const k = approve(root, "L-1", by({ by: "user", keepOnFail: true, run: failing }));
  assert.equal(k.rolledBack, false);
  assert.equal(k.keptOnFail, true);
  assert.equal(readCandidate(root, "L-1").status, "applied");
  assert.ok(existsSync(join(root, GAME_MEMORY)));
  assert.ok(readAudit(root).some((a) => a.action === "kept-on-fail" && a.id === "L-1"));
});

test("auto-rollback never rewinds over an entry that landed while the targeted test ran", () => {
  const root = gotcha({ test: true });
  preview(root, "L-1");
  const dest = join(root, GAME_MEMORY);
  const run = (argv) => {
    writeFileSync(dest, `${readFileSync(dest, "utf8")}- keep me\n`);
    return failing(argv);
  };
  assert.throws(
    () => approve(root, "L-1", by({ run })),
    /changed since lesson L-1 was applied — auto-rollback refused/,
  );
  assert.match(readFileSync(dest, "utf8"), /- keep me/);
  assert.equal(readCandidate(root, "L-1").status, "applied");
});
