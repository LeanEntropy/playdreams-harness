import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { classifyProtected, decide } from "./guard-generated.mjs";

test("blocks the vendored _bmad module", () => {
  assert.match(classifyProtected("_bmad/gds/workflows/x/instructions.md"), /vendored BMAD/);
});

test("blocks generated projections (skills/contexts/agents), incl. backslash paths", () => {
  assert.match(classifyProtected(".claude/skills/validate/SKILL.md"), /GENERATED projection/);
  assert.match(classifyProtected(".claude\\agents\\jen.md"), /GENERATED projection/);
  assert.match(classifyProtected("./.claude/contexts/dev.md"), /GENERATED projection/);
});

test("allows hand-authored and canonical files", () => {
  assert.equal(classifyProtected(".claude/commands/new-game.md"), null);
  assert.equal(classifyProtected(".claude/settings.json"), null);
  assert.equal(classifyProtected(".playdreams/skills/validate/SKILL.md"), null);
  assert.equal(classifyProtected("scenes/ui/hud.tscn"), null);
  assert.equal(classifyProtected("CLAUDE.md"), null);
});

test("decide: a `..` detour is normalized, `..name` is a child, a true escape is not policed", () => {
  const cwd = process.cwd();
  const w = (file_path) => decide({ tool_input: { file_path } }, cwd).block;
  assert.equal(w("x/../.claude/skills/validate/SKILL.md"), true, "detour back into a projection");
  assert.equal(w(join(cwd, ".claude", "agents", "jen.md")), true);
  assert.equal(w(join(cwd, "..claude", "skills", "a.md")), false, "`..claude/` is not `.claude/`");
  assert.equal(w(join("..", "other", ".claude", "skills", "a.md")), false, "outside the project");
});
