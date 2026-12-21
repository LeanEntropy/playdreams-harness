// @policy-test
// Execution-mode fields (`async`, `asyncRewake`) are STOCK-owned: a project file that lost one gets
// it back on install/update. Without this, studio-rewake (asyncRewake Stop hook) would run
// synchronously and hold every turn end for up to ~9 minutes. Structural over every shipped stock
// settings file, so a new field on a stock entry that the merge does not own fails here.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hookFileOf, mergeHookEntries, STOCK_FIELDS } from "./settings-hooks-merge.mjs";

const ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXEC_MODE = ["async", "asyncRewake"];
const STOCKS = [
  ".claude/settings.json",
  ".playdreams/engines/web/settings.json",
  ".playdreams/profiles/art/settings.json",
].filter((rel) => nodeFs.existsSync(nodePath.join(ROOT, rel)));

const read = (rel) => JSON.parse(nodeFs.readFileSync(nodePath.join(ROOT, rel), "utf8"));
function* harnessEntries(settings) {
  for (const [event, groups] of Object.entries(settings.hooks ?? {}))
    for (const g of groups)
      for (const e of g.hooks ?? []) if (hookFileOf(e.command)) yield { event, g, e };
}

test("every field a stock hook entry carries is stock-owned by the merge", () => {
  for (const f of EXEC_MODE) assert.ok(STOCK_FIELDS.includes(f), `${f} is stock-owned`);
  for (const rel of STOCKS)
    for (const { e } of harnessEntries(read(rel)))
      for (const k of Object.keys(e))
        assert.ok(STOCK_FIELDS.includes(k), `${rel}: field ${k} on ${hookFileOf(e.command)}`);
});

test("a project that dropped an execution-mode field gets it back, exactly", () => {
  assert.ok(STOCKS.length >= 1);
  let restored = 0;
  for (const rel of STOCKS) {
    const stock = read(rel);
    const target = structuredClone(stock);
    for (const { e } of harnessEntries(target))
      for (const f of EXEC_MODE) if (f in e && delete e[f]) restored++;
    // and a user who put an execution-mode field on a stock sync entry loses it (stock owns it)
    const first = harnessEntries(target).next().value.e;
    const firstStockHas = Object.hasOwn(harnessEntries(stock).next().value.e, "async");
    if (!firstStockHas) first.async = true;
    mergeHookEntries({ target, stock, shippedHooks: [] });
    const got = [...harnessEntries(target)];
    for (const { event, g, e: se } of harnessEntries(stock)) {
      const te = got.find(
        (t) =>
          t.event === event &&
          (t.g.matcher ?? "") === (g.matcher ?? "") &&
          hookFileOf(t.e.command) === hookFileOf(se.command) &&
          (t.e.if ?? "") === (se.if ?? ""),
      );
      assert.ok(te, `${rel}: ${event} ${hookFileOf(se.command)} present`);
      for (const f of EXEC_MODE)
        assert.equal(te.e[f], se[f], `${rel}: ${event} ${hookFileOf(se.command)} ${f}`);
    }
  }
  assert.ok(restored >= 1, "the shipped stock carries at least one execution-mode field");
});

test("studio-rewake: Stop and SessionStart clear|resume, both asyncRewake, in both stock files", () => {
  for (const rel of [".claude/settings.json", ".playdreams/profiles/art/settings.json"]) {
    const rows = [...harnessEntries(read(rel))].filter(
      ({ e }) => hookFileOf(e.command) === "studio-rewake.mjs",
    );
    const by = (ev) => rows.filter((r) => r.event === ev);
    assert.equal(by("Stop").length, 1, `${rel}: one Stop entry`);
    assert.equal(by("SessionStart").length, 1, `${rel}: one SessionStart entry`);
    assert.equal(by("SessionStart")[0].g.matcher, "clear|resume", rel);
    for (const { event, e } of rows) {
      assert.equal(e.asyncRewake, true, `${rel}: ${event} asyncRewake`);
      assert.equal(e.timeout, by("Stop")[0].e.timeout, `${rel}: ${event} same timeout`);
    }
  }
});
