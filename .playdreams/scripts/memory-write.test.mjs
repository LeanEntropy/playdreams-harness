// The bounded memory write: it must ALWAYS land, fit the budget, drop deterministically, keep
// pinned regions byte-for-byte, and leave a recoverable full record behind.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { memoryWarnings } from "./memory-status.mjs";
import {
  atomicWrite,
  boundedWrite,
  clearOverflow,
  MEMORY_BUDGET_CHARS,
  markdownUnits,
  overflowPathFor,
} from "./memory-write.mjs";
import { datedMemory, GAME_MEMORY, MEMORY_OVERFLOW_DIR } from "./paths.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const bullets = (n, tag = "fact") =>
  Array.from({ length: n }, (_, i) => `- ${tag} ${i} ${"x".repeat(200)}\n`).join("");

test("under budget: the write is byte-identical and no overflow is created", () => {
  const dir = makeTempDir("pd-memw-under-");
  const target = join(dir, "session-notes.md");
  const overflow = join(dir, "overflow", "session-notes.md.overflow.md");
  const content = `# Session Notes\n\n## Current Progress\n\n${bullets(3)}`;
  const r = boundedWrite({ path: target, content, budgetChars: 5000, overflowPath: overflow });
  assert.equal(r.written, true);
  assert.deepEqual(r.dropped, []);
  assert.equal(r.overflowPath, null);
  assert.equal(r.warning, null);
  assert.equal(readFileSync(target, "utf8"), content);
  assert.equal(existsSync(overflow), false);
});

test("over budget: fits, drops oldest low-priority first, keeps structure and the newest facts", () => {
  const dir = makeTempDir("pd-memw-over-");
  const target = join(dir, "notes.md");
  const overflow = join(dir, "overflow", "notes.md.overflow.md");
  // Placeholders (priority 0) go before any real bullet; among equals, the OLDEST (earliest) go.
  const content =
    "# Session Notes\n\n## Current Progress\n\n" +
    "- (session state captured at compaction)\n" +
    bullets(20);
  const budget = 2000;
  const r = boundedWrite({ path: target, content, budgetChars: budget, overflowPath: overflow });
  const written = readFileSync(target, "utf8");

  assert.ok(written.length <= budget, `budget exceeded: ${written.length}`);
  assert.ok(r.dropped.length > 0);
  assert.equal(r.dropped[0], "- (session state captured at compaction)", "placeholder drops first");
  assert.equal(r.dropped[1], `- fact 0 ${"x".repeat(200)}`, "then the oldest real entry");
  assert.ok(written.includes("- fact 19"), "the newest entry must survive");
  assert.ok(!written.includes("- fact 0 "), "the oldest entry must be gone");
  assert.ok(written.startsWith("# Session Notes\n\n## Current Progress\n"), "structure is pinned");
  assert.match(r.warning, /exceeded its 2000-char budget/);
  assert.match(r.warning, /--clear-overflow/);
});

test("over budget: the overflow file holds the FULL pre-drop record", () => {
  const dir = makeTempDir("pd-memw-recover-");
  const target = join(dir, "notes.md");
  const overflow = join(dir, "overflow", "notes.md.overflow.md");
  const secret = "the-fact-that-must-be-recoverable";
  const content = `# Notes\n\n- ${secret}\n${bullets(20)}`;
  boundedWrite({ path: target, content, budgetChars: 1500, overflowPath: overflow });
  assert.ok(!readFileSync(target, "utf8").includes(secret), "precondition: it was dropped");
  const record = readFileSync(overflow, "utf8");
  assert.ok(record.includes(secret), "a dropped fact must stay recoverable");
  assert.ok(record.includes(content), "the overflow holds the whole pre-drop content");
  assert.match(record.split("\n", 1)[0], /^<!-- memory-overflow: .* entries dropped at .*-->$/);
});

test("overflow REPLACES rather than appends across successive over-budget writes", () => {
  const dir = makeTempDir("pd-memw-replace-");
  const target = join(dir, "notes.md");
  const overflow = join(dir, "overflow", "notes.md.overflow.md");
  const args = { path: target, budgetChars: 1200, overflowPath: overflow };
  boundedWrite({ ...args, content: `# Notes\n\n- run-one-marker\n${bullets(20)}` });
  boundedWrite({ ...args, content: `# Notes\n\n- run-two-marker\n${bullets(20)}` });
  const record = readFileSync(overflow, "utf8");
  assert.ok(record.includes("run-two-marker"));
  assert.ok(!record.includes("run-one-marker"), "the overflow mirrors the LAST write, not a log");
});

test("a pinned manual region is never touched by the budget, byte for byte", () => {
  const dir = makeTempDir("pd-memw-pinned-");
  const target = join(dir, "2026-09-03.md");
  const overflow = join(dir, "overflow", "day.md.overflow.md");
  const manual = "# Session Log\n\n- a hand-written line I must never lose\n- and a second one\n\n";
  const marker = "<!-- precompact:auto -->";
  const content = `${manual}${marker}\n\n## Work Summary\n\n${bullets(20)}`;
  const r = boundedWrite({
    path: target,
    content,
    budgetChars: 1500,
    overflowPath: overflow,
    splitEntries: (c) => markdownUnits(c, { pinBefore: manual.length + marker.length }),
  });
  const written = readFileSync(target, "utf8");
  assert.ok(written.startsWith(manual + marker), "the manual region survives byte for byte");
  assert.ok(written.length <= 1500);
  assert.ok(
    r.dropped.every((d) => d.startsWith("- fact")),
    "only auto bullets were dropped",
  );
});

