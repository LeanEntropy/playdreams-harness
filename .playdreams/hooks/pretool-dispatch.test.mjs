// @policy-exempt: end-to-end dispatcher proof, slow; the full suite runs it
// End-to-end dispatcher proof: each consolidated PreToolUse core's CANONICAL
// blocking payload is fed through pretool-dispatch.mjs as a REAL child process,
// asserting that gate still FIRES after the settings.json consolidation. This is
// the A2 regression guard: a dispatcher bug that disabled a gate would fail
// here, not in production.
//
// This file answers "does each gate still fire, with the right message". The
// WIRE SHAPE of a denial is pinned separately in pretool-deny-contract.test.mjs;
// here the reason is just read back out of the payload via denyReason(). These
// assertions used to read `exit 2` + stderr, which pinned the OLD contract —
// under it Claude Code ignores stdout, and other runtimes fail open entirely.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { CONCISE_DIRECTIVE } from "../scripts/model-router.mjs";
import { HOOK_LIVENESS } from "../scripts/paths.mjs";
import { checksFor, dispatch } from "./pretool-dispatch.mjs";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));
const DISPATCHER = join(HOOKS_DIR, "pretool-dispatch.mjs");
const REPO_ROOT = resolve(HOOKS_DIR, "..", "..");

// The denial reason, read off the JSON the dispatcher wrote to stdout. Throws a
// readable failure if the child did not deny at all — which is exactly what a
// fail-open regression looks like.
function denyReason(r) {
  assert.notEqual(r.stdout, "", `expected a deny payload on stdout; got exit ${r.status}`);
  return JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
}

function runDispatcher(payload, files = {}) {
  const tmp = makeTempDir("pretool-dispatch-");
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(tmp, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    return spawnSync(process.execPath, [DISPATCHER], {
      windowsHide: true,
      cwd: tmp,
      // Any pending-dispatch write lands in this temp project, never an inherited project dir.
      env: { ...process.env, CLAUDE_PROJECT_DIR: tmp },
      input: JSON.stringify(payload),
      encoding: "utf8",
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("the 50th call prints one Stop advisory on stderr, even on a denial", () => {
  // Keep the real dispatcher's module-relative HARNESS_ROOT inside this fixture.
  const root = makeTempDir("pretool-liveness-");
  const pd = join(root, ".playdreams");
  mkdirSync(dirname(join(root, HOOK_LIVENESS)), { recursive: true });
  for (const dir of ["hooks", "scripts"]) {
    symlinkSync(join(REPO_ROOT, ".playdreams", dir), join(pd, dir), "junction");
  }
  mkdirSync(join(root, ".claude"));
  const entry = { type: "command", command: "node .playdreams/hooks/stop-dispatch.mjs" };
  writeFileSync(
    join(root, ".claude/settings.json"),
    JSON.stringify({ hooks: { Stop: [{ hooks: [entry] }] } }),
  );
  const run = (file) => {
    const result = spawnSync(
      process.execPath,
      ["--preserve-symlinks", "--preserve-symlinks-main", join(pd, "hooks/pretool-dispatch.mjs")],
      {
        cwd: root,
        windowsHide: true,
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: file } }),
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    if (file === ".env") assert.match(denyReason(result), /secret/i);
    else assert.equal(result.stdout, "");
    return result.stderr;
  };
  for (const [engine, file] of [
    ["godot", "README.md"],
    ["godot", ".env"],
    ["web", "README.md"],
  ]) {
    writeFileSync(join(pd, "config.json"), JSON.stringify({ engine }));
    writeFileSync(join(root, HOOK_LIVENESS), '{"pretool":{"n":48},"stop":{"n":0}}');
    assert.equal(run(file), "");
    const line = run(file);
    if (engine === "godot") assert.match(line, /^\[hooks\].*Stop.*50.*\n$/);
    else assert.equal(line, "");
    assert.equal(run(file), "");
  }
});

test("block-secret-reads fires through the dispatcher (Read .env -> denied)", () => {
  const r = runDispatcher({ tool_name: "Read", tool_input: { file_path: ".env" } });
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /BLOCKED/);
  assert.match(denyReason(r), /secret/i);
});

test("guard-generated fires through the dispatcher (Edit .claude/skills -> denied)", () => {
  const r = runDispatcher({
    tool_name: "Edit",
    tool_input: { file_path: ".claude/skills/validate/SKILL.md", old_string: "a", new_string: "b" },
  });
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /GENERATED projection/);
});

test("validate-gdscript fires through the dispatcher (Godot 3.x syntax -> denied)", () => {
  const r = runDispatcher({
    tool_name: "Write",
    tool_input: { file_path: "scripts/game.gd", content: "export var speed = 5\n" },
  });
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /Godot 3\.x syntax/);
  assert.match(denyReason(r), /@export var/);
});

