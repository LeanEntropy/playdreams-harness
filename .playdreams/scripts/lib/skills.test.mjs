import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listCanonicalSkills, parseSkill } from "./skills.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

test("discovers core, engine and vendored skills; ignores dirs without SKILL.md", () => {
  const root = makeTempDir("skills-");
  try {
    const put = (rel) => {
      mkdirSync(join(root, rel), { recursive: true });
      writeFileSync(join(root, rel, "SKILL.md"), "---\nname: x\ndescription: y\n---\nbody\n");
    };
    put(".playdreams/skills/alpha");
    put(".playdreams/engines/godot/skills/beta");
    put(".playdreams/engines/web/agent-extensions/phaser-skills/gamma");
    mkdirSync(join(root, ".playdreams/skills/empty"), { recursive: true });
    const skills = listCanonicalSkills(root);
    assert.deepEqual(
      skills.map((s) => s.name),
      ["beta", "gamma", "alpha"],
    );
    assert.equal(skills.find((s) => s.name === "gamma").vendored, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSkill reads single-line frontmatter and strips quotes", () => {
  const p = parseSkill('---\nname: a\ndescription: "Use when x"\nglobs: ["a/**"]\n---\n# A\n');
  assert.equal(p.fields.description, "Use when x");
  assert.equal(p.body.trim(), "# A");
  assert.equal(parseSkill("no frontmatter"), null);
});

test("the real tree has at least 71 skills", () => {
  assert.ok(listCanonicalSkills(REPO_ROOT).length >= 71);
});
