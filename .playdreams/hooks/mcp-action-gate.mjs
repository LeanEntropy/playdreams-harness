// PreToolUse gate for the pd-godot-engineering MCP's WRITE action tools.
//
// The gap this closes: the MCP action tools create/mutate the very same artifacts
// (.tscn, .tres, project.godot) that the Write/Edit path gates — but they went
// straight through, because the PreToolUse matcher only listed the built-in tools.
// Two paths created the same file, one gated, one not. This routes the MCP call
// through the SAME pure `decide`s the Write path uses (guard-generated,
// ownership-guard, template-scan-gate) by synthesizing a Write-shaped payload for
// the file the action is about to write.
//
// FAIL-CLOSED at the boundary (unlike the guards it reuses): `project_path` is
// CALLER-SUPPLIED and may be an absolute path anywhere on disk. guard-generated
// and ownership-guard both `return {block:false}` for a path outside the repo
// ("not ours to police") — correct for a Write, WRONG here, because here the
// untrusted input is the ROOT itself: an out-of-root project_path is precisely how
// a write-action would bypass every gate. So this gate resolves project_path (and
// the final target) and REFUSES anything that does not sit under the configured
// game root (config.gameDir, via resolveGameRoot).
//
// Block contract (every harness PreToolUse hook): the deny JSON alone on stdout,
// exit 0 — NOT stderr + exit 2, which fails open on runtimes that read only the
// JSON form. Built by writeDeny (hook-io.mjs), which explains the choice.
//
// VERIFIED LIVE (G2-0 probe, 2026-07-14) — a PreToolUse hook CAN block an MCP call,
// and it runs BEFORE the tool. Probed against the real server, all four legs:
//   1. out-of-root project_path -> blocked, reason surfaced verbatim to the caller;
//   2. NO file was written by the blocked call -> the hook preempts the tool (a
//      PostToolUse-shaped block would have left the .tscn behind);
//   3. get_server_info (read-only) passed through ungated -> the gate discriminates
//      writers from readers rather than blanket-denying the server;
//   4. an in-root create_scene was ALLOWED and wrote its file -> the gate is not a
//      false-positive that would break every implementer dispatch.
// The in-server FALLBACK (a shared gateOrThrow in actions/*.ts) is therefore NOT
// needed and was not built.
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { gameDirRel, readConfig, resolveGameRoot } from "../scripts/game-dir.mjs";
import { RENAMED } from "../scripts/lib/mcp-renamed.mjs";
import { escapesDir } from "../scripts/lib/win-cmd.mjs";
import { decide as guardGenerated } from "./guard-generated.mjs";
import { decide as ownershipGuard } from "./ownership-guard.mjs";
import { decide as referenceProductionGate } from "./reference-production-gate.mjs";
import { decide as templateScanGate } from "./template-scan-gate.mjs";

// The MCP tool id is `mcp__<server>__<tool>`; the server key in .mcp.json is
// `pd-godot-engineering`. SETTLED by the G2-0 probe: the live tool id PRESERVES
// hyphens (the block came back stamped `PreToolUse:mcp__<server>__create_scene`). The
// underscore form is NOT what travels on the wire, so an underscore-only matcher would
// have matched nothing and disabled this gate silently. BOTH forms are matched here
// (and in the settings.json matcher) so tool-id form drift cannot disarm the gate —
// and so are the server's OLD names from RENAMED, while a project's .mcp.json can
// still carry one (mcp-server-gates.test.mjs pins all of it). The probe also confirmed
// args arrive under `tool_input`.
// The unified playdreams server (Phase 4a) lists this server's tools in-process as
// `mcp__playdreams__godot_<tool>`; that prefix is gated exactly like the pd- names.
export const SERVER = "pd-godot-engineering";
export const UNIFIED_PREFIX = "mcp__playdreams__godot_";
export const TOOL_PREFIXES = [
  ...[SERVER, ...Object.keys(RENAMED).filter((o) => RENAMED[o] === SERVER)]
    .flatMap((n) => [n, n.replaceAll("-", "_")])
    .map((n) => `mcp__${n}__`),
  UNIFIED_PREFIX,
];

