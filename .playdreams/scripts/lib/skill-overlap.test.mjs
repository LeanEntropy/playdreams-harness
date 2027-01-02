import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  changedHarnessSkills,
  dismissOverlap,
  OVERLAP_STATE,
  overlapLines,
  overlapReasons,
  pendingOverlapLines,
  recordOverlaps,
  tokenOverlap,
} from "./skill-overlap.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("tokenOverlap on empty sets is zero", () => {
  assert.deepEqual(tokenOverlap(new Set(), new Set()), { overlap: 0, ratio: 0 });
  assert.deepEqual(tokenOverlap(new Set(["a"]), new Set()), { overlap: 0, ratio: 0 });
  assert.deepEqual(tokenOverlap(new Set(["a", "b"]), new Set(["b", "c", "d"])), {
    overlap: 1,
    ratio: 0.5,
  });
});

test("overlapReasons with only a name match returns from-this-project", () => {
  const local = { name: "local-terrain", description: "Use when sculpting cliffs." };
  const incoming = { name: "terrain", description: "Use when tuning reverb." };
  assert.deepEqual(overlapReasons(local, incoming), ["from-this-project"]);
  const nominated = {
    name: "local-alpha",
    description: "Use when charting rivers.",
    nominatedAs: "zeta-tool",
  };
  assert.deepEqual(
    overlapReasons(nominated, { name: "zeta-tool", description: "Use when tuning reverb." }),
    ["from-this-project"],
  );
  assert.deepEqual(
    overlapReasons(local, { name: "mixer", description: "Use when tuning reverb." }),
    [],
  );
});

test("changedHarnessSkills keeps only shipped and engine SKILL.md paths", () => {
  assert.deepEqual(
    changedHarnessSkills([
      ".playdreams/skills/a/SKILL.md",
      ".playdreams/engines/godot/skills/b/SKILL.md",
      ".playdreams/skills/a/notes.md",
      ".playdreams/project-skills/local-c/SKILL.md",
      ".claude/skills/a/SKILL.md",
    ]),
    [".playdreams/skills/a/SKILL.md", ".playdreams/engines/godot/skills/b/SKILL.md"],
  );
});

test("overlapLines: the fixed format, and the from-this-project suffix", () => {
  const [a, b] = overlapLines([
    { local: "local-a", harnessSkill: "x", reasons: ["description-overlap"] },
    { local: "local-b", harnessSkill: "b", reasons: ["from-this-project"] },
  ]);
  assert.equal(
    a,
    "[update] skill overlap: local-a ↔ x (description-overlap) — review it; nothing was changed. Keep, delete .playdreams/project-skills/local-a/ to retire, or: skill-author.mjs overlaps --dismiss local-a",
  );
  assert.ok(
    b.endsWith(" — the harness now ships a skill made from this project's gap or nomination"),
  );
});

test("pendingOverlapLines omits a dismissed entry; a re-flag keeps the dismissal", () => {
  const root = makeTempDir("skill-overlap-");
  try {
    const p = join(root, OVERLAP_STATE);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "{}");
    recordOverlaps(root, [
      { local: "local-a", harnessSkill: "a", reasons: ["description-overlap"] },
      { local: "local-b", harnessSkill: "b", reasons: ["from-this-project"] },
    ]);
    dismissOverlap(root, "local-b");
    const lines = pendingOverlapLines(root);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /skill overlap: local-a/);
    recordOverlaps(root, [{ local: "local-b", harnessSkill: "b", reasons: ["from-this-project"] }]);
    assert.equal(pendingOverlapLines(root).length, 1, "the owner's dismissal holds");
    assert.throws(() => dismissOverlap(root, "local-zzz"), /no skill overlap is flagged/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
