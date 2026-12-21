// @policy-test
// EVERY HOOK REGISTRATION IS UNIQUE PER MATCHER. log-knowledge.mjs appears 57 times in the stock
// settings — by design: each entry carries its own `if` spawn filter (one path scope each), so a
// process starts only for a matching path. What must never happen is an EXACT repeat (same hook
// command AND same `if`) under one event + matcher, or two groups with the same matcher: that runs
// and logs the hook twice. Stock is checked here; an existing project that already carries repeats
// is de-duplicated by the update's merge (settings-hooks-merge.mjs), proven below.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeHookEntries, normalizeCommand } from "./settings-hooks-merge.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STOCKS = [".claude/settings.json", ".playdreams/engines/web/settings.json"];
const keyOf = (e) => `${normalizeCommand(e.command)}|${e.if ?? ""}`;

/** `[event, matcher, problem]` for every repeat in a settings object. */
function hookRepeats(settings) {
  const out = [];
  for (const [event, groups] of Object.entries(settings?.hooks ?? {})) {
    const matchers = new Set();
    for (const g of groups) {
      const m = String(g.matcher ?? "");
      if (matchers.has(m)) out.push([event, m, "duplicate matcher group"]);
      matchers.add(m);
      const seen = new Set();
      for (const e of g.hooks ?? []) {
        if (seen.has(keyOf(e))) out.push([event, m, `repeated: ${keyOf(e)}`]);
        seen.add(keyOf(e));
      }
    }
  }
  return out;
}

test("no stock settings file registers a hook twice under one event + matcher", () => {
  for (const rel of STOCKS)
    assert.deepEqual(hookRepeats(JSON.parse(readFileSync(join(REPO, rel), "utf8"))), [], rel);
});

test("the update's merge collapses exact repeats an existing project already carries", () => {
  const stock = JSON.parse(readFileSync(join(REPO, ".claude/settings.json"), "utf8"));
  const target = JSON.parse(JSON.stringify(stock));
  const group = target.hooks.PostToolUse.find((g) => g.matcher === "Read");
  group.hooks.push(...group.hooks.map((e) => ({ ...e }))); // every Read entry twice
  target.hooks.PostToolUse.push(JSON.parse(JSON.stringify(group))); // and the group twice
  assert.ok(hookRepeats(target).length > 0);
  mergeHookEntries({ target, stock });
  assert.deepEqual(hookRepeats(target), []);
  assert.deepEqual(mergeHookEntries({ target, stock }).changes, [], "idempotent");
});
