// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { install } from "./install-into.mjs";
import { writeCandidate } from "./lesson-events.mjs";
import { PROJECT_SKILLS_DIR } from "./lib/project-skills.mjs";
import { OVERLAP_STATE } from "./lib/skill-overlap.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// --- update-time skill overlap (Task 11): a new harness skill vs the project's own local- skills ---

// A minimal source that ships only .playdreams/skills, and an empty target project.
function updateFixture() {
  const root = makeTempDir("skill-overlap-install-");
  const source = join(root, "src");
  const target = join(root, "proj");
  const manifest = join(source, ".playdreams", "template-manifest.json");
  mkdirSync(dirname(manifest), { recursive: true });
  writeFileSync(
    manifest,
    JSON.stringify({ managed: { files: [], directories: [".playdreams/skills"] } }),
  );
  mkdirSync(target, { recursive: true });
  return { source, target };
}
const skillText = (name, description) => `---
name: ${name}
description: ${description}
---
Steps.
`;
function writeSkillAt(p, name, description) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, skillText(name, description));
  return p;
}
const writeLocalSkill = (target, name, description) =>
  writeSkillAt(join(target, PROJECT_SKILLS_DIR, name, "SKILL.md"), name, description);
const writeHarnessSkill = (source, name, description) =>
  writeSkillAt(join(source, ".playdreams", "skills", name, "SKILL.md"), name, description);
function closedGapFor(target, name, { queryKey }) {
  writeCandidate(target, {
    id: "G-20261111-abc123",
    kind: "skill-gap",
    status: "closed",
    queryKey,
    proposedName: name.replace(/^local-/, ""),
    installed: {
      path: `${PROJECT_SKILLS_DIR}/${name}/SKILL.md`,
      sha256: "x",
      at: "2026-11-11T00:00:00Z",
    },
  });
}
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const noGit = () => [];

test("an incoming harness skill that overlaps a local one is reported; the local file is untouched", () => {
  const { source, target } = updateFixture();
  const local = writeLocalSkill(
    target,
    "local-hex-grid-layout",
    "Use when laying out a hex grid board.",
  );
  closedGapFor(target, "local-hex-grid-layout", { queryKey: "grid hex layout" });
  writeHarnessSkill(source, "hex-grid-layout", "Use when building a hex grid layout for a board.");
  const before = sha256(readFileSync(local));
  const report = install({ sourceRoot: source, targetRoot: target, gitTracked: noGit });
  const o = report.skillOverlaps.find((x) => x.local === "local-hex-grid-layout");
  assert.equal(o.harnessSkill, "hex-grid-layout");
  assert.deepEqual([...o.reasons].sort(), [
    "covers-gap",
    "description-overlap",
    "from-this-project",
  ]);
  assert.equal(sha256(readFileSync(local)), before);
  assert.ok(JSON.parse(readFileSync(join(target, OVERLAP_STATE), "utf8"))["local-hex-grid-layout"]);
});

test("a non-overlapping or unchanged harness skill is not reported", () => {
  const { source, target } = updateFixture();
  writeLocalSkill(target, "local-hex-grid-layout", "Use when laying out a hex grid board.");
  writeHarnessSkill(source, "audio-mixing", "Use when balancing music and sound effect levels.");
  const opts = { sourceRoot: source, targetRoot: target, gitTracked: noGit };
  assert.deepEqual(install(opts).skillOverlaps, []);
  writeHarnessSkill(target, "hex-grid-layout", "Use when building a hex grid layout for a board.");
  writeHarnessSkill(source, "hex-grid-layout", "Use when building a hex grid layout for a board.");
  assert.deepEqual(install(opts).skillOverlaps, [], "unchanged skill: not in copied");
});

test("a dry run reports overlaps but writes no state", () => {
  const { source, target } = updateFixture();
  writeLocalSkill(target, "local-hex-grid-layout", "Use when laying out a hex grid board.");
  writeHarnessSkill(source, "hex-grid-layout", "Use when building a hex grid layout for a board.");
  const report = install({
    sourceRoot: source,
    targetRoot: target,
    dryRun: true,
    gitTracked: noGit,
  });
  assert.equal(report.skillOverlaps.length, 1);
  assert.equal(existsSync(join(target, OVERLAP_STATE)), false);
});
