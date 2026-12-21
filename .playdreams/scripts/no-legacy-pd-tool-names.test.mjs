// @policy-test
// The one rename (plan decision 4): PD tools are `mcp__playdreams__<group>_<tool>`. A legacy tool id
// (`mcp__pd-…`, `mcp__pd_…`, any `game…design…knowledge` spelling) or a regex-class hook matcher
// naming one (`mcp__(pd[_-]godot…)`) may appear only in the rename machinery (permanent: it maps the
// old names for projects that still carry them). The alias window (settings allow entries, gate
// matchers, persona allowlists) closed in M3.2 (owner pulled it forward from 1.197.0, 2026-12-02):
// no allowlist, no expiry — unconditional. Test files are not scanned (they pin the rename
// handling). Scope: the shipped .playdreams/ and .claude/.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "./paths.mjs";

// Every legacy spelling: `mcp__pd-…`/`mcp__pd_…` and each `game…design…knowledge` separator form.
export const LEGACY_FAMILY = /mcp__(?:pd[-_]|game[-_]design[-_]knowledge__)/;
// The regex-class form a hook matcher uses (`mcp__(pd[_-]godot[_-]engineering|…)__.*`).
export const LEGACY_MATCHER = /mcp__\([^"\n]*(?:pd|game)\[[-_]{2}\]/;
const isLegacy = (text) => LEGACY_FAMILY.test(text) || LEGACY_MATCHER.test(text);
const TEST_SUPPORT = /\.test\.(mjs|js|ts)$|(^|\/)lib\/[^/]*(fixture|testkit)[^/]*\.mjs$/;
const SCAN = [".playdreams", ".claude"];
const SKIP_DIRS = new Set(["node_modules", "var", "dist", "mcp-external"]);
const EXT = /\.(mjs|js|ts|md|json)$/;
// Gitignored agent worktrees: whole checkouts of other branches, never shipped from this one.
const SKIP_PATHS = new Set([".claude/worktrees"]);

// Permanent: the modules that hold or apply the rename tables.
export const RENAME_TABLE = [
  ".playdreams/scripts/lib/mcp-renamed.mjs",
  ".playdreams/scripts/lib/pd-tool-names.mjs",
  ".playdreams/scripts/migrations/pd-gdk.mjs",
  ".playdreams/scripts/migrations/playdreams-mcp.mjs",
  // The retired-tool table: every spelling a customized file may still call (lib/retired-tools.mjs).
  ".playdreams/scripts/retired-tools.json",
];

function files() {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const p = join(dir, e.name);
      if (SKIP_PATHS.has(relative(HARNESS_ROOT, p).replaceAll("\\", "/"))) continue;
      if (e.isDirectory()) walk(p);
      else if (EXT.test(e.name)) out.push(relative(HARNESS_ROOT, p).replaceAll("\\", "/"));
    }
  };
  for (const d of SCAN) walk(join(HARNESS_ROOT, d));
  return out.filter((rel) => !TEST_SUPPORT.test(rel)).sort();
}

const holders = () =>
  files().filter((rel) => isLegacy(readFileSync(join(HARNESS_ROOT, rel), "utf8")));

test("legacy PD tool ids appear only in the rename table", () => {
  const allowed = new Set(RENAME_TABLE);
  const stray = holders().filter((rel) => !allowed.has(rel));
  assert.deepEqual(stray, [], "use mcp__playdreams__<group>_<tool> (lib/pd-tool-names.mjs)");
});

test("the regex-class matcher form is caught, the unified form is not", () => {
  assert.ok(LEGACY_MATCHER.test('"mcp__(pd[_-]godot[_-]engineering|x)__.*"'));
  assert.ok(LEGACY_MATCHER.test("mcp__(game[-_]design[-_]knowledge)__.*"));
  assert.equal(isLegacy("mcp__playdreams__godot_.*|mcp__playdreams__art_(?!list$).*"), false);
});
