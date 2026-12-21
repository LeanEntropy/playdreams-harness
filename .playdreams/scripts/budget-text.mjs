// Budget wording every surface shares (Settings, the chat card, the terminal hook, budget.mjs,
// studio_settings_get): a limit's name, a change as "Monthly budget $8.00 → $25.00", spend so far,
// who ASKED (from provenance, never from the reason text) and who FILED it.
import { modelOfKey } from "./model-budget.mjs";

const NAMES = {
  requireApprovalAboveUsd: "Ask-first threshold",
  perRunUsd: "Per-run limit",
  perDayUsd: "Daily budget",
  monthlyBudgetUsd: "Monthly budget",
};
export const money = (v) =>
  v === null || v === undefined || v === Number.POSITIVE_INFINITY
    ? "off"
    : `$${Number(v).toFixed(2)}`;

/** "Monthly budget", or "gpt-image-2.5-flare monthly budget". */
export function limitName(key) {
  const model = modelOfKey(key);
  return model ? `${model} monthly budget` : (NAMES[key] ?? key);
}

// The value before: the config's own, else the default in effect when it was asked.
function before(r, k) {
  const f = r.from?.[k];
  if (f?.present) return money(f.value);
  const eff = r.fromEffective?.[k];
  return eff === undefined ? "default" : `${money(eff)} (default)`;
}

/** "Monthly budget $8.00 → $25.00, Daily budget $25.00 (default) → $40.00". */
export const changeSummary = (r) =>
  Object.entries(r.changes ?? {})
    .map(([k, to]) => `${limitName(k)} ${before(r, k)} → ${money(to)}`)
    .join(", ");

const SURFACE = {
  "studio-chat": "studio chat",
  terminal: "terminal",
  cli: "own terminal",
  "jen-session": "Jen's studio session",
  mcp: "a tool call",
};
/** A requester actor ("agent:jen via chat by octo", "orchestrator") → "Jen", "main session". */
export function agentName(requester) {
  const who = String(requester ?? "").split(" ")[0];
  if (/^(?:agent|persona):jen$/i.test(who)) return "Jen";
  if (who === "orchestrator") return "main session";
  if (/^human:/.test(who)) return "you";
  const m = /^(?:agent|persona):(.+)$/.exec(who);
  return m ? `${m[1]} agent` : who || "an agent";
}

/**
 * "you (studio chat)" / "your terminal session" / "Jen (own initiative)". Truthful: only an artist
 * chat message is "you"; a terminal turn is the session, not proof the person asked for this raise.
 */
export function askedByText(r) {
  const a = r.askedBy;
  if (!a) return "not recorded";
  if (a.by === "human") return `you (${SURFACE[a.surface] ?? a.surface})`;
  if (a.by === "session") return "your terminal session";
  if (a.by === "unverified") return "a terminal (not verified as you)";
  return `${agentName(a.agent ?? r.requester)} (own initiative)`;
}
/** The label in front of askedByText: "Asked in" for a session, else "Asked by". */
export const askedLabel = (r) => (r.askedBy?.by === "session" ? "Asked in" : "Asked by");

/** "Jen (studio chat)" / "main session (terminal)". */
export const filedByText = (r) =>
  `${agentName(r.requester)}${r.filedVia ? ` (${SURFACE[r.filedVia] ?? r.filedVia})` : ""}`;

/** Spend so far for each changed key, where known: "spent $3.10 this month". */
export function spentText(r, { spend, modelBudgets } = {}) {
  const out = [];
  for (const k of Object.keys(r.changes ?? {})) {
    if (k === "perDayUsd" && spend) out.push(`${money(spend.dayUsd)} spent today`);
    else if (k === "monthlyBudgetUsd" && spend)
      out.push(`${money(spend.monthUsd)} spent this month`);
    else {
      const m = modelOfKey(k) && modelBudgets?.find((b) => b.key === k);
      if (m) out.push(`${money(m.spentUsd)} spent on ${m.model} this month`);
    }
  }
  return out.join(", ");
}

/**
 * A request, or any history entry, with its wording for every surface's display. An applied change
 * (one key) reads "Monthly budget $8.00 → $25.00"; a request also says who asked and who filed it.
 */
export function describe(r, ctx) {
  const by = r.actor ? { actorText: agentName(r.actor) } : {};
  if (typeof r.key === "string") {
    const was = r.fromDefault ? "default" : money(r.from);
    const asked = r.askedBy ? { askedByText: askedByText(r) } : {};
    return { ...r, summary: `${limitName(r.key)} ${was} → ${money(r.to)}`, ...asked, ...by };
  }
  return {
    ...r,
    summary: changeSummary(r),
    askedLabel: askedLabel(r),
    askedByText: askedByText(r),
    filedByText: filedByText(r),
    spentText: spentText(r, ctx),
    ...by,
  };
}