export const PROJECT_GODOT = "project.godot";

// The 11 WRITERS among action-tools.ts's 16 tools, mapped to the arg naming their
// target file. `PROJECT_GODOT` = the tool mutates <project_path>/project.godot.
// Verified against the handlers, not the descriptions:
//   scene-actions.ts    -> join(project_path, scene_path | target_scene_path)
//   resource-actions.ts -> join(project_path, resource_path)
//   project-actions.ts  -> join(project_path, "project.godot")
export const WRITE_ACTIONS = new Map([
  ["create_scene", "scene_path"],
  ["add_node_to_scene", "scene_path"],
  ["connect_signal", "scene_path"],
  ["instance_scene", "target_scene_path"],
  ["remove_node_from_scene", "scene_path"],
  ["set_node_property", "scene_path"],
  ["create_resource", "resource_path"],
  ["set_project_setting", PROJECT_GODOT],
  ["register_autoload", PROJECT_GODOT],
  ["add_input_action", PROJECT_GODOT],
  ["set_collision_layers", PROJECT_GODOT],
]);

// The 5 READ-ONLY tools. They touch no files and must NOT be gated (a gate here
// would block the very reconnaissance — get_project_index / validate_project —
// the agent needs). Enumerated (not just "everything not a writer") so that a NEW
// tool added to action-tools.ts is classified in neither set and trips the drift
// test in mcp-action-gate.test.mjs instead of silently defaulting to ungated.
export const READ_ONLY_ACTIONS = new Set([
  "get_project_index",
  "validate_project",
  "get_dependency_graph",
  "get_signal_flow",
  "diagnose_build_error",
]);

// `mcp__playdreams__godot_create_scene` (or a legacy id) -> `create_scene`; null for any
// tool that is not on this server.
export function baseAction(toolName) {
  const n = String(toolName ?? "");
  for (const p of TOOL_PREFIXES) if (n.startsWith(p)) return n.slice(p.length);
  return null;
}

export function isGodotMcpTool(toolName) {
  return baseAction(toolName) !== null;
}

