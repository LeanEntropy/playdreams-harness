// PreToolUse dispatcher: ONE hook process per tool call instead of six. Routes
// the payload by tool_name through every PreToolUse core (each hook file keeps
// its tested pure `decide`; this file only sequences them):
//   Read|Edit|Bash|PowerShell|Grep -> block-secret-reads, builder-isolation
//   Read|Edit|Grep|Bash|PowerShell|WebFetch -> studio-secret-gate (the studio link token and the
//                 page-key routes)
//   Write|Edit|MultiEdit|Bash|PowerShell -> budget-guard (no agent raises a costLedger spend limit)
//   Write|Edit|Read|Grep|Bash|PowerShell|SendMessage -> release-guard (no agent writes a release
//                 approval, manifest or ledger, or types the approval phrase)
//   Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell -> self-unlock-guard (no agent raises a fix
//                 budget, skips the template scan or clears a review rejection)
//   Bash|PowerShell -> stash-scope-gate (no unscoped `git stash` on the shared
//                 tree), worktree-scope-gate (no `git worktree add` outside the
//                 project directory the session was initiated in), suite-route-gate
//                 (a raw whole-suite run goes through test-run.mjs instead),
//                 teardown-leak-gate (WARN-only: research-derived assets found at commit),
//                 worktree-remove-gate (no forced remove of a worktree nested in the main tree),
//                 design-log-commit-gate (a design-log commit keeps every committed ruling),
//                 bypass-observer (NEVER blocks: files a tool-gap insight on a harness bypass),
//                 ps-encoding-advisory (WARN-only: PowerShell writers without -Encoding utf8)
//   Write|Edit -> guard-generated, art-record-guard, contract-guard, validate-gdscript, engine-gate,
//                 ownership-guard, template-scan-gate, game-containment-gate, tree-convention-gate,
//                 reference-production-gate, materiality-gate, export-presets-lint, web-decidable-rules
//   mcp__playdreams__godot_* (+ legacy pd-godot-engineering ids) -> mcp-action-gate (the MCP write actions
//                 create the SAME .tscn/.tres/project.godot the Write path gates,
//                 so they run the same cores over a synthesized Write payload)
//   SendMessage -> ownership-grant-message (an OWNERSHIP-GRANT to a running agent)
//   Skill -> main-session-skill-gate (a mainSessionOnly skill is denied inside a subagent)
//   Task|Agent -> dispatch-tool-checks.mjs: memory-replay-gate, model-routing-gate (reviewer floor),
//                 concise-directive, feature-contract-gate (FEATURE: lines get their contract
//                 delivered at SubagentStart), domain-routing-advisory (never blocks), ownership-grant (last)
// THE BLOCK CONTRACT: a block is the PreToolUse deny JSON alone on stdout with
// exit 0 (built by hook-io's writeDeny; the reason is the same message the
// standalone hooks wrote). An allow is exit 0 with an empty stdout — or, when a core
// rewrote the input, the updatedInput JSON alone with NO permission decision
// (writeRewriteInput: rewriting must never widen the session's permissions), or a `notice`, likewise.
//
// NOT `stderr + exit 2`, which this used to do. Claude Code IGNORES stdout when a hook exits 2,
// so a dual-emit blocks while the JSON goes unread (indistinguishable from success), and runtimes
// that honour ONLY the JSON form fail OPEN on `exit 2` — every gate down at once, silently.
// JSON-deny is the portable contract: one channel, one decision, a payload a test can inspect.
//
// Protected checks and dispatcher errors deny on failure. Other crashed checks
// leave the rest running. Only the first denial may write to stdout.
//
// LAZY GROUPS (A14): only the always-on gates below are static imports. Each tool group's cores
// live in their own module, loaded by tool name before the checks run — a Read never pays for the
// Write/shell/MCP/dispatch imports. Imported as a LIBRARY (tests), every group loads up front, so
// `checksFor`/`dispatch` stay synchronous and decide exactly as before. A group needed but not
// loaded throws and the entrypoint denies the action.
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { withPart } from "../scripts/lib/blocked-part.mjs";
import { limitedDispatch } from "../scripts/lib/guard-limits.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { decide as blockSecretReads } from "./block-secret-reads.mjs";
import { decide as budgetGuard } from "./budget-guard.mjs";
import { decide as builderIsolation } from "./builder-isolation.mjs";
import {
  guardErrorReason,
  isDispatchTool,
  logHookGateBlock,
  MALFORMED,
  readStdinJson,
  stampHookLiveness,
  writeDeny,
  writeNotice,
  writeRewriteInput,
} from "./hook-io.mjs";
import { runGuard } from "./lib/clear-answer.mjs";
import { decide as releaseGuard } from "./release-guard.mjs";
import { decide as selfUnlockGuard } from "./self-unlock-guard.mjs";
import { decide as stashScopeGate } from "./stash-scope-gate.mjs";
import { decide as studioSecretGate } from "./studio-secret-gate.mjs";
import { decide as suiteRouteGate } from "./suite-route-gate.mjs";
import { decide as worktreeScopeGate } from "./worktree-scope-gate.mjs";

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell", "NotebookEdit"]);

