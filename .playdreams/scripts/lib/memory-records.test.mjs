import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  deriveId,
  isOrdinalId,
  lintRecords,
  parseRecordMeta,
  splitRecords,
  stripMeta,
} from "./memory-records.mjs";

const FX = join(dirname(fileURLToPath(import.meta.url)), "..", "__fixtures__", "memory-replay");
const read = (n) => readFileSync(join(FX, n), "utf-8");

test("splitRecords separates preamble from ## records", () => {
  const { preamble, records } = splitRecords(read("design-log.sample.md"));
  assert.match(preamble, /Design Log/);
  assert.equal(records.length, 2);
  assert.match(records[0].heading, /## 1\. Lesson/);
  assert.equal(records[1].index, 1);
});

test("deriveId reads numbered heading, parenthetical id, then ordinal fallback", () => {
  assert.equal(
    deriveId({ heading: "## 12. Lesson — 2026-01-01", index: 5 }, "design-log"),
    "design-log#12",
  );
  assert.equal(deriveId({ heading: "## Lesson — 2026-01-01 (L-ab)", index: 5 }, "art-log"), "L-ab");
  assert.equal(deriveId({ heading: "## note", index: 4 }, "growth-log"), "growth-log#ord5");
});

test("parseRecordMeta grandfathers absent metadata as approved/never-expires", () => {
  const { records } = splitRecords(read("design-log.sample.md"));
  const m0 = parseRecordMeta(records[0], "design-log");
  assert.deepEqual(m0, {
    id: "design-log#1",
    status: "approved",
    supersedes: null,
    expires: null,
    aliases: [],
  });
  const m1 = parseRecordMeta(records[1], "design-log");
  assert.equal(m1.status, "approved");
});

test("parseRecordMeta reads a present meta line (supersedes + explicit id)", () => {
  const { records } = splitRecords(read("superseded-chain.sample.md"));
  const m1 = parseRecordMeta(records[1], "design-log");
  assert.equal(m1.id, "design-log#2");
  assert.equal(m1.supersedes, "design-log#1");
});

test("lintRecords flags malformed present-metadata, ignores absent", () => {
  assert.equal(lintRecords(read("design-log.sample.md"), "design-log").ok, true);
  const bad = lintRecords(read("malformed-meta.sample.md"), "art-log");
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /status/.test(e.msg)));
  assert.ok(bad.errors.some((e) => /expires/.test(e.msg)));
});

test("lintRecords flags a supersedes id that does not exist in the log", () => {
  const md =
    "# Design Log\n\n## 1. x\n\n<!-- meta: id=design-log#1 status=approved supersedes=design-log#99 -->\n> body\n";
  const r = lintRecords(md, "design-log");
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /supersedes/.test(e.msg)));
});

test("parseRecordMeta reads aliases, lowercased; absent -> []", () => {
  const [r] = splitRecords(read("aliases.sample.md")).records;
  assert.deepEqual(parseRecordMeta(r, "art-log").aliases, ["palette", "colour", "hue"]);
  const [g] = splitRecords("## 1. X\n\n> y\n").records;
  assert.deepEqual(parseRecordMeta(g, "design-log").aliases, []);
});

test("stripMeta removes meta lines only", () => {
  assert.equal(stripMeta("<!-- meta: status=approved -->\n> a\n> b"), "> a\n> b");
});

test("lintRecords accepts supersedes found in knownIds, rejects bad alias", () => {
  const md = "## 2. L\n\n<!-- meta: supersedes=design-log#1 aliases=ok,bad_alias! -->\n> x\n";
  const r1 = lintRecords(md, "design-log", { knownIds: ["design-log#1"] });
  assert.deepEqual(
    r1.errors.map((e) => e.msg),
    ['alias "bad_alias!" not [letters/digits/-]{1,24}'],
  );
  assert.equal(lintRecords(md, "design-log").errors.length, 2);
});

test("isOrdinalId", () => {
  assert.equal(isOrdinalId("art-log#ord3", "art-log"), true);
  assert.equal(isOrdinalId("L-20260901-aaaaaa", "art-log"), false);
});

test("lintRecords rejects a duplicate record id and a calendar-impossible expiry", () => {
  const dup =
    "## 1. A\n\n<!-- meta: id=dup expires=2026-09-01 -->\n> old\n\n## 2. B\n\n<!-- meta: id=dup -->\n> live\n";
  assert.deepEqual(
    lintRecords(dup, "design-log").errors.map((e) => e.msg),
    ['duplicate id "dup"'],
  );
  const feb30 = "## 1. A\n\n<!-- meta: expires=2026-02-30 -->\n> x\n";
  assert.deepEqual(
    lintRecords(feb30, "design-log").errors.map((e) => e.msg),
    ['expires "2026-02-30" not a real YYYY-MM-DD'],
  );
});
