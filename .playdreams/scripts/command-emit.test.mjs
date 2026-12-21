// @policy-test
// Wave 2.3 (plan 2026-10-23): one `tool-run` (via:command) row per harness command invocation.
//
// PROBE RESULT (2026-10-23, Claude Code 2.1.309, Windows / Git Bash, `claude -p "/<cmd>"`):
// - A command file's inline !`node …` line runs DETERMINISTICALLY on invocation, before the model
//   sees the prompt, exactly once per invocation (two runs -> two lines). Its stdout replaces the
//   line in the prompt, so the emit verb prints nothing.
// - It needs `allowed-tools` frontmatter pre-approving the exact command prefix. Without it the
//   whole command ABORTS (no output) in default, plan and acceptEdits modes; only bypassPermissions
//   ran it. A wildcard pattern (`Bash(node *emit.mjs x*)`) did NOT match and also aborted. The shape
//   that works: `allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)`.
// - Docs (code.claude.com/docs/en/skills, "Inject dynamic context"): a non-zero exit aborts the
//   command, so `telemetry.mjs tool-run` always exits 0; a deny rule overrides allowed-tools; in auto
//   mode an unapproved line becomes an instruction for Claude to run; `disableSkillShellExecution`
//   replaces the line with a placeholder instead of running it.
// Prompts are never read: the command name is the file's own name, written into the file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const DIRS = [".claude/commands", ".playdreams/engines/web/commands"];
// biome-ignore lint/suspicious/noTemplateCurlyInString: the literal Claude Code substitution token
const CLI = '"${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs"';
const ALLOW = `allowed-tools: Bash(node ${CLI} tool-run *)`;

const commandFiles = () =>
  DIRS.flatMap((d) =>
    readdirSync(join(ROOT, d))
      .filter((n) => n.endsWith(".md"))
      .map((n) => join(ROOT, d, n)),
  );

test("every harness command carries exactly one emit line naming itself, pre-approved", () => {
  const files = commandFiles();
  assert.ok(files.length >= 20, "the stock commands plus the web track's");
  const bad = [];
  for (const p of files) {
    const name = basename(p, ".md");
    const t = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    const emits = t.match(/^!`node [^`]*telemetry\.mjs" tool-run [^`]*`$/gm) ?? [];
    const want = `!\`node ${CLI} tool-run --via command --name ${name}\``;
    if (emits.length !== 1 || emits[0] !== want) bad.push(`${p}: emit line`);
    const fm = t.slice(0, t.indexOf("\n---\n", 4));
    const allow = fm.split("\n").filter((l) => l.startsWith("allowed-tools: "));
    const items = allow.length === 1 ? allow[0].slice(15).split(", ") : [];
    if (!items.includes(ALLOW.slice(15))) bad.push(`${p}: allowed-tools`);
  }
  assert.deepEqual(bad, []);
});

test("telemetry.mjs tool-run is silent and exits 0, even on a bad or missing name", () => {
  const cli = join(ROOT, ".playdreams/scripts/telemetry.mjs");
  for (const args of [
    ["tool-run", "--via", "command", "--name", "game-status"],
    ["tool-run", "--via", "command", "--name", "rm -rf / && echo"],
    ["tool-run"],
  ]) {
    const r = spawnSync(process.execPath, [cli, ...args], { windowsHide: true, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "stdout is injected into the command prompt");
    assert.equal(r.stderr, "");
  }
});
