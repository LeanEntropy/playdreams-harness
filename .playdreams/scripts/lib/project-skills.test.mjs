import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { markAsDevRepo } from "./dev-repo.fixtures.test.mjs";
import {
  invalidProjectSkills,
  projectSkillProjection,
  shortenSlug,
  skillTarget,
} from "./project-skills.mjs";
import { checkDraftText } from "./skill-check.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

test("the target is project-local outside the dev repo", () => {
  const root = makeTempDir("pd-ps-");
  assert.deepEqual(skillTarget(root, "hex"), {
    dir: ".playdreams/project-skills/local-hex",
    name: "local-hex",
    scope: "project",
  });
});

test("a long slug is shortened so local-<slug> fits 64 chars", () => {
  const root = makeTempDir("pd-ps-long-");
  const slug = ["a".repeat(20), "b".repeat(20), "c".repeat(20), "d".repeat(5)].join("-");
  const t = skillTarget(root, slug);
  assert.ok(t.name.length <= 64);
  assert.equal(t.name, `local-${"a".repeat(20)}-${"b".repeat(20)}`);
  assert.deepEqual(
    checkDraftText(`---\nname: ${t.name}\ndescription: Use when x.\n---\nBody.\n`, {
      name: t.name,
    }),
    [],
  );
  assert.equal(shortenSlug("z".repeat(70), 58), "z".repeat(58));
});

test("lib/skills.mjs stays a leaf: it imports only node built-ins", () => {
  const src = readFileSync(new URL("./skills.mjs", import.meta.url), "utf8");
  for (const m of src.matchAll(/^import .* from "([^"]+)";$/gm)) assert.match(m[1], /^node:/);
});

test("in the harness dev repo the target is a shipped harness skill", () => {
  const root = makeTempDir("pd-ps-dev-");
  markAsDevRepo(root);
  assert.deepEqual(skillTarget(root, "hex"), {
    dir: ".playdreams/skills/hex",
    name: "hex",
    scope: "harness",
  });
});

test("projectSkillProjection maps only the project-skills tree", () => {
  assert.equal(
    projectSkillProjection(".playdreams/project-skills/local-hex/refs/a.md"),
    ".claude/skills/local-hex/refs/a.md",
  );
  assert.equal(projectSkillProjection(".playdreams/skills/hex/SKILL.md"), null);
});

test("invalidProjectSkills names a missing SKILL.md, a missing prefix and a bad draft", () => {
  const root = makeTempDir("pd-ps-bad-");
  const ok = (n) => `---\nname: ${n}\ndescription: Use when x.\n---\nBody.\n`;
  put(root, ".playdreams/project-skills/local-good/SKILL.md", ok("local-good"));
  put(root, ".playdreams/project-skills/local-empty/notes.md", "x");
  put(root, ".playdreams/project-skills/plain/SKILL.md", ok("plain"));
  put(
    root,
    ".playdreams/project-skills/local-bad/SKILL.md",
    ok("local-bad").replace("Use when", "For"),
  );
  const lines = invalidProjectSkills(root);
  assert.equal(lines.length, 3, lines.join("\n"));
  assert.ok(lines.every((l) => l.startsWith("invalid project skill: ")));
  assert.match(lines.join("\n"), /local-empty.*SKILL\.md/);
  assert.match(lines.join("\n"), /plain.*local-/);
  assert.match(lines.join("\n"), /local-bad.*trigger/);
  assert.deepEqual(invalidProjectSkills(makeTempDir("pd-ps-none-")), []);
});