const GROUP_MODULES = {
  write: () => import("./pretool-write-checks.mjs"),
  shell: () => import("./pretool-shell-checks.mjs"),
  mcp: () => import("./pretool-mcp-checks.mjs"),
  dispatch: () => import("./dispatch-tool-checks.mjs"),
  message: () => import("./ownership-grant-message.mjs"),
  skill: () => import("./main-session-skill-gate.mjs"),
};
const loaded = {};

/** The gate group a tool name needs beyond the always-on gates, or null for none. */
export function groupFor(toolName) {
  const n = String(toolName ?? "");
  if (WRITE_TOOLS.has(n)) return "write";
  if (SHELL_TOOLS.has(n)) return "shell";
  if (n.startsWith("mcp__")) return "mcp";
  if (isDispatchTool(n)) return "dispatch";
  if (n === "SendMessage") return "message";
  if (n === "Skill") return "skill";
  return null;
}

export async function loadGroups(names) {
  for (const n of names) if (n && !loaded[n]) loaded[n] = await GROUP_MODULES[n]();
}

function group(name) {
  if (!loaded[name]) throw new Error(`gate group "${name}" was not loaded before checksFor`);
  return loaded[name];
}

// The ordered check list for a payload. Order matches the old settings.json
// arrays: the secret gate (it self-filters by tool_name) then the write gates.
// `telemetryGate` marks cores whose block logs a hookgate event; `prefix`
// reproduces the standalone hook's message prefix.
export function checksFor(payload) {
  const checks = [
    { name: "block-secret-reads", protected: true, run: (p) => blockSecretReads(p) },
    // Self-filters to Read/Edit/Grep/Bash/PowerShell/WebFetch: no tool reads the studio link token,
    // and no shell or WebFetch call names the page-key routes. A guardrail; the page key, held only
    // by the host worker and the browser, is the boundary (header of studio-secret-gate.mjs).
    { name: "studio-secret-gate", protected: true, run: (p) => studioSecretGate(p) },
    // Self-filters to Write/Edit/MultiEdit/Bash/PowerShell: no agent raises or turns off a spend
    // limit in costLedger (lowering passes) or writes the budget request store; the human approves.
    {
      name: "budget-guard",
      protected: true,
      run: (p) => budgetGuard(p),
      telemetryGate: "budget-guard",
    },
    // Self-filters likewise (plus Read/Grep/SendMessage): a store upload runs only on an approval
    // the person typed, so no tool writes the release store or types `approve release <id>`.
    {
      name: "release-guard",
      protected: true,
      run: (p) => releaseGuard(p),
      telemetryGate: "release-guard",
    },
    // Self-filters to Write/Edit/MultiEdit/NotebookEdit/Bash/PowerShell (M5): the agent never raises
    // its own fix budget, skips the template scan, clears a review rejection or writes .env; the owner
    // does, in Studio Settings or .env (or with `!`).
    {
      name: "self-unlock-guard",
      protected: true,
      run: (p) => selfUnlockGuard(p),
      telemetryGate: "self-unlock",
    },
    // Self-filters by tool_name AND by env: inert unless PLAYDREAMS_REFERENCE_ROOTS declares a
    // protected tree. A speed bump over command spelling, never a capability boundary — see the
    // header of builder-isolation.mjs, which says so at length rather than overselling it.
    { name: "builder-isolation", run: (p) => builderIsolation(p) },
    // Self-filters to Bash/PowerShell. An UNSCOPED `git stash` on this SHARED checkout stashes
    // every other agent's uncommitted work too, and the victim gets no error — the same hazard the
    // doctrine already names for `git commit -a`/`--amend`, through a different verb. Blocks only
    // the creation of an unscoped stash; the scoped form and the whole restore side pass.
    { name: "stash-scope-gate", run: (p) => stashScopeGate(p), telemetryGate: "stash-scope" },
    // Self-filters to Bash/PowerShell. A `git worktree add` landing OUTSIDE the project directory
    // this session was initiated in creates an invisible second checkout — off the director's
    // editor, off the project's `git status`, on a different harness root, and in the temp-dir case
    // one reboot from deletion. Two destinations stay legal: inside the project, or the sanctioned
    // standalone home. Fails OPEN on anything it cannot read confidently.
    {
      name: "worktree-scope-gate",
      run: (p) => worktreeScopeGate(p),
      telemetryGate: "worktree-scope",
    },
    // Self-filters to Bash/PowerShell AND to the harness repo. A raw `npm test` is 182 s that
    // nothing counts; test-run.mjs answers the cheap question in seconds and logs the expensive
    // one. REDIRECTS rather than protects, so it fails OPEN on anything it cannot read.
    { name: "suite-route-gate", run: (p) => suiteRouteGate(p), telemetryGate: "suite-route" },
  ];
  const tool = payload?.tool_name;
  const g = groupFor(tool);
  // Write|Edit cores: pretool-write-checks.mjs. Shell cores: pretool-shell-checks.mjs.
  // Only art-record-guard reads a MultiEdit's list of edits.
  const reads = (c) => tool !== "MultiEdit" || c.name === "art-record-guard";
  if (g === "write") checks.push(...group(g).writeChecks().filter(reads));
  else if (g === "shell") checks.push(...group(g).shellChecks());
  // mcp__playdreams__godot_… (+ legacy Godot ids) -> mcp-action-gate, mcp__unity… -> unity-mcp-action-gate (pretool-mcp-checks.mjs).
  else if (g === "mcp") checks.push(...group(g).mcpChecks(tool));
  else if (g === "dispatch") checks.push(...group(g).dispatchToolChecks());
  // An OWNERSHIP-GRANT line sent to a RUNNING agent, keyed by its agent id (A12a).
  else if (g === "message")
    checks.push({ name: "ownership-grant-message", run: (p) => group(g).recordMessageGrant(p) });
  // A mainSessionOnly skill called from a subagent (the payload carries agent_id) is denied.
  else if (g === "skill")
    checks.push({ name: "main-session-skill-gate", run: (p) => group(g).decide(p) });
  return checks;
}

