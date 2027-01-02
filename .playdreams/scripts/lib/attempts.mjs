// ATTEMPT-LEVEL OUTCOME RECORDS (Phase 2.3). One stable attempt id — the dispatch's tool_use_id —
// joins four model-runs.jsonl rows:
//
//   phase "start"   PreToolUse(Task|Agent), main session or subagent (dispatch-tool-checks.mjs),
//                   written only after every gate let the dispatch through.
//   phase "end"     PostToolUse(Task|Agent) -> terminal completed | launched (background) |
//                   no-result; PostToolUseFailure(Task|Agent) -> cancelled (user interrupt) |
//                   timeout | error. The runtime records these, never the worker.
//   phase "stop"    SubagentStop (ownership-grant.mjs): the worker's CLAIMED state, the `status:`
//                   of its hand-back RESULT block (lib/handback-block.mjs). A claim, never a verdict.
//   phase "verdict" `run-log.mjs verdict --attempt <id> --outcome pass|fail|partial --by <who>
//                   --artifact <what was checked>`: the independent verdict. Only the main session
//                   may write one (attempt-verdict-guard.mjs denies it inside a subagent), and
//                   `--by self` is refused, so a worker's self-report never counts as verified.
//
// An attempt with a start row and no terminal row reads `missing` (the session died or the
// dispatch never reported). Pure folding below; no I/O except appendRun in the record helpers.
import { parseResultBlock, STATUSES } from "./handback-block.mjs";

export const PHASES = ["start", "end", "stop", "verdict"];
export const TERMINALS = ["completed", "launched", "no-result", "cancelled", "timeout", "error"];
export const VERDICT_BY = ["orchestrator", "review", "gate", "test", "owner"];
// Hook-written outcomes of attempt rows (agents still log pass|fail|partial by hand).
export const TERMINAL_OUTCOME = {
  completed: "unverified",
  launched: "launched",
  "no-result": "no-result",
  cancelled: "cancelled",
  timeout: "timeout",
  error: "error",
};
export const ATTEMPT_OUTCOMES = ["started", ...new Set(Object.values(TERMINAL_OUTCOME))];

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const attemptIdOk = (id) => typeof id === "string" && ID_RE.test(id);

const textOf = (r) => {
  if (r == null) return "";
  if (typeof r === "string") return r;
  const c = Array.isArray(r) ? r : r.content;
  if (Array.isArray(c)) return c.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n");
  if (typeof c === "string") return c;
  return typeof r.result === "string" ? r.result : "";
};

/** The worker's claimed state from a return text: done | partial | blocked | none. */
export function claimOf(text) {
  const s = String(parseResultBlock(String(text ?? ""))?.status ?? "").toLowerCase();
  return STATUSES.includes(s) ? s : "none";
}

const TIMEOUT_RE = /\btime[ds]?[ -]?out\b|\btimeout\b|\bdeadline exceeded\b/i;

/** The terminal state the runtime reports for a Task|Agent PostToolUse / PostToolUseFailure. */
export function terminalOf(hook) {
  if (hook?.hook_event_name === "PostToolUseFailure") {
    if (hook.is_interrupt === true) return "cancelled";
    return TIMEOUT_RE.test(String(hook.error ?? "")) ? "timeout" : "error";
  }
  const r = hook?.tool_response;
  if (r && typeof r === "object" && /async_launched|launched/.test(String(r.status ?? "")))
    return "launched";
  return textOf(r).trim() ? "completed" : "no-result";
}

/** Token/duration fields the runtime reports on a finished dispatch (absent ones omitted). */
export function usageOf(r) {
  if (!r || typeof r !== "object") return {};
  const u = r.usage ?? {};
  const out = {};
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined);
  const inTok =
    num(u.input_tokens) !== undefined
      ? num(u.input_tokens) +
        (num(u.cache_creation_input_tokens) ?? 0) +
        (num(u.cache_read_input_tokens) ?? 0)
      : undefined;
  if (inTok !== undefined) out.inputTokens = inTok;
  if (num(u.output_tokens) !== undefined) out.outputTokens = num(u.output_tokens);
  if (num(r.totalDurationMs) !== undefined) out.durationMs = num(r.totalDurationMs);
  return out;
}

/** The attempt fields for a dispatch end row (merged into log-dispatch's entry). */
export function endFields(hook) {
  const terminal = terminalOf(hook);
  return {
    phase: "end",
    attemptId: hook?.tool_use_id,
    terminal,
    outcome: TERMINAL_OUTCOME[terminal],
    ...(terminal === "completed" ? { claimed: claimOf(textOf(hook?.tool_response)) } : {}),
    ...usageOf(hook?.tool_response),
  };
}

