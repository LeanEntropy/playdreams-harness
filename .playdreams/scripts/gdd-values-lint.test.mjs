import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { lintDocs, scanMarkdown } from "./gdd-values-lint.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("a value TABLE with >=3 numeric rows is a hard fail", () => {
  const md = [
    "## Boosters",
    "",
    "| item | cost |",
    "|---|---|",
    "| bomb | 80 |",
    "| swap | 120 |",
    "| shuffle | 200 |",
    "",
  ].join("\n");
  const r = scanMarkdown(md, "docs/GDD.md");
  assert.equal(r.hard.length, 1);
  assert.match(r.hard[0], /value TABLE/);
});

test("fewer than 3 numeric rows does not hard-fail", () => {
  const md = ["| item | cost |", "|---|---|", "| bomb | 80 |", "| swap | 120 |"].join("\n");
  assert.equal(scanMarkdown(md, "f").hard.length, 0);
});

test("a table with no value/cost/price/hp/damage/amount column is ignored", () => {
  const md = [
    "| mechanic | description |",
    "|---|---|",
    "| jump | leap |",
    "| dash | quick |",
    "| slide | low |",
  ].join("\n");
  assert.equal(scanMarkdown(md, "f").hard.length, 0);
});

test("an example-captioned table is exempt", () => {
  const md = [
    "## Costs (illustrative example)",
    "| item | cost |",
    "|---|---|",
    "| bomb | 80 |",
    "| swap | 120 |",
    "| shuffle | 200 |",
  ].join("\n");
  assert.equal(scanMarkdown(md, "f").hard.length, 0);
});

test("rows individually tagged (example) drop below the threshold", () => {
  const md = [
    "| item | cost |",
    "|---|---|",
    "| bomb | 80 | (example)",
    "| swap | 120 | (example)",
    "| shuffle | 200 |",
  ].join("\n");
  // only 1 unmarked numeric row -> not a hard fail
  assert.equal(scanMarkdown(md, "f").hard.length, 0);
});

test("prose value lines are advisory, not hard", () => {
  const md = "## Movement\n\n- jump height 3 tiles\n- coyote time 6 frames\n";
  const r = scanMarkdown(md, "f");
  assert.equal(r.hard.length, 0);
  assert.ok(r.advisory.length >= 2);
});

test("a table inside a code fence is ignored", () => {
  const md = [
    "```",
    "| item | cost |",
    "|---|---|",
    "| bomb | 80 |",
    "| swap | 120 |",
    "| x | 9 |",
    "```",
  ].join("\n");
  assert.equal(scanMarkdown(md, "f").hard.length, 0);
});

test("lintDocs over a docs tree: clean GDD passes, one with a value table fails", () => {
  const dir = makeTempDir("vlint-");
  const docs = join(dir, "docs");
  mkdirSync(join(docs, "features"), { recursive: true });
  writeFileSync(join(docs, "GDD.md"), "# GDD\n\n## Core loop\n\nThe player jumps and dashes.\n");
  let r = lintDocs(docs);
  assert.equal(r.ok, true);
  assert.equal(r.files.length, 1);
  writeFileSync(
    join(docs, "features", "combat.md"),
    "## HP\n\n| enemy | hp |\n|---|---|\n| a | 10 |\n| b | 20 |\n| c | 30 |\n",
  );
  r = lintDocs(docs);
  assert.equal(r.ok, false);
  assert.equal(r.files.length, 2);
});
