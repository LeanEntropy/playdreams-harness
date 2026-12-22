// PostToolUse(Task|Agent|Skill|ArtifactComments|SubagentHandback) hook: auto-append a coverage entry to tracking/model-runs.jsonl
// for EVERY subagent dispatch. This is the enforcement net for the run-log mandate —
// no dispatch goes unrecorded even if the agent forgets its semantic entry.
// Auto entries land as role "dispatch:<subagent_type>", phase "end" of the dispatch's ATTEMPT
// (scripts/lib/attempts.mjs, Phase 2.3): the runtime's terminal state (completed | launched |
// no-result here; cancelled | timeout | error from PostToolUseFailure, same entry) and the worker's
// CLAIMED hand-back status. The outcome reads the terminal state (completed -> "unverified"), never
// pass: only an independent `run-log.mjs verdict` row verifies an attempt.
// Also PostToolUse(Skill) (plan 2026-10-23, Wave 2.2): one `tool-run` row per Skill call — the skill
// name and ok/fail from the response, never its args. Same entry, matcher extended: no new process.
// Also the dispatch's own result (agents KB, Stage 1): a dispatch's `lesson:` / `used:` / `wrong:` /
// `moved:` lines are staged silently (scripts/lib/agent-lesson-hooks.mjs); nobody is asked. A cheap
// marker check runs first; the lesson modules load only when there is something to do.
// Also the feature-contract pins (feature, revision, contract blob sha) of a block feature-contract-gate
// handed the subagent — read back from the prompt when it carries the block, else from the pins sidecar
// the PreToolUse side recorded for this tool_use_id (memory-replay-start.mjs takePins), so the row
// says which owner words the agent saw.
// Also PostToolUse(ArtifactComments) (regression-prevention Stage 3): every comment a read returns is
// archived verbatim as `feedback` in the main checkout's event store, once per comment
// (scripts/lib/feedback-archive.mjs, loaded only for that tool). Same entry: no new process.
// Also a persona dispatch's declared deliverables, recorded with the producing revision
// (scripts/lib/persona-rev.mjs), so a later gate decision is attributed to the revision that did it.
// Contract: NEVER blocks or fails the session — exit 0 always.

import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { endFields } from "../scripts/lib/attempts.mjs";
import { pinsOf } from "../scripts/lib/feature-contract-core.mjs";
import { roleRevOf } from "../scripts/lib/row-stamp.mjs";
import { estimateCost } from "../scripts/run-cost.mjs";
import { isDispatchTool, readStdinJson } from "./hook-io.mjs";

export function entryFromHookInput(hook, { recordedPins = [] } = {}) {
  if (!isDispatchTool(hook?.tool_name)) return null;
  const t = hook.tool_input ?? {};
  // Stable dispatch id from the hook payload (NOT Date.now() — unavailable here and
  // non-deterministic). Claude Code PostToolUse carries tool_use_id; session_id is the fallback.
  const dispatchId = hook.tool_use_id ?? hook.session_id ?? "dispatch-unknown";
  const carried = pinsOf(t.prompt);
  const featurePins = carried.length ? carried : recordedPins;
  const agentId = agentIdOf(hook.tool_response);
  const model = t.model ?? "inherit";
  const end = endFields(hook);
  // An unpriced model (inherit, an unknown id) is flagged, never recorded as a free $0 estimate.
  const est = end.inputTokens || end.outputTokens ? estimateCost({ model, ...end }) : null;
  const cost = !est ? {} : est.priced ? { estimatedCostUsd: est.usd } : { costUnpriced: true };
  return {
    role: `dispatch:${t.subagent_type ?? "unknown"}`,
    model,
    taskType: "dispatch",
    task: t.description ?? "",
    dispatchId,
    notes: "auto-logged by PostToolUse(Task) hook",
    ...end,
    attemptId: dispatchId,
    ...cost,
    ...(featurePins.length ? { featurePins } : {}),
    ...(agentId ? { agentId } : {}),
  };
}

