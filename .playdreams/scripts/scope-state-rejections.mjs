// GATE REJECTIONS, ATTEMPTS AND GATE-EVENT ATTRIBUTION (agent base/role-layer plan Task 6.2).
// A user's "no" at Gate A, B or C is a decision too: it is recorded in the ledger
// (`gateRejections.<gate>`: [{ ts, notes (verbatim), reasonCode, attempt }]) and the gate stays
// pending. Every agent event of that gate then carries:
//   - `attempt`: the rejection's own number, and recorded rejections + 1 at the approval;
//   - the attribution of the gate's deliverable as it is now (lib/persona-rev.mjs lookup): the
//     revision recorded when the work was produced, or `unknown`.
// A ledger written before this existed has no `gateRejections` key: zero rejections, attempt 1.
// Gate C (C_readiness) has no persona owner: its "no" is LEDGER-ONLY — stored and counted by
// gateAttempt like A/B, but no agent event, no feedback row, no persona attribution — and it takes
// its own small code list (GATE_C_REASON_CODES; an unknown code is stored as `other`).
//
//   node .playdreams/scripts/scope-state.mjs record-rejection --gate <g> --notes "<verbatim>" --reason <code>

import { appendFeedback } from "./lib/agent-feedback.mjs";
import { rememberGates } from "./lib/memory-past.mjs";
import { reasonRefusal } from "./lib/outcome-reason.mjs";
import { attributionFields, lookupDeliverable } from "./lib/persona-rev.mjs";
import { reasonCodes } from "./lib/roles.mjs";
import { emitGateAgent, GateError, gateAgentEvent, loadState, saveState } from "./scope-state.mjs";

export const REJECTIONS_KEY = "gateRejections";
const SCRIPT = ".playdreams/scripts/scope-state.mjs";

/** The recorded rejections of `gate` (an older ledger: []). */
export function gateRejections(s, gate) {
  const list = s?.[REJECTIONS_KEY]?.[gate];
  return Array.isArray(list) ? list : [];
}

/** The attempt number the next decision on `gate` is: recorded rejections + 1. */
export const gateAttempt = (s, gate) => gateRejections(s, gate).length + 1;

// The gate's owning persona + deliverable (gateAgentEvent's own table); null for C or unknown.
const ownerOf = (gate) => {
  const ev = gateAgentEvent(gate, "approved");
  return ev ? { agent: ev.agent, deliverable: ev.deliverable } : null;
};

export const GATE_C = "C_readiness";
/** Gate C's reason codes: what makes a technical design + stories not ready to build. */
export const GATE_C_REASON_CODES = Object.freeze([
  "missing-coverage",
  "unclear-spec",
  "infeasible",
  "over-engineered",
  "other",
]);

// Who a gate's codes belong to and the codes, or null for a gate that takes no rejection.
function rejectionCodes(gate) {
  if (gate === GATE_C) return { label: "Gate C", codes: [...GATE_C_REASON_CODES] };
  const owner = ownerOf(gate);
  return owner ? { label: owner.agent, codes: reasonCodes()[owner.agent] ?? [] } : null;
}

/** Record one rejection of a pending gate. Pure; throws GateError on a refusal. */
export function recordRejection(
  s,
  gate,
  { notes, reason } = {},
  now = () => new Date().toISOString(),
) {
  if (!s?.gates?.[gate]) throw new GateError(`Unknown gate: ${gate}`);
  const rc = rejectionCodes(gate);
  if (!rc)
    throw new GateError(`${gate} takes no rejection — record-rejection is for Gate A, B and C`);
  if (s.gates[gate].status !== "pending")
    throw new GateError(
      `${gate} is already ${s.gates[gate].status} — a rejection needs a pending gate`,
    );
  if (typeof notes !== "string" || !notes.trim())
    throw new GateError("record-rejection needs --notes (the user's objections, verbatim)");
  if (typeof reason !== "string" || !reason || reason === "true")
    throw new GateError(`record-rejection needs --reason <code> (${rc.label}'s reason codes)`);
  const { codes } = rc;
  const ts = now();
  const next = structuredClone(s);
  const all = { ...(next[REJECTIONS_KEY] ?? {}) };
  const list = gateRejections(next, gate);
  all[gate] = [
    ...list,
    { ts, notes, reasonCode: codes.includes(reason) ? reason : "other", attempt: list.length + 1 },
  ];
  next[REJECTIONS_KEY] = all;
  next.updatedAt = ts;
  return next;
}

