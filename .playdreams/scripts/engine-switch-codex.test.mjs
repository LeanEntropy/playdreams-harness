// END TO END, like engine-switch.test.mjs: a Codex web project becomes a Godot project by one command
// and goes back, and at no point is there a file only Codex reads. No Codex, no engine, no net.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { installFresh } from "./engine-track-fixture.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { signedTestSource } from "./lib/update-release-testkit.mjs";

const SOURCE = smallSource(
  ".playdreams/scripts/engine-switch.mjs",
  ".playdreams/engines/web/agent-extensions/_web-prototype-flow.md",
  ".playdreams/engines/godot/skills/boot-smoke/SKILL.md",
);
const OWN = "\n# My rule: no blood\n";
let target;
const P = (rel) => path.join(target, rel);
const read = (rel) => fs.readFileSync(P(rel), "utf8");
const has = (rel) => fs.existsSync(P(rel));
const runSwitch = (engine) =>
  execFileSync(
    process.execPath,
    [
      P(".playdreams/scripts/engine-switch.mjs"),
      engine,
      "--source",
      signedTestSource(SOURCE, target),
    ],
    {
      windowsHide: true,
      cwd: target,
      encoding: "utf8",
      env: {
        ...spawnEnvForTests(),
        FIGMA_PAT: "",
        GODOT_BIN: P("no-godot.exe"),
        GODOT_EDITOR_PATH: "",
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
const noClaudeFile = () => {
  for (const rel of ["CLAUDE.md", ".claude", ".mcp.json"]) assert.equal(has(rel), false, rel);
  const cfg = JSON.parse(read(".playdreams/config.json"));
  assert.ok(read("AGENTS.md").endsWith(OWN), "the user's own rules stay");
  return cfg.engine;
};

before(() => {
  target = installFresh("web", SOURCE);
  fs.appendFileSync(P("AGENTS.md"), OWN);
});
after(() => fs.rmSync(target, { recursive: true, force: true }));

test("web -> godot -> web in a Codex project leaves no Claude file", () => {
  const out = runSwitch("godot");
  assert.equal(noClaudeFile(), "godot");
  assert.ok(has(".agents/skills/boot-smoke/SKILL.md"), out);
  assert.ok(has(".agents/skills/select-engine/SKILL.md"));
  assert.match(read("AGENTS.md"), /engines\/godot\/doctrine\.md/);
  assert.doesNotMatch(read(".agents/skills/new-game/SKILL.md"), /web track|Phaser prototype/i);
  assert.match(read(".codex/config.toml"), /playdreams/);
  assert.doesNotMatch(out, /Claude|\.mcp\.json|tool-currency/);

  const back = runSwitch("web");
  assert.equal(noClaudeFile(), "web");
  assert.ok(!has(".agents/skills/boot-smoke/SKILL.md"), back);
  assert.ok(!has(".agents/skills/select-engine/SKILL.md"));
  assert.match(read("AGENTS.md"), /engines\/web\/manual\.md/);
  assert.doesNotMatch(back, /Claude|\.mcp\.json/);
});
