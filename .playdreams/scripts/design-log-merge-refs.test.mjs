// A MERGE REMAPS IDS AND THEIR REFERENCES TOGETHER. Reconciling a shadowed design log renumbers the
// new log's records after the legacy maximum (#1/#2 -> #3/#4); a `supersedes=design-log#1` inside
// them meant the NEW log's #1, and left as-is it suppressed the unrelated legacy #1 in every Civi
// replay (Sol). Each renumbered record's id is remapped, and so is every reference to it from the new
// log; a reference to a record both logs held identically follows that record's legacy number; a
// reference to a number the new log never had is kept and named in a note — never guessed.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { logIndex, sectionText } from "./lib/memory-log-index.mjs";
import { migrateRelocated, reconcileLogs } from "./lib/relocated-file.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { DESIGN_LOG, RELOCATED_FILES } from "./paths.mjs";

const LEGACY =
  "# Design Log\n\n## 1. D-0001 Legacy first\n\n> legacy one\n\n## 2. D-0002 Legacy second\n\n> legacy two\n";
const SHADOW = [
  "# Design Log",
  "",
  "## 1. Lesson — 2026-11-01",
  "",
  "> new A",
  "",
  "## 2. Lesson — 2026-11-02",
  "",
  "<!-- meta: status=approved supersedes=design-log#1 -->",
  "",
  "> new B replaces new A",
  "",
].join("\n");

test("a superseding reference follows its renumbered record; the legacy record stays replayed", () => {
  const root = makeTempDir("pd-merge-refs-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/civi"), { recursive: true });
  writeFileSync(join(root, RELOCATED_FILES[DESIGN_LOG]), LEGACY);
  writeFileSync(join(root, DESIGN_LOG), SHADOW);
  migrateRelocated(root, DESIGN_LOG);
  const log = readFileSync(join(root, DESIGN_LOG), "utf8");
  assert.match(log, /## 4\. Lesson — 2026-11-02[\s\S]*supersedes=design-log#3 /);
  assert.doesNotMatch(log, /supersedes=design-log#1\b/);
  const live = logIndex(root, "civi", { now: "2026-11-04" }).filter((r) => !r.off);
  const text = live.map((r) => sectionText(root, r)).join("\n");
  assert.match(text, /legacy one/, "legacy #1 is no longer suppressed");
  assert.match(text, /new B replaces new A/);
  assert.doesNotMatch(text, /> new A$/m, "the record new B superseded stays superseded");
});

test("references to a shared record follow it; an unknown number is kept and named, never guessed", () => {
  const shadow = [
    "## 1. D-0001 Legacy first",
    "",
    "> legacy one",
    "",
    "## 2. Lesson — x",
    "",
    "<!-- meta: status=approved supersedes=design-log#1 -->",
    "",
    "> replaces the shared record",
    "",
    "## 3. Lesson — y",
    "",
    "<!-- meta: status=approved supersedes=design-log#9 -->",
    "",
    "> points at nothing in its own log",
    "",
  ].join("\n");
  const out = reconcileLogs(LEGACY, shadow);
  assert.match(
    out,
    /## 3\. Lesson — x[\s\S]*supersedes=design-log#1 /,
    "the shared record kept #1",
  );
  assert.match(out, /## 4\. Lesson — y[\s\S]*supersedes=design-log#9 /);
  assert.match(out, /reference kept: design-log#9 \(not in the new log\)/);
  assert.equal(reconcileLogs(LEGACY, out), out, "a retry after a crash converges (no second note)");
});
