import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { extractFromDocs, mergeRows, parseParamSpec } from "./balancing-seed.mjs";
import { BASE_HEADER, validateBalancing } from "./balancing-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("parseParamSpec parses the base fields and keeps colons in notes", () => {
  const r = parseParamSpec("movement:player_jump_height:3:tiles:float:must exceed a:b range");
  assert.deepEqual(r, {
    system: "movement",
    parameter: "player_jump_height",
    value: "3",
    unit: "tiles",
    type: "float",
    notes: "must exceed a:b range",
  });
});

test("parseParamSpec rejects too-few fields", () => {
  assert.throws(() => parseParamSpec("movement:speed:5"), /at least/);
});

test("mergeRows adds new rows and never overwrites an existing key", () => {
  const sheet = {
    header: [...BASE_HEADER],
    records: [
      { system: "movement", parameter: "speed", value: "5", unit: "tiles", type: "int", notes: "" },
    ],
  };
  const merged = mergeRows(sheet, [
    { system: "movement", parameter: "speed", value: "9", unit: "tiles", type: "int" }, // dup -> skipped
    { system: "combat", parameter: "hp", value: "12", unit: "hp", type: "int" }, // new
  ]);
  assert.equal(merged.added, 1);
  assert.deepEqual(merged.skipped, ["movement+speed"]);
  const speed = merged.records.find((r) => r.parameter === "speed");
  assert.equal(speed.value, "5", "existing value preserved");
});

test("mergeRows introduces an optional column when a row carries it", () => {
  const sheet = { header: [...BASE_HEADER], records: [] };
  const merged = mergeRows(sheet, [
    {
      system: "movement",
      parameter: "speed",
      value: "5",
      unit: "tiles",
      type: "int",
      source: "design",
    },
  ]);
  assert.ok(merged.header.includes("source"));
});

test("a seeded sheet validates end to end", () => {
  const sheet = { header: [...BASE_HEADER], records: [] };
  const merged = mergeRows(sheet, [
    parseParamSpec("movement:jump:3.2:tiles:float:"),
    parseParamSpec("combat:hp:12:hp:int:"),
  ]);
  const rows = [
    merged.header,
    ...merged.records.map((rec) => merged.header.map((h) => rec[h] ?? "")),
  ];
  const csv = rows.map((r) => r.join(",")).join("\r\n") + "\r\n";
  assert.equal(validateBalancing(csv).ok, true);
});

test("extractFromDocs pulls prose value lines from a GDD", () => {
  const dir = makeTempDir("bseed-");
  const docs = join(dir, "docs");
  mkdirSync(docs, { recursive: true });
  writeFileSync(
    join(docs, "GDD.md"),
    "# GDD\n\n- jump height 3 tiles\n- coyote time: 6 frames\n- some prose without a number here\n",
  );
  const rows = extractFromDocs(docs);
  assert.ok(rows.length >= 2);
  assert.ok(rows.every((r) => r.source === "assumption"));
  const jump = rows.find((r) => r.parameter === "jump_height");
  assert.equal(jump.value, "3");
  assert.equal(jump.type, "int");
});
