// feature-contract-gate — PreToolUse(Task|Agent) core: a dispatch that DECLARES a feature receives the
// owner's current words verbatim, plus the reference identity and the required checks, from that
// feature's contract (docs/features/<ID>.contract.json, written only by feature-contract.mjs).
//
// TRIGGER: one or more whole lines `FEATURE: <ID>` (optionally `FEATURE: <ID> CLAUSES: B16.1,B21.1`)
// outside any code fence — the same whole-line rule as AUTHORED-BY (model-routing-gate's
// wholeLineMatches). Mid-sentence, backticked or fenced, it declares nothing. No line, no action: no
// keyword or path matching ever guesses a feature.
//
// OUTCOMES:
//   - no sentinel in the prompt        -> allow; the freshly rendered block is returned as
//     `subagentContext` and delivered at SubagentStart (memory-replay-start.mjs), never through
//     `updatedInput`: a rewritten Task/Agent input trips Claude Code's auto-mode classifier;
//   - the AUTHENTIC block is carried   -> allow unchanged (byte-equal to a fresh render);
//   - a sentinel that does not verify  -> DENY: forged, edited, or stale (an older revision);
//   - an unknown ID                    -> DENY, listing the known IDs;
//   - a feature over the budget        -> DENY with the size and the CLAUSES narrowing form. Never
//     truncated. Budget: config `featureContracts.injectBudget`, default 6000 chars per feature.
// FAIL-OPEN, STATED: an exception (unreadable contract, parse error) allows the dispatch unchanged,
// says so on stderr (the dispatcher prints `warn`) and logs a harness insight.
//
// LIFECYCLE: reviews receive the contract without starting or resuming work. For other dispatches
// in production at stage `implementation` with no active feature, the declared feature is
// started (feature-start.mjs) or, when it already has a baseline, resumed — so verify-feature-gate
// engages. Another active feature is never displaced: a note follows the block instead. The note sits
// AFTER the closing sentinel, so it is never part of what a re-dispatch must reproduce. The pins ride
// to the dispatch row through the same pending store (log-dispatch reads them by tool_use_id).
//
// Threat model: the prompt is untrusted text. It names a feature id (charset-restricted, resolved
// only to docs/features/<ID>.contract.json under the main checkout) and nothing else is read from it.
import { join } from "node:path";
import { beginFeature, resumeFeature } from "../scripts/feature-start.mjs";
import { readConfig } from "../scripts/game-dir.mjs";
import { appendInsight } from "../scripts/harness-insights.mjs";
import { dispatchClass, wholeLineMatches } from "../scripts/lib/dispatch-class.mjs";
import {
  BLOCK_CLOSE,
  BLOCK_OPEN,
  ContractError,
  expandClauses,
  pinsOf,
  renderContract,
  SCHEMA,
} from "../scripts/lib/feature-contract-core.mjs";
import {
  contractBlob,
  contractRel,
  listContractIds,
  readContract,
} from "../scripts/lib/feature-contract-store.mjs";
import { harnessRoot } from "../scripts/lib/repo-root.mjs";
import { HARNESS_ROOT, SCOPE_STATE } from "../scripts/paths.mjs";
import { loadState } from "../scripts/scope-state.mjs";
import { readUiBaseline, stampedIds } from "../scripts/ui-baseline.mjs";
import { isDispatchTool } from "./hook-io.mjs";

export { BLOCK_CLOSE, BLOCK_OPEN, pinsOf };

export const DEFAULT_INJECT_BUDGET = 6000;
const CLAUSE_LIST = "[A-Za-z0-9_.-]+(?:[ \\t]*,[ \\t]*[A-Za-z0-9_.-]+)*";
const FEATURE_LINE_RE = new RegExp(
  `^[ \\t]*FEATURE:[ \\t]*([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:[ \\t]+CLAUSES:[ \\t]*(${CLAUSE_LIST}))?[ \\t]*$`,
);
// Render refusals that are DECISIONS about the dispatch (deny), not failures of the hook.
const DECISION_CODES = new Set(["OVER_BUDGET", "NO_CLAUSE", "SUPERSEDED"]);

/** [{ id, clauses: string[] | null }] in declaration order; a repeated id merges (no CLAUSES = all). */
export function parseDeclarations(text) {
  if (typeof text !== "string" || !text.includes("FEATURE")) return [];
  const byId = new Map();
  for (const m of wholeLineMatches(text, FEATURE_LINE_RE)) {
    if (m[1] === "none") continue; // `FEATURE: none` opts out (feature-dispatch-gate.mjs)
    const ids = m[2] ? m[2].split(",").map((x) => x.trim()) : null;
    const prev = byId.get(m[1]);
    if (!prev) byId.set(m[1], { id: m[1], clauses: ids });
    else prev.clauses = prev.clauses && ids ? [...new Set([...prev.clauses, ...ids])] : null;
  }
  return [...byId.values()];
}

export function injectBudget(root) {
  const v = readConfig(root)?.featureContracts?.injectBudget;
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_INJECT_BUDGET;
}

