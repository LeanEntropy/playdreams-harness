import nodePath from "node:path";
import { HARNESS_ROOT, inHarnessRepo } from "../scripts/paths.mjs";

// Empty stdin is harmless. Mark malformed input separately so PreToolUse can
// deny an unknown action. A JSON field cannot forge the symbol.
export const MALFORMED = Symbol("malformed hook input");

export async function readStdinJson(stream = process.stdin) {
  let raw = "";
  stream.setEncoding("utf-8");
  for await (const chunk of stream) raw += chunk;
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return Object.freeze({ [MALFORMED]: true, raw });
  }
}

// Keep raw input and exception details out of the denial.
export function guardErrorReason(name, problem = "guard error") {
  return (
    `BLOCKED (${name}): ${problem} — the action is denied until the guard runs. ` +
    "The user can run the action directly with the ! prefix or in a terminal."
  );
}

// THE SUBAGENT DISPATCH TOOL. Claude Code renamed `Task` to `Agent`; a hook that compared
// tool_name to "Task" alone silently never ran on a real dispatch. Every dispatch hook asks this
// instead (guard: dispatch-tool-name.test.mjs). `Task` stays for older Claude Code versions.
// Both tools carry the same tool_input fields the hooks read: subagent_type, model, prompt,
// description (Agent adds name/isolation/run_in_background/effort, which no hook reads).
export const DISPATCH_TOOL_NAMES = Object.freeze(["Task", "Agent"]);
export function isDispatchTool(name) {
  return name === "Task" || name === "Agent";
}

// THE PreToolUse BLOCK CONTRACT. One builder so every gate denies in exactly the
// same shape — the payload the runtime parses off stdout (with exit 0) to refuse
// the tool call. See writeDeny below for why this, and not `exit 2`.
export function denyPayload(reason) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: String(reason ?? ""),
    },
  };
}

// Emit a PreToolUse denial: the JSON ALONE on stdout, then exit 0.
//
// NOT `stderr + exit 2`, and never both. Claude Code accepts either contract but
// exit 2 makes it IGNORE stdout, so a dual-emit would silently degrade to the
// exit-2 path and hide whether the JSON was ever right. Other runtimes that host
// these hooks honour only the JSON form — under those, `exit 2` fails OPEN (the
// tool call proceeds), which is the exact silent-fail-open this contract closes.
// JSON-deny is therefore the portable one: one channel, one decision, verifiable.
//
// Nothing else may write to stdout on this path — a stray log corrupts the
// payload into unparseable text, which also fails open.
export function writeDeny(reason, stream = process.stdout) {
  stream.write(JSON.stringify(denyPayload(reason)));
}

// A REWRITE of the tool input (PreToolUse `updatedInput`, e.g. the memory-replay block appended to a
// persona dispatch prompt) that makes NO permission decision. Deliberately no `permissionDecision`:
// "allow" would auto-approve the call and override the session's own permission flow (a session
// that asks before spawning an Agent must still ask). PROBED on Claude Code 2.1.309 (record in
// memory-replay-gate.test.mjs): updatedInput WITHOUT a decision is applied in default and
// acceptEdits modes, and an `ask` rule on Agent still governs. Same one-payload stdout contract as
// writeDeny.
export function rewriteInputPayload(updatedInput) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } };
}
export function writeRewriteInput(updatedInput, stream = process.stdout) {
  stream.write(JSON.stringify(rewriteInputPayload(updatedInput)));
}

// A WARNING on a call that goes ahead. Claude Code shows nobody the stderr of a hook that exits 0, so
// the note goes in the JSON: `systemMessage` to the user, `additionalContext` to the agent. No
// `permissionDecision`, for the reason above: the session's own permission flow still decides.
export function noticePayload(notice, updatedInput) {
  const hookSpecificOutput = { hookEventName: "PreToolUse", additionalContext: notice };
  if (updatedInput) hookSpecificOutput.updatedInput = updatedInput;
  return { systemMessage: notice, hookSpecificOutput };
}
export function writeNotice(notice, updatedInput, stream = process.stdout) {
  stream.write(JSON.stringify(noticePayload(notice, updatedInput)));
}

// Best-effort telemetry for any hook-gate outcome. `action` is "block" for a real denial,
// "standdown" when the loop guard suppressed a block, "not-evaluated" when an installation
// mismatch meant the gate never ran. The last two matter because stderr is NOT durable: a
// suppressed block and a disarmed gate must leave a trace a post-mortem can find. Dynamic import +
// swallow: telemetry must never affect a gate's outcome. `root` targets the analysed tree — a gate
// that resolved one from its payload passes it; the default is the HARNESS INSTALLATION root, never
// process.cwd(), which in a hook is an arbitrary subdirectory (see paths.mjs HARNESS_ROOT).
export async function logHookGateEvent(
  gate,
  action,
  { file = "", root = HARNESS_ROOT, ...extra } = {},
) {
  try {
    const { appendEvent } = await import("../scripts/telemetry.mjs");
    appendEvent("hookgate", { gate, action, file, ...extra }, { root });
  } catch {
    /* telemetry is optional */
  }
}

// The original block-only helper, unchanged for its existing callers (engine gate, template-scan
// gate, mcp-action gate, the pretool dispatcher).
export async function logHookGateBlock(gate, file = "") {
  return logHookGateEvent(gate, "block", { file });
}

// Heartbeat for the hook-liveness canary: records that THIS hook process ran, so
// a runtime that silently stops invoking PreToolUse becomes detectable instead
// of invisible (hook-liveness.mjs). Dynamic import + swallow, exactly like the
// telemetry above — the canary must never affect a gate's outcome. Never writes
// to stdout.
//
// The root is resolved HERE, at the process boundary; the canary module itself takes an
// explicit root and never reads cwd. That split was right — the DEFAULT was not. It was
// `process.cwd()`, which for a hook is the directory the triggering tool call happened to
// be in, so `writeLiveness`'s `mkdirSync(recursive)` created a fresh `.playdreams/var/state/`
// tree in whatever subdirectory that was: screenshots/, resources/weapons/, scripts/enemies/…
// Silent, self-perpetuating, and committable (the ignore rule was root-anchored). The default
// is now the harness installation root — see paths.mjs HARNESS_ROOT. A caller with a better
// answer (stop-dispatch resolves the runtime's own `cwd` off the Stop payload) still passes it.
// A hook a TEST spawned (NODE_TEST_CONTEXT inherited, or PLAYDREAMS_TEST_CHILD from spawnEnvForTests)
// never stamps the harness dev repo's own canary — the same guard telemetry.mjs keeps for its log (A20).
export async function stampHookLiveness(event, root = HARNESS_ROOT) {
  const underTest = !!(process.env.NODE_TEST_CONTEXT || process.env.PLAYDREAMS_TEST_CHILD);
  if (underTest && nodePath.resolve(root) === nodePath.resolve(HARNESS_ROOT) && inHarnessRepo(root))
    return;
  try {
    const { stampLiveness } = await import("../scripts/hook-liveness.mjs");
    return stampLiveness(event, { root });
  } catch {
    /* the canary is optional */
  }
}
