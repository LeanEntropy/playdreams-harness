// RECONCILE: the approved candidates are the journal of what a persona log must contain. The lock
// plus the pre-read compare make a lost write unlikely, not impossible: if the lock has already
// failed (two owners) AND one writer's compare-to-rename window overlaps the other's whole cycle,
// the later rename silently replaces the earlier write. These tests stage exactly that race and
// prove it is DETECTED (after every approve) and RECOVERED (`reconcile`).
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approve } from "./lesson-apply.mjs";
import { base, NOW, okRun, preview, project } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate, runCli } from "./lesson-propose.mjs";
import { missingEntries, reconcile } from "./lesson-reconcile.mjs";
import { runArchive } from "./memory-archive.mjs";
import { DESIGN_LOG } from "./paths.mjs";

const SEED = "# Design Log\n\n## 1. Seed\n\n> seed\n";
const civi = (extra = {}) => ({ by: "civi", now: NOW, run: okRun, ...extra });
// The lock has ALREADY failed: every acquisition "succeeds", nothing is removed — two owners.
const noLock = (fs) => ({
  ...fs,
  writeFileSync: (p, d, o) => (String(p).endsWith(".lock") ? undefined : fs.writeFileSync(p, d, o)),
  readFileSync: (p, o) => (String(p).endsWith(".lock") ? "" : fs.readFileSync(p, o)),
  rmSync: (p, o) => (String(p).endsWith(".lock") ? undefined : fs.rmSync(p, o)),
});
// Run `during` from inside the FIRST rename onto `target` — after the writer passed its final
// compare, before its rename lands.
function renameHook(target, during) {
  let fired = false;
  return noLock({
    ...nodeFs,
    renameSync: (from, to) => {
      if (to === target && !fired) {
        fired = true;
        during();
      }
      return nodeFs.renameSync(from, to);
    },
  });
}
function seeded(log, ...lessons) {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), log);
  for (const [id, lesson] of lessons) {
    addCandidate(root, base({ lesson }), { now: NOW, id });
    preview(root, id);
  }
  return root;
}

test("terra's race: B's whole cycle inside A's compare-to-rename window is lost — detected by A's approve, restored by reconcile", () => {
  const root = seeded(SEED, ["L-A", "First lesson."], ["L-B", "Second lesson."]);
  const dest = join(root, DESIGN_LOG);
  let b;
  const racing = renameHook(dest, () => {
    b = approve(root, "L-B", civi({ fsLike: noLock(nodeFs) }));
  });
  const a = approve(root, "L-A", civi({ fsLike: racing }));
  assert.equal(b.ok, true, "B completed its full cycle, post-write check included");
  assert.equal(a.ok, true, "A's post-write check passes too — the loss is silent at write time");
  const lost = readFileSync(dest, "utf8");
  assert.match(lost, /> First lesson\./);
  assert.doesNotMatch(lost, /> Second lesson\./, "B's entry is gone");
  assert.deepEqual(a.missing, ["L-B"], "A's post-approve check detects it");
  assert.match(a.warning, /L-B.*reconcile/);
  assert.deepEqual(
    missingEntries(root).map((m) => m.id),
    ["L-B"],
  );

  const r = reconcile(root, { now: NOW });
  assert.deepEqual(r.restored, ["L-B"]);
  const log = readFileSync(dest, "utf8");
  assert.match(log, /> First lesson\./);
  assert.match(log, /> Second lesson\./);
  assert.deepEqual(missingEntries(root), []);
  assert.deepEqual(reconcile(root, { now: NOW }).restored, [], "idempotent");
});

test("archival that loses a concurrent append the same way: the approval journal restores it", () => {
  const log = [
    "# Design Log",
    "",
    "## 1. Lesson — 2026-08-01",
    "",
    "> Reward hard currency on level-3 clear.",
    "",
    "## 2. Lesson — 2026-08-02",
    "",
    "<!-- meta: status=approved supersedes=design-log#1 -->",
    "",
    "> Reward hard currency on level-5 clear.",
    "",
  ].join("\n");
  const root = seeded(log, ["L-B", "Concurrent lesson."]);
  const dest = join(root, DESIGN_LOG);
  const archNow = "2026-09-23T00:00:00Z";
  const base0 = /^base (\S+)$/m.exec(runArchive({ agent: "civi", root, now: archNow }).lines[0])[1];
  const racing = renameHook(dest, () => approve(root, "L-B", civi({ fsLike: noLock(nodeFs) })));
  const r = runArchive({
    agent: "civi",
    root,
    now: archNow,
    apply: true,
    base: base0,
    by: "civi",
    fsLike: racing,
  });
  assert.equal(r.verdict.status, "pass");
  assert.doesNotMatch(readFileSync(dest, "utf8"), /> Concurrent lesson\./, "the append was lost");
  assert.deepEqual(
    missingEntries(root).map((m) => m.id),
    ["L-B"],
  );
  assert.deepEqual(reconcile(root, { now: NOW }).restored, ["L-B"]);
  const after = readFileSync(dest, "utf8");
  assert.match(after, /> Concurrent lesson\./);
  assert.doesNotMatch(after, /level-3 clear/, "the archived record stays archived");
});

test("an approved entry that was ARCHIVED is present, not missing — reconcile never resurrects it", () => {
  const root = seeded(SEED, ["L-A", "Archived later."]);
  approve(root, "L-A", civi());
  const dest = join(root, DESIGN_LOG);
  const text = readFileSync(dest, "utf8");
  const archive = join(root, ".playdreams/var/civi/archive/design-log.archive.md");
  mkdirSync(join(root, ".playdreams/var/civi/archive"), { recursive: true });
  const at = text.indexOf("## 2.");
  writeFileSync(archive, `# Design Log — archive\n\n${text.slice(at)}`);
  writeFileSync(dest, text.slice(0, at));
  assert.deepEqual(missingEntries(root), []);
  assert.deepEqual(reconcile(root, { now: NOW }).restored, []);
});

test("CLI: reconcile --dry-run reports without writing (fail while entries are missing); reconcile restores (pass)", () => {
  const root = seeded(SEED, ["L-A", "First lesson."]);
  approve(root, "L-A", civi());
  const dest = join(root, DESIGN_LOG);
  writeFileSync(dest, SEED); // the entry vanished
  const dry = runCli(["reconcile", "--dry-run"], root);
  assert.equal(dry.verdict.status, "fail");
  assert.match(dry.text, /L-A/);
  assert.equal(readFileSync(dest, "utf8"), SEED);
  const fix = runCli(["reconcile"], root);
  assert.equal(fix.verdict.status, "pass");
  assert.match(fix.text, /restored L-A/);
  assert.match(readFileSync(dest, "utf8"), /> First lesson\./);
  const empty = runCli(["reconcile"], project());
  assert.equal(
    empty.verdict.status,
    "unverifiable",
    "no approved persona-log lessons: nothing checked",
  );
});