/** { block, pins } for the declarations, or { deny } for a decision. Throws on hook failure. */
export function deriveBlock(root, decls, budget = injectBudget(root)) {
  const known = listContractIds(root);
  const unknown = decls.filter((d) => !known.includes(d.id)).map((d) => d.id);
  if (unknown.length)
    return {
      deny:
        `BLOCKED (feature-contract): no contract for ${unknown.join(", ")} (${contractRel(unknown[0])}). ` +
        `Known feature ids: ${known.join(", ") || "(none)"}. Fix the FEATURE: line, or have Civi ` +
        "create the contract (node .playdreams/scripts/feature-contract.mjs add --feature <ID> …).",
    };
  const parts = [];
  const pins = [];
  for (const d of decls) {
    const c = readContract(root, d.id); // BAD_JSON throws: a hook failure, not a decision
    if (c?.schema !== SCHEMA)
      throw new Error(`${contractRel(d.id)} has schema ${c?.schema ?? "(none)"}, not ${SCHEMA}`);
    const blob = contractBlob(root, d.id);
    const clauses = d.clauses ? expandClauses(c, d.clauses) : null;
    try {
      parts.push(renderContract(c, { budget, clauses, blob }));
    } catch (e) {
      if (!(e instanceof ContractError) || !DECISION_CODES.has(e.code)) throw e;
      return { deny: denyReason(d.id, e, budget) };
    }
    pins.push({ feature: c.feature, revision: c.revision, blob: blob.sha });
  }
  return { block: [BLOCK_OPEN, parts.join("\n\n"), BLOCK_CLOSE].join("\n"), pins };
}

function denyReason(id, e, budget) {
  if (e.code !== "OVER_BUDGET") return `BLOCKED (feature-contract): FEATURE: ${id} — ${e.message}`;
  return [
    `BLOCKED (feature-contract): the ${id} contract renders to ${e.size} chars, over the ${budget}-char injection budget. Nothing was injected or truncated.`,
    `  Narrow it: replace the line with  FEATURE: ${id} CLAUSES: B16.1,B21.1  (your clause ids; exceptions touching them are added).`,
    `  ${e.message}`,
  ].join("\n");
}

function extractBlocks(prompt) {
  const opens = prompt.split(BLOCK_OPEN).length - 1;
  const a = prompt.indexOf(BLOCK_OPEN);
  const b = prompt.indexOf(BLOCK_CLOSE, a);
  const block = a >= 0 && b >= 0 ? prompt.slice(a, b + BLOCK_CLOSE.length) : null;
  return { present: opens > 0 || prompt.includes(BLOCK_CLOSE), opens, block };
}

function forgedReason(carried, pins) {
  const old = pinsOf(carried ?? "");
  const stale = pins
    .map((p) => {
      const o = old.find((x) => x.feature === p.feature);
      return o && o.revision < p.revision
        ? `${p.feature} carries revision ${o.revision}, current is ${p.revision}`
        : null;
    })
    .filter(Boolean);
  const what = stale.length
    ? `STALE (${stale.join("; ")})`
    : "edited, forged, or for other features";
  return [
    `BLOCKED (feature-contract): this dispatch carries a feature-contract block that does not match a fresh render — ${what}.`,
    "  Remove the block entirely (the subagent gets the current one at its start) and keep only the FEATURE: line(s).",
  ].join("\n");
}

/** Register the declared feature with the lifecycle. Returns note lines (never throws). */
export function engageLifecycle(root, ids) {
  try {
    const s = loadState(join(root, SCOPE_STATE));
    if (!s || s.lane === "prototype" || s.stage !== "implementation") return [];
    const cur = s.feature ?? {};
    let owner = cur.id && cur.status !== "done" ? cur.id : null;
    const lines = [];
    if (!owner) {
      const id = ids[0];
      const r = stampedIds(readUiBaseline(root)).includes(id)
        ? resumeFeature(root, id)
        : beginFeature(root, id);
      if (r.started || r.resumed) owner = id;
      else lines.push(`Feature lifecycle: not engaged for ${id} (${r.reason}).`);
    }
    for (const id of ids)
      if (id !== owner)
        lines.push(
          `Feature lifecycle: active feature is ${owner ?? "none"}; this dispatch's verification will not count for ${id}.`,
        );
    return lines;
  } catch (e) {
    return [`Feature lifecycle: not engaged (${String(e?.message ?? e).split("\n")[0]}).`];
  }
}

function failOpen(e, root) {
  const msg = String(e?.message ?? e).split("\n")[0];
  try {
    appendInsight(
      {
        category: "assumption",
        severity: "minor",
        observation: `feature-contract-gate failed open: ${msg}`,
        suggestion:
          "Repair the contract (feature-contract-validate.mjs) — dispatches declaring it run without the owner's words.",
      },
      { root: root ?? HARNESS_ROOT },
    );
  } catch {}
  return {
    block: false,
    warn: true,
    reason: `[feature-contract-gate] FAIL-OPEN: ${msg} — the dispatch proceeds WITHOUT its feature-contract block.`,
  };
}

export function decide(payload, { root: rootOpt } = {}) {
  if (!isDispatchTool(payload?.tool_name)) return { block: false };
  const ti = payload.tool_input ?? {};
  const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
  const decls = parseDeclarations(prompt);
  if (!decls.length) return { block: false };
  let root = rootOpt;
  try {
    root ??= harnessRoot(payload.cwd ?? HARNESS_ROOT);
    const d = deriveBlock(root, decls);
    if (d.deny) return { block: true, reason: d.deny };
    const carried = extractBlocks(prompt);
    if (carried.present && (carried.opens !== 1 || carried.block !== d.block))
      return { block: true, reason: forgedReason(carried.block, d.pins) };
    const notes =
      dispatchClass(ti) === "review"
        ? []
        : engageLifecycle(
            root,
            decls.map((x) => x.id),
          );
    const advisory = notes.length ? { warn: true, reason: notes.join("\n") } : {};
    if (carried.present) return { block: false, pins: d.pins, ...advisory };
    return {
      block: false,
      pins: d.pins,
      ...advisory,
      subagentContext: [d.block, ...notes].join("\n"),
    };
  } catch (e) {
    return failOpen(e, root);
  }
}
