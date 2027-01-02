// PreToolUse gate for the Unity MCP's WRITE (mutating) action tools on a reference project.
//
// The gap this closes mirrors the Godot mcp-action-gate: a mutating Unity MCP call
// (script-update-or-create, rql-mutate, csharp-exec, …) creates the very
// project state a footage-derived build owes evidence for — but it is not a Write, so
// it never passed through the reference-production gate. This routes the mutation
// through the ONE ordered stage definition (reference-stage-order.mjs): a mutation may
// not execute until the `implementation-authorized` stage is met, exactly the checkpoint
// a code/art Write owes.
//
// SCOPE, deliberately narrow:
//   - Unity server only (server key `unity`; the id form drifts between `_` and `-`).
//   - Reference projects only — an ordinary /new-game Unity project is untouched.
//   - Read-only tools pass straight through (screenshots, get-data, find, list): they
//     are the reconnaissance a builder needs and touch no project state.
//   - A tool ABSENT from the inventory is treated as MUTATING (fail-closed): a new
//     Unity MCP tool is gated until it is classified, not silently ungated.
//   - Shell-driven mutations (a builder shelling out to Unity) stay the after-the-fact
//     path — this gate does NOT try to intercept the shell.
//
// UNDECIDABLE => REFUSE, never fall open: an unreadable ledger, an unreadable inventory
// or a thrown predicate refuses the write (UNVERIFIABLE), the same posture the
// reference-production gate takes — falling open here would let a build proceed against
// unmet evidence, the whole failure this route exists to stop.
//
// Block contract (every harness PreToolUse hook): the deny JSON alone on stdout, exit 0
// — built by writeDeny (hook-io.mjs). Routed through pretool-dispatch.mjs, not wired
// directly, so it shares that dispatcher's single-process contract.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  requireStage as realRequireStage,
  stageBlockReason,
} from "../scripts/reference-stage-order.mjs";
import { loadState } from "../scripts/scope-state.mjs";
import { isReferenceProject } from "../scripts/scope-state-reference.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const INVENTORY_PATH = join(HERE, "..", "engines", "unity", "mcp-tools.json");

// The Unity MCP tool id: `mcp__unity__<tool>`. The server key is `unity`, and the id form
// drifts between `_` and `-` between hosts, so the optional group absorbs a `-mcp`/`_bridge`
// suffix on the server segment. Anchored so a non-Unity id (a Godot tool, a built-in) never matches.
const UNITY_TOOL_RE = /^mcp__unity(?:[_-][\w-]+)?__/;

export function isUnityMcpTool(name) {
  return UNITY_TOOL_RE.test(String(name ?? ""));
}

// Reads the 104-tool allowlist (pre-1.0 ids kept for older plugins, plus the post-1.0 RQL
// / csharp-exec / asset-store ids). Throws on an unreadable file —
// `decide` catches it and refuses as UNVERIFIABLE rather than guessing a classification.
export function readInventory() {
  return JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
}

// `read-only` | `mutating`, from the inventory. Looks up the full tool id AND the bare
// name (mcp-tools.json is keyed by bare name; a caller/test may key by full id) — the
// first that resolves wins. ABSENT from both => `mutating` (fail-closed): an unclassified
// tool is gated, never waved through.
export function classifyTool(name, inventory) {
  const tools = inventory?.tools ?? {};
  const bare = String(name ?? "").replace(UNITY_TOOL_RE, "");
  const cls = tools[name] ?? tools[bare];
  return cls === "read-only" ? "read-only" : "mutating";
}

const unverifiable = (msg) => ({
  block: true,
  reason:
    `UNVERIFIABLE (reference lane): a Unity MCP mutation on a reference project could not be verified — ${msg}. ` +
    "The reference lane never fails open; resolve the engine (/select-engine) or repair the evidence it names.",
});

// Pure decision for a PreToolUse payload. Every I/O seam is injectable so the test stays
// hermetic; the defaults are what the live hook uses. Returns { block, reason? }.
export function decide(payload, opts = {}) {
  const { getState = loadState, inventory = readInventory, requireStage = realRequireStage } = opts;
  try {
    if (!isUnityMcpTool(payload?.tool_name)) return { block: false }; // not this server's tool
    const s = getState();
    if (!s) return { block: false }; // no ledger => an ordinary repo, no obligations
    if (!isReferenceProject(s)) return { block: false }; // /new-game & onboarding untouched
    if (s.engine?.engine !== "unity") return { block: false }; // another engine's mutation is not ours
    if (classifyTool(payload.tool_name, inventory()) === "read-only") return { block: false };
    // A mutating tool owes the same authorization a code/art Write owes. requireStage walks
    // only intake..implementation-authorized, so no adapter/game-tree/runtime read is reached.
    const u = requireStage("implementation-authorized", { root: ".", state: s });
    if (u) return { block: true, reason: `${stageBlockReason(u)} (refusing a Unity MCP mutation)` };
    return { block: false };
  } catch (e) {
    return unverifiable(e?.message ?? String(e));
  }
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
  await logHookGateBlock("unity-mcp-action", payload?.tool_name ?? "");
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
