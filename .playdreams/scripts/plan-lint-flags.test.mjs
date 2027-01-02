import assert from "node:assert/strict";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";
import { planLintVerdict } from "./plan-lint.mjs";
import { cliFlagsFromRepo, newFlagClaims, takenFlags } from "./plan-lint-flags.mjs";

const flags = { "telemetry-report.mjs": new Set(["--by", "--central", "--usage"]) };
const cliFlags = (name) => flags[name] ?? null;

test("newFlagClaims reads only `<cli> --flag` spans on a line that says new flag", () => {
  const text = [
    "- New flag: `telemetry-report.mjs --usage` prints the usage view.",
    "- Adds a new flag `node .playdreams/scripts/telemetry-report.mjs --cost --by stage`.",
    "- Run `telemetry-report.mjs --by stage` to compare.", // no "new flag" -> not a claim
    "```",
    "new flag `telemetry-report --usage`", // fenced -> skipped
    "```",
  ].join("\n");
  assert.deepEqual(newFlagClaims(text), [
    { cli: "telemetry-report.mjs", flag: "--usage", line: 1 },
    { cli: "telemetry-report.mjs", flag: "--cost", line: 2 },
    { cli: "telemetry-report.mjs", flag: "--by", line: 2 },
  ]);
});

test("takenFlags flags a claimed-new flag the CLI already has; unknown CLIs are not judged", () => {
  const text = "New flag `telemetry-report --usage`; new flag `brand-new-tool.mjs --x`.";
  const v = takenFlags(text, cliFlags);
  assert.equal(v.length, 1);
  assert.equal(v[0].rule, "new-flag-taken");
  assert.match(v[0].message, /telemetry-report\.mjs already has --usage/);
});

test("planLintVerdict fails on a taken flag when the CLI supplies the lookup", () => {
  const r = planLintVerdict("Add a new flag `telemetry-report.mjs --usage`.\n", {
    trackedFiles: [],
    lintBlocks: () => [],
    cliFlags,
  });
  assert.equal(r.verdict, "fail");
  assert.ok(r.violations.some((x) => x.rule === "new-flag-taken"));
});

test("cliFlagsFromRepo finds a flag the index's key-flag column omits (telemetry-report --usage)", () => {
  const lookup = cliFlagsFromRepo(repoRoot(import.meta.url));
  assert.ok(lookup("telemetry-report.mjs").has("--usage"));
  assert.equal(lookup("no-such-cli.mjs"), null);
});