test("pinned content alone over budget: written anyway, with a warning — never refused", () => {
  const dir = makeTempDir("pd-memw-pinnedbig-");
  const target = join(dir, "notes.md");
  const overflow = join(dir, "overflow", "notes.md.overflow.md");
  // No bullets at all: every unit is pinned structure, so nothing is droppable.
  const content = `# Notes\n\n${"prose line that cannot be dropped\n".repeat(80)}`;
  const r = boundedWrite({ path: target, content, budgetChars: 500, overflowPath: overflow });
  assert.equal(r.written, true);
  assert.equal(readFileSync(target, "utf8"), content, "the write always lands");
  assert.match(r.warning, /pinned content alone exceeds the 500-char budget — written anyway/);
  assert.ok(existsSync(overflow));
});

test("atomicity: no temp file is left behind on success", () => {
  const dir = makeTempDir("pd-memw-atomic-");
  atomicWrite(join(dir, "a.md"), "hello");
  assert.deepEqual(readdirSync(dir), ["a.md"]);
});

test("boundedWrite leaves no lock file behind", () => {
  const dir = makeTempDir("pd-memw-nolock-");
  const target = join(dir, "a.md");
  boundedWrite({ path: target, content: "- x\n", budgetChars: 5000 });
  assert.deepEqual(readdirSync(dir), ["a.md"]);
});

test("atomicity: a failing rename leaves the original intact and no temp file behind", () => {
  const dir = makeTempDir("pd-memw-atomic-fail-");
  const target = join(dir, "a.md");
  writeFileSync(target, "ORIGINAL");
  const removed = [];
  const fsLike = {
    existsSync,
    readdirSync,
    readFileSync,
    writeFileSync,
    mkdirSync,
    rmSync: (p) => removed.push(p),
    renameSync: () => {
      throw new Error("EPERM: simulated");
    },
  };
  assert.throws(() => atomicWrite(target, "NEW", { fsLike, retries: 0 }), /EPERM: simulated/);
  assert.equal(readFileSync(target, "utf8"), "ORIGINAL", "the original must survive");
  assert.equal(removed.length, 1, "the temp file is cleaned up");
  assert.match(removed[0], /\.tmp$/);
});

// Write an (empty-bodied) overflow record for `relTarget` under root's overflow dir.
function seedOverflow(root, relTarget) {
  mkdirSync(join(root, MEMORY_OVERFLOW_DIR), { recursive: true });
  writeFileSync(join(root, overflowPathFor(relTarget)), "<!-- memory-overflow -->\n\nbody\n");
}

test("overflow warning: zero files -> no line", () => {
  const root = makeTempDir("pd-memw-warn0-");
  assert.deepEqual(memoryWarnings(root), []);
});

test("overflow warning: one notes file -> one aggregate line, cleared after", () => {
  const root = makeTempDir("pd-memw-warn1-");
  seedOverflow(root, "session-notes.md");
  const lines = memoryWarnings(root);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /overflow: 1 file\(s\) \(notes\)/);
  assert.match(lines[0], /--prune-overflow/);
  assert.deepEqual(clearOverflow(root), ["session-notes.md.overflow.md"]);
  assert.deepEqual(memoryWarnings(root), []);
});

test("overflow warning: one daily file -> daily <date>, no range dash", () => {
  const root = makeTempDir("pd-memw-warn-day1-");
  seedOverflow(root, datedMemory("2026-09-15"));
  const lines = memoryWarnings(root);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /overflow: 1 file\(s\) \(daily 2026-09-15\)/);
});

test("overflow warning: mixed daily + notes -> one line, date range + notes, ordered", () => {
  const root = makeTempDir("pd-memw-warnmix-");
  // Seed out of order to prove the range is sorted, not insertion-ordered.
  for (const d of ["2026-09-19", "2026-09-10", "2026-09-13"]) seedOverflow(root, datedMemory(d));
  seedOverflow(root, "session-notes.md");
  const lines = memoryWarnings(root);
  assert.equal(lines.length, 1, "still exactly one aggregate line");
  assert.match(lines[0], /overflow: 4 file\(s\)/);
  assert.match(lines[0], /daily 2026-09-10–09-19/);
  assert.match(lines[0], /notes/);
});

test("MEMORY.md over budget is announced even though nothing writes it programmatically", () => {
  const root = makeTempDir("pd-memw-gamemem-");
  writeFileSync(join(root, GAME_MEMORY), "x".repeat(MEMORY_BUDGET_CHARS + 1));
  const lines = memoryWarnings(root);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /MEMORY\.md 6,001 chars stored, .*over the 6,000-char storage budget/);
  assert.match(lines[0], /--enforce/);
});

test("markdownUnits reconstructs its input exactly", () => {
  for (const c of ["", "a", "a\n", "# h\n\n- one\n- two", "\n\n\n", "- x\r\n- y\r\n"]) {
    assert.equal(
      markdownUnits(c)
        .map((u) => u.text)
        .join(""),
      c,
    );
  }
});