/** The gate deliverable's attribution as event fields (`{ revSource: "unknown" }` at worst). */
export function gateAttribution(gate, opts = {}) {
  const owner = ownerOf(gate);
  if (!owner) return { revSource: "unknown" };
  return attributionFields(lookupDeliverable(owner.agent, owner.deliverable, opts));
}

/** The agent event of the latest recorded rejection of `gate` (outcome rejected), or null. */
export function rejectionEvent(s, gate, opts = {}) {
  const last = gateRejections(s, gate).at(-1);
  const ev = last
    ? gateAgentEvent(gate, "approved", {
        reason: last.reasonCode,
        attempt: last.attempt,
        fields: gateAttribution(gate, opts),
      })
    : null;
  return ev ? { ...ev, outcome: "rejected" } : null;
}

/** Best-effort emission of the rejection's agent event. Never throws. `deps` injectable. */
export async function emitRejection(s, gate, opts = {}, deps = {}) {
  try {
    const ev = rejectionEvent(s, gate, opts);
    if (!ev) return null;
    const t = deps.telemetry === undefined ? await import("./telemetry.mjs") : deps.telemetry;
    if (!t) return null;
    const { reason, ...rest } = ev;
    return t.appendEvent("agent", { ...rest, reasonCode: t.codeFor(ev.agent, reason) });
  } catch {
    return null;
  }
}

// The decision's local feedback row (lib/agent-feedback.mjs; trust decided there). Never throws.
function gateFeedback(gate, kind, { root, text, reasonCode }) {
  const owner = ownerOf(gate);
  if (!owner) return null;
  const attribution = lookupDeliverable(owner.agent, owner.deliverable, { root });
  const f = {
    role: owner.agent,
    kind,
    deliverable: owner.deliverable,
    reasonCode,
    text,
    attribution,
  };
  return appendFeedback(f, { root });
}

/**
 * stamp-gate's agent event: the approval's attempt (rejections + 1, read from the ledger BEFORE the
 * stamp) and the deliverable's attribution; plus its feedback row (approved-with-notes carries the
 * notes). A skip judges nothing and records nothing. Best-effort, never throws. `deps` injectable.
 */
export async function emitGateDecision(before, gate, variant, opts = {}, deps = {}) {
  try {
    const { root = ".", reason, notes } = opts;
    const fields = gateAttribution(gate, { root });
    const attempt = gateAttempt(before, gate);
    const ev = await emitGateAgent(gate, variant, { reason, attempt, fields }, deps);
    if (variant !== "skipped-by-user") {
      const text = variant === "approved-with-notes" ? notes : undefined;
      gateFeedback(gate, "gate-approved", { root, text, reasonCode: reason ?? "" });
    }
    return ev;
  } catch {
    return null;
  }
}

/** `record-rejection`: save the rejection, emit its event and feedback row, return the exit code. */
export async function runRecordRejection(argv, { root = ".", io = console } = {}) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
  };
  const gate = flag("gate");
  const s = loadState();
  if (!s) {
    io.error("[scope] no scope-state.json — run /new-game");
    return 2;
  }
  const rc = rejectionCodes(gate);
  const refusal =
    rc &&
    reasonRefusal({
      agent: rc.label,
      outcome: "rejected",
      reason: flag("reason"),
      codes: rc.codes,
      script: SCRIPT,
      argv,
    });
  if (refusal) {
    io.error(`[scope] ${refusal}`);
    return 1;
  }
  let next;
  try {
    next = recordRejection(s, gate, { notes: flag("notes"), reason: flag("reason") });
  } catch (e) {
    io.error(`[scope] ${e.message}`);
    return 1;
  }
  saveState(next);
  rememberGates(root, next);
  // Gate C: both are no-ops (no owner) — its rejection lives in the ledger only.
  await emitRejection(next, gate, { root });
  const last = gateRejections(next, gate).at(-1);
  gateFeedback(gate, "gate-rejected", { root, text: last.notes, reasonCode: last.reasonCode });
  const n = gateRejections(next, gate).length;
  io.log(`[scope] gate ${gate}: rejection ${n} recorded (still pending)`);
  return 0;
}
