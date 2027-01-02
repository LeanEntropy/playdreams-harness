import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { overflowSummaryLine } from "./memory-units.mjs";
import {
  overflowNames,
  PRESERVED_FILE,
  PRUNED_LOG,
  pendingOverflowNames,
  sha256,
} from "./overflow-preserved.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function dirWith(files) {
  const dir = makeTempDir("pd-ovp-");
  mkdirSync(dir, { recursive: true });
  for (const [n, s] of Object.entries(files)) writeFileSync(join(dir, n), s);
  return dir;
}

test("bookkeeping files are never overflow records", () => {
  const dir = dirWith({ "a.md.overflow.md": "a", [PRESERVED_FILE]: "{}", [PRUNED_LOG]: "" });
  assert.deepEqual(overflowNames(dir), ["a.md.overflow.md"]);
});

test("a file whose bytes match its preserved record is not pending; a changed one is", () => {
  const dir = dirWith({ "a.md.overflow.md": "A", "b.md.overflow.md": "B" });
  const rec = {
    "a.md.overflow.md": { sha256: sha256(Buffer.from("A")) },
    "b.md.overflow.md": { sha256: sha256(Buffer.from("old")) },
  };
  writeFileSync(join(dir, PRESERVED_FILE), JSON.stringify(rec));
  assert.deepEqual(pendingOverflowNames(dir), ["b.md.overflow.md"]);
});

test("a malformed registry preserves nothing — every file stays pending", () => {
  const dir = dirWith({ "a.md.overflow.md": "A", [PRESERVED_FILE]: "not json" });
  assert.deepEqual(pendingOverflowNames(dir), ["a.md.overflow.md"]);
});

test("the summary line names --prune-overflow and stays within STATUS_LINE_MAX", () => {
  const names = [
    "2026-09-10.md.overflow.md",
    "2026-09-24.md.overflow.md",
    "session-notes.md.overflow.md",
    "MEMORY.md.overflow.md",
  ];
  const line = overflowSummaryLine(names);
  assert.match(line, /--prune-overflow/);
  assert.ok(line.length <= 300);
});