test("engine-gate fires through the dispatcher (unresolved gate + technical-design.md -> denied)", () => {
  const r = runDispatcher(
    {
      tool_name: "Write",
      tool_input: { file_path: "docs/technical-design.md", content: "# TD" },
    },
    {
      ".playdreams/var/state/scope-state.json": JSON.stringify({
        engine: { engineGate: "pending" },
      }),
    },
  );
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /Engine gate not resolved/);
});

test("ownership-guard fires through the dispatcher (adopted jen writing gameplay code -> denied)", () => {
  const r = runDispatcher(
    {
      tool_name: "Write",
      tool_input: { file_path: "scripts/enemy.gd", content: "extends Node2D\n" },
    },
    { ".playdreams/var/state/active-track.json": JSON.stringify({ track: "jen" }) },
  );
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /BLOCKED \(ownership\)/);
});

test("ownership-guard fires for Bash (adopted jen heredoc-writing gameplay code -> denied)", () => {
  const r = runDispatcher(
    {
      tool_name: "Bash",
      tool_input: { command: "cat > scripts/enemy.gd <<EOF\nextends Node2D\nEOF" },
    },
    { ".playdreams/var/state/active-track.json": JSON.stringify({ track: "jen" }) },
  );
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /BLOCKED \(ownership\)/);
});

test("template-scan-gate fires through the dispatcher (first new .gd while scan pending -> denied)", () => {
  const r = runDispatcher(
    {
      tool_name: "Write",
      tool_input: { file_path: "scripts/brand-new.gd", content: "extends Node\n" },
    },
    {
      ".playdreams/var/state/scope-state.json": JSON.stringify({
        engine: { engine: "godot" },
        templateScan: { status: "pending" },
      }),
    },
  );
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /Template scan not recorded/);
});

// ── MCP write actions route through mcp-action-gate ───────────────────────────
// Real child process, real cwd, real config/scope-state on disk: this is the
// proof the WHOLE path works (tool-id -> gate -> reused cores), not just the
// pure decide. It does NOT prove Claude Code delivers the payload — see the
// G2-0 probe (manual, needs a restart).

const MCP = (tool, input) => ({
  tool_name: `mcp__pd_godot_engineering__${tool}`,
  tool_input: input,
});
const GODOT_PENDING = JSON.stringify({
  engine: { engine: "godot" },
  templateScan: { status: "pending" },
});
const GODOT_SCANNED = JSON.stringify({
  engine: { engine: "godot" },
  templateScan: { status: "matched" },
});

test("mcp create_scene blocks through the dispatcher while templateScan is pending", () => {
  const r = runDispatcher(MCP("create_scene", { project_path: ".", scene_path: "scenes/p.tscn" }), {
    ".playdreams/var/state/scope-state.json": GODOT_PENDING,
  });
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /Template scan not recorded/);
});

