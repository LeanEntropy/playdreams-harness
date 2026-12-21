// The ordered PreToolUse cores for a Task|Agent dispatch — pretool-dispatch.mjs routes here (split
// out for its 300-line cap). Each core keeps its tested pure `decide`; this file only sequences them.
// No core rewrites the dispatch prompt (auto mode refuses a rewritten Task/Agent input); first block wins.
import { startEntry } from "../scripts/lib/attempts.mjs";
import { appendRun } from "../scripts/run-log.mjs";
import { decide as conciseDirectiveGate } from "./concise-directive-gate.mjs";
import { decide as domainRoutingAdvisory } from "./domain-routing-advisory.mjs";
import { decide as featureContractGate } from "./feature-contract-gate.mjs";
import { decide as featureDispatchGate } from "./feature-dispatch-gate.mjs";
import { decide as implementerBrief } from "./implementer-brief.mjs";
import { decide as memoryReplayGate } from "./memory-replay-gate.mjs";
import { recordPending as memoryReplayPending } from "./memory-replay-start.mjs";
import { decide as modelDirective } from "./model-directive.mjs";
import { decide as modelRoutingGate } from "./model-routing-gate.mjs";
import { recordGrant, recordRoleBinding } from "./ownership-grant.mjs";
import { decide as studioListenerGate } from "./studio-listener-gate.mjs";

// Phase 2.3: the attempt's start row, written by the runtime once every gate let it through.
// Never blocks; a write error is swallowed (the check runner skips a throwing core anyway).
export function recordAttemptStart(payload, append = appendRun) {
  const e = startEntry(payload);
  if (e) append(e);
  return { block: false, ...(e ? { attempt: e } : {}) };
}

export function dispatchToolChecks() {
  // What feature-contract-gate hands the subagent; recorded by memory-replay-pending (one dispatch).
  const context = [];
  const pins = [];
  return [
    // FIRST: one Art Studio listener at a time — a STUDIO-LISTENER spawn is denied while a live
    // listener (or a launcher session) owns the studio chat. See studio-listener-gate.mjs.
    { name: "studio-listener-gate", run: (p) => studioListenerGate(p) },
    // A civi/jen/dani dispatch must carry its AGENT MEMORY block (no SessionStart auto-load there).
    {
      name: "memory-replay-gate",
      run: (p) => memoryReplayGate(p),
      telemetryGate: "memory-replay",
    },
    // The reviewer floor: fires ONLY on a review dispatch declaring an author tier. See its module.
    {
      name: "model-routing-gate",
      run: (p) => modelRoutingGate(p),
      telemetryGate: "model-routing",
    },
    // An opus-bound dispatch must carry the router's concise directive. See concise-directive-gate.mjs.
    { name: "concise-directive", run: (p) => conciseDirectiveGate(p) },
    // A `FEATURE: <ID>` line hands the subagent that feature's contract (owner's words verbatim) at
    // SubagentStart and registers the feature with the lifecycle. After the gates that can refuse on
    // their own, so a dispatch they deny never starts a feature.
    {
      name: "feature-contract-gate",
      run: (p) => {
        const d = featureContractGate(p);
        if (!d?.block && d?.subagentContext) context.push(d.subagentContext);
        if (!d?.block && Array.isArray(d?.pins)) pins.push(...d.pins);
        return d;
      },
      telemetryGate: "feature-contract",
    },
    // A `ROLE: impl` dispatch (or a `BRIEF: implementer|reviewer` line) gets its brief at
    // SubagentStart through the same pending entry (on by default since plan 4.6). Never blocks; a
    // reviewer never gets the implementer brief. See implementer-brief.mjs.
    {
      name: "implementer-brief",
      run: (p) => {
        const d = implementerBrief(p);
        if (d?.subagentContext) context.push(d.subagentContext);
        return d;
      },
    },
    // A sonnet/haiku/fable dispatch gets its model's prompt directive at SubagentStart, the same way
    // (Task 8). Never blocks; opus stays the concise gate's. See model-directive.mjs.
    {
      name: "model-directive",
      run: (p) => {
        const d = modelDirective(p);
        if (d?.subagentContext) context.push(d.subagentContext);
        return d;
      },
    },
    // Domain ownership (art -> Jen, design -> Civi, growth -> Dani). NEVER blocks: warns when clearly
    // domain-shaped work goes to a generic agent (intent is not decidable to a denial's confidence).
    {
      name: "domain-routing-advisory",
      run: (p) => domainRoutingAdvisory(p, { record: true }),
    },
    // Validate grants before spending an attempt. Bind roles by the same dispatch ID.
    { name: "ownership-grant", run: (p) => recordGrant(p) },
    { name: "ownership-binding", run: (p) => recordRoleBinding(p) },
    // Production FEATURE safeguards (plan 8.1): an active contracted feature must be declared, a
    // rework dispatch spends the ledger fix budget, a feature review states AUTHORED-BY + model. After
    // ownership-grant so a dispatch refused there never spends an attempt. See feature-dispatch-gate.mjs.
    {
      name: "feature-dispatch-gate",
      run: (p) => featureDispatchGate(p),
      telemetryGate: "feature-dispatch",
    },
    // After every gate that can refuse: note what this dispatch's subagent replays, so the
    // SubagentStart hook (memory-replay-start.mjs) delivers the memory and the feature contract
    // without rewriting the input.
    { name: "memory-replay-pending", run: (p) => memoryReplayPending(p, { context, pins }) },
    // LAST of all: the attempt's start row (Phase 2.3) — only a dispatch that will run gets one.
    { name: "attempt-start", run: (p) => recordAttemptStart(p) },
  ];
}
