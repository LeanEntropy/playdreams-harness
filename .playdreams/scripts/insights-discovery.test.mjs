// @policy-exempt: unit test of insights discovery
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { parseInsightLines } from "./auto-insights.mjs";
import { CATEGORIES, makeInsight } from "./harness-insights.mjs";
import { FAILURE_CATEGORIES, validateInsightFields } from "./insights-schema.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, repoRoot } from "./paths.mjs";

// Agents KB Stage 5: an insight can report a better way, not only a defect (`discovery`).

const ROOT = repoRoot(import.meta.url);
const read = (rel) => readFileSync(nodePath.join(ROOT, rel), "utf8");

test("discovery is a category and not a failure category", () => {
  assert.ok(CATEGORIES.includes("discovery"));
  assert.ok(!FAILURE_CATEGORIES.includes("discovery"));
});

test("a resolved discovery needs no --fix", () => {
  const f = validateInsightFields({
    category: "discovery",
    observation: "a better export path",
    resolved: "yes",
  });
  assert.equal(f.resolved, true);
  assert.equal(f.fix, undefined);
  const rec = makeInsight({ category: "discovery", observation: "x", resolved: true });
  assert.equal(rec.category, "discovery");
});

test("CLI: `harness-insights.mjs discovery` appends without --fix", () => {
  const root = makeTempDir("insight-discovery-");
  const cli = nodePath.join(ROOT, ".playdreams/scripts/harness-insights.mjs");
  const r = spawnSync(
    process.execPath,
    [cli, "discovery", "batch the capture calls in one pass", "--resolved", "yes", "--root", root],
    { windowsHide: true, cwd: root, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(r.status, 0, r.stderr);
  const rows = readFileSync(nodePath.join(root, HARNESS_INSIGHTS), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].category, "discovery");
  assert.equal(rows[0].resolved, true);
  assert.equal(rows[0].fix, undefined);
});

test("auto-insights parses `insight: [discovery] …` as discovery, not friction", () => {
  const r = parseInsightLines("insight: [discovery] the atlas packer beats manual slicing");
  assert.equal(r.length, 1);
  assert.equal(r[0].category, "discovery");
});

// 5.2 wording: every surface that asks an agent for insights names discoveries beside friction.
const SURFACES = [
  ".agents/skills/civi/role.md", // composed: the insight bullet is the _base/insights.md fragment (Task 7.5)
  ".agents/skills/jen/role.md",
  ".agents/skills/dani/role.md",
  ".playdreams/workers/pd-implementer.md",
  ".playdreams/workers/pd-reviewer.md",
  ".playdreams/agent-extensions/_dev-story-harness-wrapper.md",
];

for (const rel of SURFACES) {
  test(`${rel} asks for friction or discoveries`, () => {
    assert.match(read(rel), /friction or discoveries/);
  });
}

test("the doctrine insight line covers finding a better way", () => {
  assert.match(read(".playdreams/harness-doctrine.md"), /or you find a\s+better way/);
});

test("_harness-insights.md and _lessons.md both state the insight-vs-lesson rule", () => {
  for (const rel of [
    ".playdreams/agent-extensions/_harness-insights.md",
    ".playdreams/agent-extensions/_lessons.md",
  ]) {
    const doc = read(rel);
    assert.match(doc, /\*\*Insight vs lesson\.\*\*/, rel);
    assert.match(doc, /One discovery may yield both/, rel);
  }
});