// The dispatched agent's id, when the result carries one (an `agentId` field, or an
// "agentId: <id>" line in its text). Its worktree's admin name is `agent-<id>`, which is how the
// gallery labels that checkout with this row's description (art-checkout-labels.mjs).
const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const AGENT_ID_TEXT = /agentId["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{1,64})\b/;

export function agentIdOf(r) {
  if (r == null) return null;
  if (typeof r === "object" && !Array.isArray(r) && "agentId" in r)
    return typeof r.agentId === "string" && AGENT_ID.test(r.agentId) ? r.agentId : null;
  const m = AGENT_ID_TEXT.exec(typeof r === "string" ? r : JSON.stringify(r));
  return m ? m[1] : null;
}

// The cheap pre-check over the raw result: a lesson or mark word anywhere. The precise line grammar
// runs only after this hits (scripts/lib/agent-lesson-line.mjs).
const LESSON_MARKER = /\b(?:lesson|used|wrong|moved):/i;

/** Stage a dispatch's lesson lines and marks. Never throws. */
export async function captureLessons(hook) {
  try {
    // A subagent's SubagentHandback report (Claude Code >= 2.1.271): staged live, same identity as
    // its SubagentStop (scripts/lib/agent-lesson-hooks.mjs onHandback).
    if (hook?.tool_name === "SubagentHandback")
      return LESSON_MARKER.test(String(hook.tool_input?.message ?? ""))
        ? await (await import("../scripts/lib/agent-lesson-hooks.mjs")).onHandback(hook)
        : null;
    if (
      !isDispatchTool(hook?.tool_name) ||
      !LESSON_MARKER.test(JSON.stringify(hook?.tool_response ?? ""))
    )
      return null;
    return await (await import("../scripts/lib/agent-lesson-hooks.mjs")).onPostTool(hook);
  } catch {
    return null; // lesson capture never affects the dispatch log
  }
}

const SKILL_NAME = /^[A-Za-z0-9_.:-]{1,80}$/;

// A Skill call -> tool-run fields, or null. The name must look like a skill id (a prompt-shaped
// value is never recorded); the outcome reads `is_error` (or `success: false`) off the response.
// `roleRev` names the calling agent's role revision (Phase 2.1, lib/row-stamp.mjs).
export function skillRunFromHookInput(hook) {
  if (hook?.tool_name !== "Skill") return null;
  const raw = String(hook.tool_input?.skill ?? "").replace(/^\//, "");
  const name = SKILL_NAME.test(raw) ? raw : "other";
  const r = hook.tool_response;
  const failed = r?.is_error === true || r?.isError === true || r?.success === false;
  return {
    via: "skill",
    name,
    outcome: failed ? "fail" : "ok",
    session: hook.session_id ?? "",
    roleRev: roleRevOf(hook.agent_type),
  };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const hook = await readStdinJson();
    if (hook?.tool_name === "ArtifactComments")
      (await import("../scripts/lib/feedback-archive.mjs")).archiveFromPostTool(hook);
    const skill = skillRunFromHookInput(hook);
    if (skill) {
      const { appendEvent } = await import("../scripts/telemetry.mjs");
      appendEvent("tool-run", skill);
    }
    await captureLessons(hook);
    // A dispatch that failed may never have started its subagent: drop its pending SubagentStart
    // entry so no later start of the same type claims it (memory-replay-start.mjs dropPending).
    if (hook?.hook_event_name === "PostToolUseFailure" && isDispatchTool(hook?.tool_name))
      (await import("./memory-replay-start.mjs")).dropPending(hook);
    const recordedPins =
      isDispatchTool(hook?.tool_name) && String(hook.tool_input?.prompt ?? "").includes("FEATURE")
        ? (await import("./memory-replay-start.mjs")).takePins(hook.tool_use_id)
        : [];
    const e = entryFromHookInput(hook, { recordedPins });
    if (e) {
      const { appendRun } = await import("../scripts/run-log.mjs");
      appendRun(e);
      // A persona dispatch ended: record its declared deliverables with the revision that produced
      // them (agent base/role-layer plan 10.2). In process, best-effort, never throws.
      const rev = await import("../scripts/lib/persona-rev.mjs");
      rev.recordDispatchDeliverables(hook.tool_input?.subagent_type);
    }
  } catch {
    /* never block the session */
  }
  process.exit(0);
}