// The project-relative file a write action targets, or null when the required arg
// is missing (the handler would reject it anyway — we fail closed rather than guess).
export function targetForAction(action, args = {}) {
  const key = WRITE_ACTIONS.get(action);
  if (key === undefined) return null; // not a writer
  if (key === PROJECT_GODOT) return PROJECT_GODOT;
  const v = args?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

// True when `abs` is `root` itself or sits beneath it. Cross-drive paths on
// Windows make `relative()` return an absolute path — caught by the isAbsolute test.
function isUnder(root, abs) {
  const rel = relative(root, abs);
  return !escapesDir(rel);
}

const IDENTITY_FIELDS = [
  "agent_id",
  "agent_type",
  "session_id",
  "transcript_path",
  "agent_transcript_path",
  "scratchpad_dir",
];

function refuse(reason) {
  return { block: true, reason: `BLOCKED (mcp-action): ${reason}` };
}

// Pure decision for a PreToolUse payload. Everything I/O-shaped is injectable so
// the test stays hermetic; the defaults are what the live hook uses.
// Returns { block, reason?, file? } — `file` is the resolved repo-relative target,
// handed back so the dispatcher can log it with the telemetry event.
export function decide(payload, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const action = baseAction(payload?.tool_name);
  if (action === null) return { block: false }; // not this server's tool
  if (!WRITE_ACTIONS.has(action)) return { block: false }; // read-only (or unknown) -> untouched

  const args = payload?.tool_input ?? {};

  // 1. project_path must be present and must resolve UNDER the configured game
  //    root. This is the fail-closed boundary: the reused guards deliberately fail
  //    OPEN outside the repo, so without this check an absolute project_path
  //    pointing anywhere would sail through every one of them.
  const projectPath = args.project_path;
  if (typeof projectPath !== "string" || !projectPath.trim())
    return refuse(`${action} has no project_path — refusing an unlocatable write.`);

  const gameRoot = opts.gameRoot ? resolve(cwd, opts.gameRoot) : resolve(cwd, resolveGameRoot(cwd));
  const projectAbs = resolve(cwd, projectPath.trim());
  if (!isUnder(gameRoot, projectAbs))
    return refuse(
      [
        `project_path is outside the game root — refusing to gate-bypass.`,
        `  project_path: ${projectAbs}`,
        `  game root:    ${gameRoot}   (config.gameDir)`,
        `MCP write actions may only touch the configured game project. Pass the game root`,
        `(node .playdreams/scripts/game-dir.mjs --get) as project_path.`,
      ].join("\n"),
    );

  // 2. Map the action's args to the file it is about to write.
  const targetRel = targetForAction(action, args);
  if (!targetRel)
    return refuse(
      `${action} is missing its target path (${WRITE_ACTIONS.get(action)})` +
        ` — refusing an unlocatable write.`,
    );
  const targetAbs = resolve(projectAbs, targetRel);
  // A `../..` in scene_path/resource_path escapes projectAbs — same boundary, same refusal.
  if (!isUnder(gameRoot, targetAbs))
    return refuse(
      [
        `${action} target escapes the game root — refusing to gate-bypass.`,
        `  target:    ${targetAbs}`,
        `  game root: ${gameRoot}`,
      ].join("\n"),
    );

  // 3. Run the SAME pure gates the Write path runs, on a Write-shaped payload.
  //    Order + message prefixes mirror pretool-dispatch.mjs so a block reads
  //    identically whether the file came from Write or from the MCP.
  //    (validate-gdscript does not apply: the action tools reference a script_path
  //    but never author .gd content — that still goes through Write.)
  const file = relative(cwd, targetAbs).replaceAll("\\", "/");
  // Carry the caller's identity so a subagent's MCP write is judged as that subagent (runtime
  // agent_type) and its dispatch-scoped OWNERSHIP-GRANT can apply (agent_id + transcript/session).
  const identity = {};
  for (const k of IDENTITY_FIELDS) if (payload?.[k] !== undefined) identity[k] = payload[k];
  const synth = { ...identity, tool_name: "Write", tool_input: { file_path: file } };
  const gameDir = opts.gameDir ?? gameDirRel(readConfig(cwd));
  const checks = [
    () => guardGenerated(synth, cwd),
    () => ownershipGuard(synth, { track: opts.track, gameDir, root: opts.root }),
    () => templateScanGate(synth, opts.getState, opts.fileExists ?? relExists(cwd)),
    // A reference project's production preconditions apply to an MCP write exactly as to a Write:
    // its `decide` carries its own "BLOCKED/UNVERIFIABLE (reference lane)" prefix.
    () => referenceProductionGate(synth, opts.getState),
  ];
  const prefixes = ["", "BLOCKED (ownership): ", "", ""];
  for (let i = 0; i < checks.length; i++) {
    let d;
    try {
      d = checks[i]();
    } catch {
      continue; // per-core fail open, exactly as pretool-dispatch does
    }
    if (d?.block) return { block: true, reason: `${prefixes[i]}${d.reason}`, file };
  }
  return { block: false, file };
}

// template-scan-gate's default `fileExists` is existsSync against process.cwd();
// the target here is relative to the injected cwd, so bind it explicitly.
function relExists(cwd) {
  return (p) => existsSync(resolve(cwd, p));
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  let d;
  try {
    d = decide(payload);
  } catch {
    process.exit(0); // a crashed gate must never trap a tool call
  }
  if (!d.block) process.exit(0);
  await logHookGateBlock("mcp-action", d.file ?? "");
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