// Library import (tests, other modules): every group, so the synchronous API is complete.
if (!isEntrypoint(import.meta.url)) await loadGroups(Object.keys(GROUP_MODULES));

// First block wins. A protected core must answer a clear no to allow the action (lib/clear-answer.mjs).
// An ordinary core's exception still lets its siblings run.
// REWRITES COMPOSE: each core runs on the CURRENT payload, whose tool_input is the previous core's
// `updatedInput` (a core returns the whole rewritten tool_input), so a later gate judges what will
// actually run and a second rewrite builds on the first instead of being dropped. A later deny still
// wins and discards every rewrite. `checks` is injectable for tests only.
export function dispatch(payload, checks) {
  const run = () => runChecks(payload, checks ?? checksFor(payload));
  return limitedDispatch("pretool-dispatch", payload, run);
}

function runChecks(payload, checks) {
  const advisories = []; // non-blocking notes (e.g. export-presets WARN); printed on allow
  if (payload?.[MALFORMED]) {
    const message = guardErrorReason("pretool-dispatch", "malformed hook input");
    return { block: true, gate: "pretool-dispatch", message, advisories };
  }
  let current = payload;
  let rewritten = false;
  const notices = []; // shown to the user and the agent on an allow
  const replaySamples = []; // memory-replay blocks a core produced (emitted by the entrypoint on allow)
  for (const c of checks) {
    const d = runGuard(c, current);
    if (d?.block) {
      return {
        block: true,
        gate: c.name,
        telemetryGate: c.telemetryGate ?? null,
        // A core may resolve the target file itself (the MCP gate maps tool args
        // to a path); fall back to the Write-shaped tool_input.file_path.
        file: d.file ?? null,
        message: withPart(`${c.prefix ?? ""}${d.reason}`, current, c, d),
        advisories,
      };
    }
    if (d?.warn && d?.reason) advisories.push(`${c.prefix ?? ""}${d.reason}`);
    if (d?.notice) notices.push(d.notice);
    if (d?.replaySample) replaySamples.push(d.replaySample);
    if (d?.updatedInput && typeof d.updatedInput === "object") {
      current = { ...current, tool_input: d.updatedInput };
      rewritten = true;
    }
  }
  return {
    block: false,
    advisories,
    replaySamples,
    ...(notices.length ? { notices } : {}),
    ...(rewritten ? { updatedInput: current.tool_input } : {}),
  };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const payload = await readStdinJson();
    await loadGroups([groupFor(payload?.tool_name)]); // A14: only this tool's gates
    // Canary heartbeat on EVERY run, allow and block alike: the signal is "the
    // PreToolUse hook process ran at all". Best-effort, never touches stdout.
    const heartbeat = await stampHookLiveness("PreToolUse");
    // Only load settings on the crossing. It can coincide with a denial, so
    // emit the advisory on stderr independently of the stdout decision.
    if (heartbeat?.crossed) {
      try {
        const { stopRequired, stopRegistered } = await import("../scripts/lib/stop-required.mjs");
        if (stopRequired(HARNESS_ROOT)) {
          const { livenessBanner, livenessVerdict } = await import("../scripts/hook-liveness.mjs");
          const verdict = livenessVerdict(heartbeat, {
            stopRequired: true,
            stopRegistered: stopRegistered(HARNESS_ROOT),
          });
          const line = livenessBanner(verdict);
          if (line) process.stderr.write(`${line}\n`);
        }
      } catch {
        /* optional canary failures must never trigger the dispatcher's denial */
      }
    }
    const r = dispatch(payload);
    if (!r.block) {
      // Advisory warnings (never block): surface to stderr, still exit 0 so the write proceeds.
      for (const a of r.advisories ?? []) process.stderr.write(`${a}\n`);
      if (r.notices) writeNotice(r.notices.join("\n"), r.updatedInput);
      else if (r.updatedInput) writeRewriteInput(r.updatedInput);
      // One replay-ceiling sample per block a gate injected into a dispatch that runs (the measurement
      // read n=0 while the gate, not the CLI, produced every block). Best-effort, never stdout.
      if (r.replaySamples?.length) {
        try {
          const { emitReplayEvent } = await import("../scripts/memory-replay-telemetry.mjs");
          const { REPLAY_CEILING } = await import("../scripts/memory-replay.mjs");
          for (const s of r.replaySamples)
            emitReplayEvent(s.agent, s.r, { root: HARNESS_ROOT, ceiling: REPLAY_CEILING });
        } catch {}
      }
      process.exit(0);
    }
    if (r.telemetryGate) {
      const file = (r.file ?? payload?.tool_input?.file_path ?? "").replaceAll("\\", "/");
      await logHookGateBlock(r.telemetryGate, file);
    }
    writeDeny(r.message); // the deny JSON alone, exit 0, never `exit 2`: see hook-io.mjs
    process.exit(0);
  } catch {
    writeDeny(guardErrorReason("pretool-dispatch")); // a bare exit would let the tool run
    process.exit(0);
  }
}
