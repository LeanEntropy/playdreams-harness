import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  localDay,
  NOTICE_STAMP,
  readStamp,
  recordActivity,
  recordPromptActivity,
  writeStamp,
} from "./notice-stamp.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("localDay formats the LOCAL calendar day", () => {
  assert.equal(localDay(new Date(2026, 10, 14, 23, 59).getTime()), "2026-11-14");
  assert.equal(localDay(new Date(2026, 0, 3, 0, 1).getTime()), "2026-01-03");
});

test("recordPromptActivity with no prior stamp records idleMs null", () => {
  const root = makeTempDir("pd-ns-");
  recordPromptActivity(root, 5000);
  const s = readStamp(root);
  assert.equal(s.idleMs, null);
  assert.equal(s.lastActivityAt, 5000);
});

test("recordPromptActivity measures idle since the previous activity", () => {
  const root = makeTempDir("pd-ns-");
  recordActivity(root, 1000);
  recordPromptActivity(root, 1000 + 1_800_000);
  const s = readStamp(root);
  assert.equal(s.idleMs, 1_800_000);
  assert.equal(s.lastActivityAt, 1000 + 1_800_000);
});

test("writeStamp merges: day survives a later recordActivity", () => {
  const root = makeTempDir("pd-ns-");
  writeStamp(root, { day: "2026-11-14" });
  recordActivity(root, 42);
  const s = readStamp(root);
  assert.equal(s.day, "2026-11-14");
  assert.equal(s.lastActivityAt, 42);
});

test("a corrupt stamp reads as {} and writeStamp still succeeds", () => {
  const root = makeTempDir("pd-ns-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, NOTICE_STAMP), "﻿{bad");
  assert.deepEqual(readStamp(root), {});
  writeStamp(root, { day: "2026-11-14" });
  assert.equal(readStamp(root).day, "2026-11-14");
});

test("a BOM-prefixed valid stamp still reads", () => {
  const root = makeTempDir("pd-ns-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, NOTICE_STAMP), '﻿{"day":"2026-11-13"}');
  assert.equal(readStamp(root).day, "2026-11-13");
});

test("nothing throws on an unwritable root", () => {
  const root = makeTempDir("pd-ns-");
  writeFileSync(join(root, ".playdreams"), "a file, not a dir");
  assert.doesNotThrow(() => writeStamp(root, { day: "x" }));
  assert.doesNotThrow(() => recordPromptActivity(root, 1));
  assert.deepEqual(readStamp(root), {});
});
