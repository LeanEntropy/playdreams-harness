// @policy-test
// THE 300-LINE CAP, AS A RATCHET. The rule lived only in the operator's global CLAUDE.md, where it
// was aspirational: 109 non-test modules were already over it. This makes the decidable part code:
// a NEW non-test `.mjs` under .playdreams/{scripts,hooks} must fit in LINE_CAP; the files that were
// over at the freeze are exempt BY NAME in line-cap-frozen.mjs (their size at the freeze recorded
// for the reader — not enforced, so the ratchet never fails a pre-existing file for growing). The
// list only shrinks: a frozen file that drops to the cap, or leaves the tree, must be pruned.
// Test files are outside the cap by decision.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { FROZEN_OVER_CAP, LINE_CAP, mandatedLineCount } from "./line-cap-frozen.mjs";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const SCAN_DIRS = [".playdreams/scripts", ".playdreams/hooks"];
const SKIP_DIRS = new Set(["node_modules", "dist"]);

export const countLines = (text) =>
  text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

export function nonTestModules(root = REPO_ROOT) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
        continue;
      }
      if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs"))
        out.push(relative(root, p).replaceAll("\\", "/"));
    }
  };
  for (const d of SCAN_DIRS) walk(join(root, d));
  return out.sort();
}

const sizes = new Map(
  nonTestModules().map((rel) => {
    const text = readFileSync(join(REPO_ROOT, rel), "utf8");
    return [rel, countLines(text) - mandatedLineCount(text)];
  }),
);

test(`LINE CAP: no non-test module outside the frozen list exceeds ${LINE_CAP} lines`, () => {
  const over = [...sizes].filter(([rel, n]) => n > LINE_CAP && !(rel in FROZEN_OVER_CAP));
  assert.deepEqual(
    over.map(([rel, n]) => `${rel} (${n})`),
    [],
    `a NEW module must fit in ${LINE_CAP} lines — split it. The frozen list is for files that were ` +
      "over at the freeze, never for a file written after it.",
  );
});

test("LINE CAP: the frozen list only shrinks — a file now under the cap, or gone, is pruned", () => {
  const stale = [];
  for (const [rel, frozenAt] of Object.entries(FROZEN_OVER_CAP)) {
    if (!existsSync(join(REPO_ROOT, rel))) stale.push(`${rel}: no longer on disk`);
    else if (sizes.get(rel) <= LINE_CAP)
      stale.push(`${rel}: now ${sizes.get(rel)} lines (≤ ${LINE_CAP}) — the cap holds it again`);
    assert.ok(
      Number.isInteger(frozenAt) && frozenAt > LINE_CAP,
      `${rel}: frozen size must be an integer over the cap`,
    );
  }
  assert.deepEqual(
    stale,
    [],
    "delete these entries from line-cap-frozen.mjs — a list nobody prunes is a list nobody reads",
  );
});

test("countLines counts newline-terminated lines the same with and without a trailing newline", () => {
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines("a\nb"), 2);
  assert.equal(countLines(""), 0);
});
