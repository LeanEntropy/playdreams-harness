// A LEGACY DESIGN LOG IS MIGRATED, NEVER SHADOWED. Civi's log moved from var/state/ (gitignored with
// the whole state dir) to var/civi/ (committed). A project that still keeps its decisions in the old
// home must not get a fresh var/civi/design-log.md starting at "## 1" on its first lesson: resolveRead
// prefers the new path, so that file would hide every legacy decision. The log moves (content kept)
// at update (migrate-layout) and at first write (lesson-apply), and numbering continues from it.
import assert from "node:assert/strict";
import nodeFs, { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decisionFiles } from "./decision-id.mjs";
import { renderCandidateDiff } from "./lesson-add.mjs";
import { approve } from "./lesson-apply.mjs";
import { readCandidate } from "./lesson-events.mjs";
import { base, NOW, okRun, preview, project } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate } from "./lesson-propose.mjs";
import { migrateRelocated } from "./lib/relocated-file.mjs";
import { planMoves } from "./migrate-layout.mjs";
import { DESIGN_LOG, RELOCATED_FILES } from "./paths.mjs";

const LEGACY = RELOCATED_FILES[DESIGN_LOG];
const LEGACY_LOG = "# Design Log\n\n## 47. D-0047 Seed\n\n> one\n\n## 48. D-0048 Two\n\n> two\n";

function legacyProject() {
  const root = project();
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, LEGACY), LEGACY_LOG);
  return root;
}

test("first civi lesson in a legacy project moves the log and continues its numbering", () => {
  const root = legacyProject();
  addCandidate(root, base({ lesson: "Keep three verbs." }), { now: NOW, id: "L-1" });
  preview(root, "L-1"); // shown BEFORE the move: the preview reads through to the legacy log
  approve(root, "L-1", { by: "civi", now: NOW, run: okRun });
  assert.equal(existsSync(join(root, LEGACY)), false, "the legacy copy is gone");
  const log = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.ok(log.startsWith(LEGACY_LOG), "every legacy decision is kept, first");
  assert.match(log, /## 49\. Lesson/);
  assert.doesNotMatch(log, /## 1\. Lesson/);
  assert.equal(readCandidate(root, "L-1").status, "applied");
});

test("the diff shown for a legacy project is rendered against the legacy log", () => {
  const root = legacyProject();
  addCandidate(root, base({ lesson: "Keep three verbs." }), { now: NOW, id: "L-2" });
  const diff = renderCandidateDiff(root, readCandidate(root, "L-2"));
  assert.match(diff, /## 49\. Lesson/);
  assert.ok(existsSync(join(root, LEGACY)), "showing never moves a file");
});

test("migrateRelocated moves once and keeps content", () => {
  const root = legacyProject();
  assert.equal(migrateRelocated(root, DESIGN_LOG), LEGACY);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), LEGACY_LOG);
  assert.equal(migrateRelocated(root, DESIGN_LOG), null, "idempotent");
});

// A project the shadowing bug already hit: 48 legacy decisions AND a fresh new log whose first entry
// is "## 1". Both are reconciled by record identity (heading text without its number + body): legacy
// first, then each new-only record, renumbered after the legacy maximum with a note naming its old
// number — a number conflict is preserved, never overwritten. Then the legacy copy is removed.
const SHADOW =
  "# Design Log\n\n## 1. Lesson — 2026-11-01\n\n> new one\n\n## 47. D-0047 Seed\n\n> one\n";
test("both logs present: reconciled by identity, conflicts renumbered and noted, legacy removed", () => {
  const root = legacyProject();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), SHADOW);
  assert.equal(migrateRelocated(root, DESIGN_LOG), LEGACY);
  const log = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.ok(log.startsWith(LEGACY_LOG), "every legacy decision, first and unchanged");
  assert.match(
    log,
    /## 49\. Lesson — 2026-11-01\n\n<!-- migrated: was ## 1 in the new log -->\n\n> new one/,
  );
  assert.equal(log.match(/D-0047 Seed/g).length, 1, "a record in both logs appears once");
  assert.equal(existsSync(join(root, LEGACY)), false);
  // A crash between publish and the legacy removal: the retry converges to the same file.
  writeFileSync(join(root, LEGACY), LEGACY_LOG);
  migrateRelocated(root, DESIGN_LOG);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), log);
});

test("the destination is published atomically: a failed write leaves no partial log behind", () => {
  const root = legacyProject();
  const failing = {
    ...nodeFs,
    renameSync: () => {
      throw new Error("crash before publish");
    },
  };
  assert.throws(() => migrateRelocated(root, DESIGN_LOG, failing), /crash before publish/);
  assert.equal(existsSync(join(root, DESIGN_LOG)), false, "no partial destination to accept later");
  assert.equal(readFileSync(join(root, LEGACY), "utf8"), LEGACY_LOG, "legacy untouched");
  assert.equal(migrateRelocated(root, DESIGN_LOG), LEGACY);
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), LEGACY_LOG);
});

test("a diff shown while both logs exist renders against the reconciled log", () => {
  const root = legacyProject();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), SHADOW);
  addCandidate(root, base({ lesson: "Keep three verbs." }), { now: NOW, id: "L-9" });
  assert.match(renderCandidateDiff(root, readCandidate(root, "L-9")), /## 50\. Lesson/);
  preview(root, "L-9");
  approve(root, "L-9", { by: "civi", now: NOW, run: okRun });
  assert.match(readFileSync(join(root, DESIGN_LOG), "utf8"), /## 50\. Lesson/);
});

test("migrate-layout plans a merge when both logs exist", () => {
  const root = legacyProject();
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, DESIGN_LOG), SHADOW);
  assert.deepEqual(
    planMoves(root).filter((m) => m.to === DESIGN_LOG),
    [{ from: LEGACY, to: DESIGN_LOG, merge: true }],
  );
});

test("migrate-layout (the update step) plans the design-log relocation, one hop or two", () => {
  const one = legacyProject();
  assert.deepEqual(
    planMoves(one).filter((m) => m.to === DESIGN_LOG),
    [{ from: LEGACY, to: DESIGN_LOG }],
  );
  const two = project();
  mkdirSync(join(two, ".civi"), { recursive: true });
  writeFileSync(join(two, ".civi/design-log.md"), LEGACY_LOG);
  const moves = planMoves(two);
  assert.deepEqual(
    moves.filter((m) => m.from === ".civi/design-log.md"),
    [{ from: ".civi/design-log.md", to: DESIGN_LOG }],
    "a pre-restructure log lands at the final home, not the intermediate var/state/",
  );
});

test("decision-id scans the current design log and a still-present legacy one", () => {
  const root = legacyProject();
  assert.deepEqual(decisionFiles(root), [LEGACY]);
  migrateRelocated(root, DESIGN_LOG);
  assert.deepEqual(decisionFiles(root), [DESIGN_LOG]);
});