/** The start row for a PreToolUse(Task|Agent) payload, or null without a usable id. */
export function startEntry(payload) {
  const id = payload?.tool_use_id;
  if (!attemptIdOk(id)) return null;
  const t = payload.tool_input ?? {};
  return {
    role: `dispatch:${t.subagent_type ?? "unknown"}`,
    model: t.model ?? "inherit",
    taskType: "dispatch",
    task: String(t.description ?? ""),
    outcome: "started",
    phase: "start",
    attemptId: id,
    dispatchId: id,
    ...(t.run_in_background === true ? { background: true } : {}),
  };
}

/** The SubagentStop claim row: what the worker SAYS it did, keyed to its dispatch. */
export function stopEntry({ attemptId, agentType, text, block }) {
  if (!attemptIdOk(attemptId)) return null;
  const s = String(block?.status ?? "").toLowerCase();
  return {
    role: `dispatch:${agentType || "unknown"}`,
    model: "inherit",
    taskType: "dispatch",
    outcome: "unverified",
    phase: "stop",
    attemptId,
    terminal: "completed",
    claimed: STATUSES.includes(s) ? s : claimOf(text),
  };
}

/** A verdict row, or throws with the reason (a self-verdict or an unknown verifier is refused). */
export function verdictEntry({ attemptId, outcome, by, artifact, model, notes }) {
  if (!attemptIdOk(attemptId)) throw new Error("--attempt: required, the dispatch's tool_use_id");
  if (!["pass", "fail", "partial"].includes(outcome))
    throw new Error("--outcome: one of pass, fail, partial");
  if (!VERDICT_BY.includes(by))
    throw new Error(
      `--by: one of ${VERDICT_BY.join(", ")} — a worker's own report is a claim, never a verdict`,
    );
  if (!artifact) throw new Error("--artifact: required, what the verdict checked");
  return {
    role: `verdict:${by}`,
    model: model ?? "inherit",
    taskType: "verdict",
    outcome,
    phase: "verdict",
    attemptId,
    verdictBy: by,
    artifact: String(artifact).slice(0, 300),
    ...(notes ? { notes } : {}),
  };
}

// --- folding -----------------------------------------------------------------------------------

const FAIL_TERMINALS = new Set(["cancelled", "timeout", "error"]);
const rank = (t) => (FAIL_TERMINALS.has(t) ? 4 : t === "completed" ? 3 : t === "no-result" ? 2 : 1);

/** Group attempt rows by attemptId -> [{ attemptId, role, start, terminal, claimed, verdict, status, ... }]. */
export function foldAttempts(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r?.attemptId || !PHASES.includes(r.phase)) continue;
    const a = by.get(r.attemptId) ?? {
      attemptId: r.attemptId,
      role: null,
      model: null,
      start: false,
      terminal: null,
      claimed: null,
      verdict: null,
      artifact: null,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    };
    if (r.phase !== "verdict") {
      a.role ??= r.role;
      if (r.model && r.model !== "inherit") a.model = r.model;
    }
    if (r.phase === "start") a.start = true;
    if ((r.phase === "end" || r.phase === "stop") && TERMINALS.includes(r.terminal))
      if (!a.terminal || rank(r.terminal) > rank(a.terminal)) a.terminal = r.terminal;
    if (r.claimed && r.claimed !== "none") a.claimed = r.claimed;
    else if (r.claimed && !a.claimed) a.claimed = "none";
    if (r.phase === "verdict" && VERDICT_BY.includes(r.verdictBy)) {
      a.verdict = r.outcome; // the latest independent verdict wins
      a.artifact = r.artifact ?? null;
    }
    a.inputTokens += Number(r.inputTokens) || 0;
    a.outputTokens += Number(r.outputTokens) || 0;
    a.costUsd += Number(r.estimatedCostUsd) || 0;
    by.set(r.attemptId, a);
  }
  for (const a of by.values()) a.status = statusOf(a);
  return [...by.values()];
}

function statusOf(a) {
  if (FAIL_TERMINALS.has(a.terminal)) return a.terminal;
  if (a.verdict) return `verified-${a.verdict}`;
  if (a.terminal === "completed") return "unverified";
  if (a.terminal) return a.terminal; // launched (still running) | no-result
  return "missing";
}

/** Totals: per-status counts, verified completions, cost/tokens per verified outcome. */
export function attemptSummary(attempts) {
  const byStatus = {};
  let cost = 0;
  let tokens = 0;
  for (const a of attempts) {
    byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
    cost += a.costUsd;
    tokens += a.inputTokens + a.outputTokens;
  }
  const verified = byStatus["verified-pass"] ?? 0;
  return {
    attempts: attempts.length,
    byStatus,
    verifiedCompletions: verified,
    claimedDoneUnverified: attempts.filter((a) => a.claimed === "done" && !a.verdict).length,
    costUsd: cost,
    costPerVerifiedUsd: verified ? cost / verified : null,
    tokensPerVerified: verified ? tokens / verified : null,
  };
}
