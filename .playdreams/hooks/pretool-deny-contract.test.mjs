// THE PreToolUse BLOCK CONTRACT, black-box. pretool-dispatch.mjs is spawned as a
// REAL child process and only its observable output is inspected — stdout,
// stderr, exit code. Nothing here imports the dispatcher's internals, because
// the contract that matters is the one the RUNTIME sees.
//
// What it pins:
//   1. A denial is the nested `hookSpecificOutput` object, ALONE on stdout, exit 0.
//   2. Stdout is UNCONTAMINATED — the whole stream is one JSON object, byte for
//      byte. One stray console.log anywhere on the hook path makes stdout
//      unparseable, the runtime discards the decision, and EVERY gate fails open
//      silently. That is the failure this file exists to catch.
//   3. An allow writes NO deny payload and exits 0 — the gate must not block
//      everything, and an advisory warning must stay off stdout.
//
// Why not `exit 2`: see writeDeny in hook-io.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { prependMarker } from "../scripts/projection-build.mjs";
import { denyPayload } from "./hook-io.mjs";

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "pretool-dispatch.mjs");

const GENERATED_SKILL = prependMarker(
  "---\nname: validate\n---\na\n",
  ".playdreams/skills/validate/SKILL.md",
);

function runDispatcher(payload, files = {}) {
  const tmp = makeTempDir("deny-contract-");
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(tmp, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    return spawnSync(process.execPath, [DISPATCHER], {
      windowsHide: true,
      cwd: tmp,
      input: JSON.stringify(payload),
      encoding: "utf8",
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Assert the FULL deny contract over a child result, and return the reason so a
// caller can additionally check the gate-specific message.
function assertDenyContract(r) {
  // Exit 0 — NOT 2. Under the exit-2 contract the runtime ignores stdout, so an
  // exit-2 here would mean the JSON below is never read (a dual-emit regression).
  assert.equal(r.status, 0, `expected exit 0 (JSON-deny contract), got ${r.status}`);

  // UNCONTAMINATED: the entire stdout stream must be exactly one serialized JSON
  // object — no banner, no log line, no trailing newline, no second object.
  const parsed = JSON.parse(r.stdout);
  assert.equal(
    r.stdout,
    JSON.stringify(parsed),
    "stdout must be exactly one JSON object with nothing around it",
  );
  assert.equal(typeof parsed, "object");
  assert.ok(parsed !== null && !Array.isArray(parsed));

  // Exact shape — no extra top-level keys, no extra inner keys.
  assert.deepEqual(Object.keys(parsed), ["hookSpecificOutput"]);
  const h = parsed.hookSpecificOutput;
  assert.deepEqual(Object.keys(h).sort(), [
    "hookEventName",
    "permissionDecision",
    "permissionDecisionReason",
  ]);
  assert.equal(h.hookEventName, "PreToolUse");
  assert.equal(h.permissionDecision, "deny");
  assert.equal(typeof h.permissionDecisionReason, "string");
  assert.ok(h.permissionDecisionReason.length > 0, "a denial must carry a reason for the model");
  return h.permissionDecisionReason;
}

// Assert an ALLOW: nothing that could be read as a denial, exit 0.
function assertAllowContract(r) {
  assert.equal(r.status, 0, `an allow must exit 0, got ${r.status}`);
  assert.equal(r.stdout, "", "an allow must write nothing to stdout");
}

// ── denials: every gate emits the identical contract ──────────────────────────

test("deny contract: block-secret-reads (Read .env)", () => {
  const reason = assertDenyContract(
    runDispatcher({ tool_name: "Read", tool_input: { file_path: ".env" } }),
  );
  assert.match(reason, /BLOCKED/);
  assert.match(reason, /secret/i);
});

test("deny contract: guard-generated (Edit a generated file)", () => {
  const reason = assertDenyContract(
    runDispatcher(
      {
        tool_name: "Edit",
        tool_input: {
          file_path: ".agents/skills/validate/SKILL.md",
          old_string: "a",
          new_string: "b",
        },
      },
      { ".agents/skills/validate/SKILL.md": GENERATED_SKILL },
    ),
  );
  assert.match(reason, /GENERATED projection/);
});

test("deny contract: validate-gdscript (Godot 3.x syntax)", () => {
  const reason = assertDenyContract(
    runDispatcher({
      tool_name: "Write",
      tool_input: { file_path: "scripts/game.gd", content: "export var speed = 5\n" },
    }),
  );
  assert.match(reason, /Godot 3\.x syntax/);
});

test("deny contract: engine-gate (technical design before the engine is resolved)", () => {
  const reason = assertDenyContract(
    runDispatcher(
      {
        tool_name: "Write",
        tool_input: { file_path: "docs/technical-design.md", content: "# TD" },
      },
      {
        ".playdreams/var/state/scope-state.json": JSON.stringify({
          engine: { engineGate: "pending" },
        }),
      },
    ),
  );
  assert.match(reason, /Engine gate not resolved/);
});

test("deny contract: ownership-guard (adopted jen writing gameplay code)", () => {
  const reason = assertDenyContract(
    runDispatcher(
      {
        tool_name: "Write",
        tool_input: { file_path: "scripts/enemy.gd", content: "extends Node2D\n" },
      },
      { ".playdreams/var/state/active-track.json": JSON.stringify({ track: "jen" }) },
    ),
  );
  // The dispatcher's per-gate prefix must survive into the reason string.
  assert.match(reason, /BLOCKED \(ownership\)/);
});

test("deny contract: template-scan-gate (first new .gd while the scan is pending)", () => {
  const reason = assertDenyContract(
    runDispatcher(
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
    ),
  );
  assert.match(reason, /Template scan not recorded/);
});

test("deny contract: game-containment-gate (a reference escaping the game dir)", () => {
  const reason = assertDenyContract(
    runDispatcher(
      {
        tool_name: "Write",
        tool_input: {
          file_path: "Game/scenes/main.tscn",
          content: '[ext_resource type="Texture2D" path="../../shared/hero.png" id="1"]',
        },
      },
      {
        ".playdreams/config.json": JSON.stringify({
          engine: "godot",
          gameDir: "Game",
          gameDirMode: "subdir",
        }),
      },
    ),
  );
  assert.match(reason, /BLOCKED \(game containment\)/);
  assert.match(reason, /SELF-CONTAINED/);
  assert.match(reason, /shared\/hero\.png/);
});

test("deny contract: mcp-action-gate (a Godot MCP write action)", () => {
  const reason = assertDenyContract(
    runDispatcher(
      {
        tool_name: "mcp__pd_godot_engineering__create_scene",
        tool_input: { project_path: ".", scene_path: "scenes/p.tscn" },
      },
      {
        ".playdreams/var/state/scope-state.json": JSON.stringify({
          engine: { engine: "godot" },
          templateScan: { status: "pending" },
        }),
      },
    ),
  );
  assert.match(reason, /Template scan not recorded/);
});

test("deny contract: unity-mcp-action-gate (a Unity MCP mutation on a reference project)", () => {
  const reason = assertDenyContract(
    runDispatcher(
      {
        tool_name: "mcp__unity__script-update-or-create",
        tool_input: { path: "Assets/Foo.cs" },
      },
      {
        ".playdreams/var/state/scope-state.json": JSON.stringify({
          mode: "reference",
          engine: { engine: "unity", engineGate: "resolved" },
        }),
      },
    ),
  );
  assert.match(reason, /reference lane/);
  assert.match(reason, /unmet stage/);
});

test("deny contract: a multi-line reason survives JSON encoding intact", () => {
  // The secret-read reason has several lines; newlines must round-trip through the payload rather
  // than splitting it into unparseable fragments.
  const r = runDispatcher({ tool_name: "Bash", tool_input: { command: "cat .env" } });
  const reason = assertDenyContract(r);
  assert.ok(reason.includes("\n"), "the multi-line reason must survive as one string");
});

// ── allows: the gate must not block everything ────────────────────────────────

test("allow contract: a benign write emits no deny payload", () => {
  const r = runDispatcher({
    tool_name: "Write",
    tool_input: { file_path: "docs/notes.md", content: "hello" },
  });
  assertAllowContract(r);
  assert.equal(r.stderr, "");
});

test("allow contract: a read-only MCP tool is never gated", () => {
  assertAllowContract(
    runDispatcher(
      {
        tool_name: "mcp__pd_godot_engineering__get_project_index",
        tool_input: { project_path: "." },
      },
      {
        ".playdreams/var/state/scope-state.json": JSON.stringify({
          engine: { engine: "godot" },
          templateScan: { status: "pending" },
        }),
      },
    ),
  );
});

test("allow contract: an ADVISORY warning goes to stderr and leaves stdout clean", () => {
  // A non-release exclude_filter warns without blocking — the write proceeds.
  // If that advisory ever leaked to stdout it would corrupt the deny channel.
  const r = runDispatcher({
    tool_name: "Edit",
    tool_input: {
      file_path: "export_presets.cfg",
      old_string: "x",
      new_string: 'exclude_filter="addons/*"\n',
    },
  });
  assertAllowContract(r);
  assert.match(r.stderr, /WARN \(export-presets\)/);
});

test("allow contract: a release preset that leaves addons out is a warning too", () => {
  const r = runDispatcher({
    tool_name: "Write",
    tool_input: {
      file_path: "export_presets.cfg",
      content:
        '[preset.0]\nname="Android"\nexport_path="game.aab"\n[preset.0.options]\nexclude_filter="addons/*"\ngradle_build/export_format=1\n',
    },
  });
  assertAllowContract(r);
  assert.match(r.stderr, /WARN \(export-presets\): .*from a RELEASE\/AAB export/);
});

test("deny contract: malformed stdin denies even when the tool is unknown", () => {
  const tmp = makeTempDir("deny-contract-");
  try {
    const r = spawnSync(process.execPath, [DISPATCHER], {
      windowsHide: true,
      cwd: tmp,
      input: "not json{{{",
      encoding: "utf8",
    });
    assert.notEqual(r.stdout, "", "expected a deny payload on stdout");
    assert.match(assertDenyContract(r), /malformed/i);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── the shared builder ────────────────────────────────────────────────────────

test("denyPayload() is the single source of the wire shape", () => {
  assert.deepEqual(denyPayload("because"), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "because",
    },
  });
  // Never emit a non-string reason: the runtime reads it as text.
  assert.equal(denyPayload(undefined).hookSpecificOutput.permissionDecisionReason, "");
  assert.equal(denyPayload(null).hookSpecificOutput.permissionDecisionReason, "");
});

test("every emitted denial is byte-identical to denyPayload(reason)", () => {
  const r = runDispatcher({ tool_name: "Read", tool_input: { file_path: ".env" } });
  const reason = JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
  assert.equal(r.stdout, JSON.stringify(denyPayload(reason)));
});
