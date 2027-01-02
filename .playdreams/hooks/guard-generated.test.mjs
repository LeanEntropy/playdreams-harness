import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { prependMarker } from "../scripts/projection-build.mjs";
import { classifyProtected, decide } from "./guard-generated.mjs";

test("blocks the vendored _bmad module", () => {
  assert.match(classifyProtected("_bmad/gds/workflows/x/instructions.md"), /vendored BMAD/);
});

test("allows hand-authored and canonical files", () => {
  assert.equal(classifyProtected(".playdreams/commands/new-game.md"), null);
  assert.equal(classifyProtected(".playdreams/skills/validate/SKILL.md"), null);
  assert.equal(classifyProtected("scenes/ui/hud.tscn"), null);
  assert.equal(classifyProtected("CLAUDE.md"), null);
});

test("decide: a generated skill is refused by its header, the user's own skill never", () => {
  const cwd = makeTempDir("guard-generated-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(cwd, rel)), { recursive: true });
    writeFileSync(join(cwd, rel), text);
  };
  const ours = ".agents/skills/validate/SKILL.md";
  put(ours, prependMarker("---\nname: validate\n---\nx\n", ".playdreams/skills/validate/SKILL.md"));
  put(".agents/skills/mine/SKILL.md", "---\nname: mine\n---\nx\n");
  const w = (file_path) => decide({ tool_input: { file_path } }, cwd).block;
  assert.equal(w(join(cwd, ours)), true);
  assert.equal(w("x/../_bmad/gds/a.md"), true, "a detour back into the vendored module");
  assert.equal(w(join(cwd, ".agents/skills/mine/SKILL.md")), false);
  assert.equal(w(join(cwd, "..agents", "skills", "a.md")), false);
  assert.equal(w(join("..", "other", "_bmad", "a.md")), false, "outside the project");
});
