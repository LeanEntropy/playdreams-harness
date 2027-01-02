import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { HARNESS_INSIGHTS } from "../scripts/paths.mjs";
import { decide } from "./art-bypass-gate.mjs";

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "pretool-dispatch.mjs");

function withRoot(fn, files = {}) {
  const root = makeTempDir("art-bypass-");
  try {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), body);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const bash = (command, cwd) => ({
  tool_name: "Bash",
  tool_input: { command },
  cwd,
  session_id: "s",
});

test("curl to the OpenAI images API is denied, naming art-gen.mjs and the approval flow", () =>
  withRoot((root) => {
    const d = decide(bash("curl https://api.openai.com/v1/images/generations -d @x.json", root), {
      root,
    });
    assert.equal(d.block, true);
    assert.match(d.reason, /\.playdreams\/scripts\/art-gen\.mjs/);
    assert.match(d.reason, /--approval-request/);
    assert.doesNotMatch(d.reason, /jen-generate-cli/, "the deny never recommends the direct CLI");
    assert.match(d.reason, /openai/);
  }));

test("an agent's direct jen-generate-cli.mjs call is denied, pointing at art-gen.mjs", () =>
  withRoot((root) => {
    for (const [tool, cmd] of [
      ["Bash", "node .playdreams/scripts/jen-generate-cli.mjs --prompt x --out a.png"],
      ["Bash", "cd x && PD_X=1 node ../.playdreams/scripts/jen-generate-cli.mjs --prompt x"],
      ["PowerShell", "& node .\\.playdreams\\scripts\\jen-generate-cli.mjs --prompt x"],
    ]) {
      const d = decide({ ...bash(cmd, root), tool_name: tool }, { root });
      assert.equal(d.block, true, cmd);
      assert.match(d.reason, /art-gen\.mjs/);
      assert.match(d.reason, /approval/);
    }
  }));

test("the direct-CLI deny names the art-gen command with the very same flags", () =>
  withRoot((root) => {
    const flags =
      ' --character hero --batch roster.json --probe --out art/hero.png --prompt "a hero"';
    const d = decide(bash(`node .playdreams/scripts/jen-generate-cli.mjs${flags}`, root), { root });
    assert.equal(d.block, true);
    assert.ok(d.reason.includes(`node .playdreams/scripts/art-gen.mjs generate${flags}`), d.reason);
    assert.match(d.reason, /needs no open studio/);
  }));

test("an agent's art-gen command carrying --approve-usd is denied; a plain art-gen quote passes", () =>
  withRoot((root) => {
    for (const cmd of [
      "node .playdreams/scripts/art-gen.mjs generate --prompt x --approve-usd 0.2",
      "node .playdreams/scripts/art-gen.mjs generate --prompt x --approve-usd=0.2",
    ]) {
      const d = decide(bash(cmd, root), { root });
      assert.equal(d.block, true, cmd);
      assert.match(d.reason, /SELF_APPROVAL|approve its own spend/);
    }
    for (const cmd of [
      "node .playdreams/scripts/art-gen.mjs quote --model gpt-image-2.5-flare",
      "node .playdreams/scripts/art-gen.mjs generate --prompt x --approval-request apr_1",
      "node --test .playdreams/scripts/jen-generate-cli.test.mjs",
      "grep -n approve-usd .playdreams/scripts/art-gen.mjs",
    ])
      assert.equal(decide(bash(cmd, root), { root }).block, false, cmd);
  }));

test('artRegistry.bypass "warn" still downgrades the studio denials', () =>
  withRoot(
    (root) => {
      for (const cmd of [
        "node .playdreams/scripts/jen-generate-cli.mjs --prompt x",
        "node .playdreams/scripts/art-gen.mjs generate --prompt x --approve-usd 1",
      ])
        assert.equal(decide(bash(cmd, root), { root }).block, false, cmd);
    },
    { ".playdreams/config.json": JSON.stringify({ artRegistry: { bypass: "warn" } }) },
  ));