test("mcp create_scene passes through the dispatcher once the scan is stamped", () => {
  const r = runDispatcher(MCP("create_scene", { project_path: ".", scene_path: "scenes/p.tscn" }), {
    ".playdreams/var/state/scope-state.json": GODOT_SCANNED,
  });
  assert.equal(r.status, 0);
  // An EMPTY stdout is what makes this an allow: exit 0 alone no longer proves
  // one, since a denial also exits 0 (it just carries a payload).
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

test("mcp set_project_setting routes through mcp-action-gate (ownership block for civi)", () => {
  const r = runDispatcher(
    MCP("set_project_setting", {
      project_path: ".",
      section: "application",
      key: "config/name",
      value: '"X"',
    }),
    {
      ".playdreams/var/state/scope-state.json": GODOT_SCANNED,
      ".playdreams/var/state/active-track.json": JSON.stringify({ track: "civi" }),
    },
  );
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /BLOCKED \(ownership\)/);
  assert.match(denyReason(r), /project\.godot/);
});

test("mcp read-only get_project_index is never gated (no deny payload, scan pending)", () => {
  const r = runDispatcher(MCP("get_project_index", { project_path: "." }), {
    ".playdreams/var/state/scope-state.json": GODOT_PENDING,
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

test("mcp project_path outside the game root fails CLOSED through the dispatcher", () => {
  const r = runDispatcher(
    MCP("create_scene", { project_path: tmpdir(), scene_path: "scenes/p.tscn" }),
    { ".playdreams/var/state/scope-state.json": GODOT_SCANNED },
  );
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /outside the game root/);
});

test("mcp under config.gameDir: the Game/ subdir is the root and is gated there", () => {
  const files = {
    ".playdreams/config.json": JSON.stringify({ gameDir: "Game" }),
    ".playdreams/var/state/scope-state.json": GODOT_PENDING,
  };
  // project_path = the game root -> gated (template scan pending)
  const inside = runDispatcher(
    MCP("create_scene", { project_path: "Game", scene_path: "scenes/p.tscn" }),
    files,
  );
  assert.equal(inside.status, 0);
  assert.match(denyReason(inside), /Template scan not recorded/);
  // project_path = the repo root -> outside the game root -> fail closed
  const outside = runDispatcher(
    MCP("create_scene", { project_path: ".", scene_path: "scenes/p.tscn" }),
    files,
  );
  assert.equal(outside.status, 0);
  assert.match(denyReason(outside), /outside the game root/);
});

// ── Task dispatches route through model-routing-gate (the reviewer floor) ─────
// Wiring only; the rule's own precision/fail-open matrix lives in
// model-routing-gate.test.mjs. What matters here is that a Task payload reaches
// the core at all — Task is a THIRD routing branch beside Write/Edit and MCP.

test("model-routing-gate fires through the dispatcher (sonnet reviewing opus-authored -> denied)", () => {
  const r = runDispatcher({
    tool_name: "Task",
    tool_input: {
      subagent_type: "general-purpose",
      model: "sonnet",
      description: "Code review of the deal system",
      prompt: "Review the diff\nBRIEF: reviewer\nAUTHORED-BY: opus",
    },
  });
  assert.equal(r.status, 0);
  assert.match(denyReason(r), /BLOCKED \(model-routing\)/);
  assert.match(denyReason(r), /Correct tier: opus/);
});

test("a correctly-tiered review Task passes through the dispatcher (no deny payload, silent)", () => {
  // A real Task payload carries its session_id: without one the reviewer brief cannot be queued
  // for SubagentStart, and the dispatcher rightly warns to paste it (memory-replay-start.mjs).
  const r = runDispatcher({
    session_id: "s-review-1",
    tool_use_id: "toolu_review_1",
    tool_name: "Task",
    tool_input: {
      subagent_type: "general-purpose",
      model: "opus",
      description: "Code review of the deal system",
      prompt: `Review the diff\nBRIEF: reviewer\nAUTHORED-BY: opus\n${CONCISE_DIRECTIVE}`,
    },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

// Wiring only; the rule's matrix lives in concise-directive-gate.test.mjs.
test("concise-directive-gate fires through the dispatcher (opus Task, no directive -> advisory, allowed)", () => {
  const r = runDispatcher({
    tool_name: "Task",
    tool_input: { subagent_type: "general-purpose", model: "opus", prompt: "Implement X." },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "warn-only: no deny payload");
  assert.match(r.stderr, /ADVISORY \(concise-directive\)/);
  assert.match(r.stderr, /model-router\.mjs concise opus-5\.5/);
});

test("an ordinary Task dispatch is never gated (no authoredBy declaration)", () => {
  const r = runDispatcher({
    tool_name: "Task",
    tool_input: {
      subagent_type: "general-purpose",
      model: "sonnet",
      description: "Research the Godot 4.7 export presets",
      prompt: "Find out how export presets changed in 4.7 and report.",
    },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

test("benign write passes through the dispatcher (no deny payload, silent)", () => {
  const r = runDispatcher({
    tool_name: "Write",
    tool_input: { file_path: "docs/notes.md", content: "hello" },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

test("malformed stdin denies the action (JSON on stdout, exit 0)", () => {
  const tmp = makeTempDir("pretool-dispatch-");
  try {
    const r = spawnSync(process.execPath, [DISPATCHER], {
      windowsHide: true,
      cwd: tmp,
      input: "not json{{{",
      encoding: "utf8",
    });
    assert.equal(r.status, 0);
    assert.match(denyReason(r), /malformed/i);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// THE MATCHER GAP. hook-wiring.test.mjs proves every core is REACHABLE by tracing
// imports — it says nothing about whether the runtime ever invokes the dispatcher
// for the tool that core gates. A core wired here but absent from the settings.json
// PreToolUse matcher is dead code that every other test reports as healthy: exactly
// how model-routing-gate shipped inert (matcher had no `Task`). So: for every
// tool_name the dispatcher routes a gate for, the matcher must match it.
test("settings.json's PreToolUse matcher covers every tool the dispatcher gates", () => {
  const settings = JSON.parse(readFileSync(join(REPO_ROOT, ".claude", "settings.json"), "utf8"));
  const entry = (settings.hooks?.PreToolUse ?? []).find((h) =>
    JSON.stringify(h).includes("pretool-dispatch.mjs"),
  );
  assert.ok(entry, "pretool-dispatch.mjs must be wired into PreToolUse");
  // Claude Code anchors a hook matcher against the whole tool name.
  const matcher = new RegExp(`^(?:${entry.matcher})$`);
  // One representative tool_name per routing branch in checksFor().
  const gated = [
    "Write",
    "Edit",
    "Read",
    "Bash",
    "Task",
    "Skill",
    // The unified server's spelling: the legacy pd-* ids left the matcher in M3.2.
    "mcp__playdreams__godot_create_scene",
  ];
  for (const tool of gated) {
    // Only assert coverage for a tool the dispatcher actually routes a core for.
    const routed = checksFor({ tool_name: tool, tool_input: {} }).length > 0;
    assert.ok(routed, `checksFor() should route at least one core for ${tool}`);
    assert.ok(
      matcher.test(tool),
      `${tool} is gated by the dispatcher but NOT matched by settings.json — the gate is inert. Matcher: ${entry.matcher}`,
    );
  }
});

// In-process: a core that throws is skipped without silencing its siblings.
test("dispatch(): a crashed check does not skip the rest (per-core fail open)", () => {
  const payload = { tool_name: "Read", tool_input: { file_path: ".env" } };
  // block-secret-reads still blocks even though the payload routes through it first.
  assert.equal(dispatch(payload).block, true);
  // A payload no core blocks on returns allow even with state-reading cores unable to find files.
  assert.equal(
    dispatch({ tool_name: "Grep", tool_input: { pattern: "x", path: "docs" } }).block,
    false,
  );
});

// The domain-routing advisory reaches the user WITHOUT touching the deny channel: warnings go to
// stderr and the dispatch proceeds. If it ever leaked to stdout it would corrupt a denial payload.
test("domain-routing advisory: warns on stderr, allows, and writes nothing to stdout", () => {
  const r = runDispatcher({
    tool_name: "Task",
    tool_input: {
      subagent_type: "general-purpose",
      description: "Pick the colours",
      prompt: "Decide the art direction for the main menu and pick a palette.",
    },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "an advisory must never contaminate the deny channel");
  assert.match(r.stderr, /ADVISORY \(domain-routing\)/);
  assert.match(r.stderr, /Jen/);
});

test("a block-less persona dispatch exits 0 with an empty stdout: the input is never rewritten", () => {
  // Memory arrives at SubagentStart (memory-replay-start.mjs); an `updatedInput` on a Task/Agent
  // dispatch made Claude Code's auto-mode classifier refuse it.
  const r = runDispatcher({
    tool_name: "Agent",
    tool_input: { subagent_type: "civi", prompt: "build X" },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "no updatedInput, no decision: an allow");
});

test("art-actor: the injected command reaches later cores and the dispatcher's output", () => {
  // The sanctioned generator path (art-bypass-gate blocks a direct jen-generate-cli run).
  const GEN = "node .playdreams/scripts/art-gen.mjs generate --prompt x --out a.png";
  const payload = { tool_name: "Bash", tool_input: { command: GEN }, agent_type: "jen" };
  let seen = null;
  const spy = {
    name: "spy",
    run: (p) => {
      seen = p.tool_input.command;
      return { block: false };
    },
  };
  const r = dispatch(payload, [...checksFor(payload), spy]);
  assert.equal(r.block, false);
  assert.equal(seen, `export PD_ART_ACTOR='agent:jen'; ${GEN}`);
  assert.equal(r.updatedInput.command, seen);

  const child = runDispatcher(payload);
  assert.equal(child.status, 0);
  const out = JSON.parse(child.stdout).hookSpecificOutput;
  assert.equal("permissionDecision" in out, false);
  assert.equal(out.updatedInput.command, seen);
});