test("an inline node fetch to fal.run is denied", () =>
  withRoot((root) => {
    const d = decide(bash(`node -e "fetch('https://fal.run/fal-ai/flux')"`, root), { root });
    assert.equal(d.block, true);
  }));

test("a project script outside .playdreams that calls Gemini is denied", () =>
  withRoot(
    (root) => {
      const d = decide(bash("node tools/gen.mjs --n 2", root), { root });
      assert.equal(d.block, true);
      assert.match(d.reason, /google-gemini/);
    },
    {
      "tools/gen.mjs":
        'await fetch("https://generativelanguage.googleapis.com/v1beta/models/x:generateContent")\n',
    },
  ));

test("the studio's own CLI and ordinary commands are allowed", () =>
  withRoot((root) => {
    for (const cmd of [
      "node .playdreams/scripts/art-gen.mjs list",
      "git status",
      "grep -rn api.openai.com .playdreams",
    ])
      assert.equal(decide(bash(cmd, root), { root }).block, false, cmd);
    assert.equal(
      decide(
        { tool_name: "Write", tool_input: { file_path: "a", content: "api.openai.com" } },
        {
          root,
        },
      ).block,
      false,
    );
  }));

test('artRegistry.bypass "warn" allows the call, and the observer still files its insight', () =>
  withRoot(
    (root) => {
      const cmd = "curl https://api.openai.com/v1/images/generations";
      assert.equal(decide(bash(cmd, root), { root }).block, false);
      const r = spawnSync(process.execPath, [DISPATCHER], {
        windowsHide: true,
        cwd: root,
        input: JSON.stringify(bash(cmd, root)),
        encoding: "utf8",
        env: { ...process.env, HARNESS_PROJECT_DIR: root },
      });
      assert.equal(r.status, 0);
      assert.doesNotMatch(r.stdout, /"deny"/);
      const p = join(root, HARNESS_INSIGHTS);
      assert.ok(existsSync(p), "the bypass observer filed an insight");
      assert.match(readFileSync(p, "utf8"), /tool-gap/);
    },
    { ".playdreams/config.json": JSON.stringify({ artRegistry: { bypass: "warn" } }) },
  ));

test("without the downgrade the dispatcher denies and files no insight", () =>
  withRoot((root) => {
    const r = spawnSync(process.execPath, [DISPATCHER], {
      windowsHide: true,
      cwd: root,
      input: JSON.stringify(bash("curl https://api.openai.com/v1/images/generations", root)),
      encoding: "utf8",
      env: { ...process.env, HARNESS_PROJECT_DIR: root },
    });
    assert.equal(r.status, 0);
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, /art-bypass/);
    assert.equal(existsSync(join(root, HARNESS_INSIGHTS)), false);
  }));

test("a check that throws keeps the other check's hits", () =>
  withRoot((root) => {
    const cli = "node .playdreams/scripts/jen-generate-cli.mjs --prompt x; node tools/gen.mjs";
    const d = decide({ ...bash(cli), cwd: 5 }, { root }); // a bad cwd breaks the script scan
    assert.equal(d.block, true);
    assert.match(d.reason, /generator CLI directly/);
    assert.equal(decide({ ...bash("node tools/gen.mjs"), cwd: 5 }, { root }).block, false);
  }));

test("the `node -e` hint names the art-gen command, and the UI concept skill uses it", () =>
  withRoot((root) => {
    const cmd = `node -e "import('./.playdreams/scripts/jen-generate.mjs').then(m=>m.generate({}))"`;
    const d = decide(bash(cmd, root), { root });
    assert.equal(d.block, true);
    assert.match(d.reason, /art-gen\.mjs generate --prompt/);
    const url = new URL("../skills/ui-concept-generation/SKILL.md", import.meta.url);
    const skill = readFileSync(url, "utf8");
    assert.match(skill, /art-gen\.mjs generate --batch/);
    assert.doesNotMatch(skill, /via `node -e`/);
  }));
