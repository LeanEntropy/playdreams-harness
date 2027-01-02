// Write-time enum validation (plan 1.6). A telemetry row whose `outcome`/`verdict` is outside its
// vocabulary is still written — dropping it would lose the event — but the value becomes `other`
// and the raw text moves to a capped `note`, so central group-bys never sprout one-off buckets
// ("ok", "success", "done") and the original is still readable.
import { domainRouteEnums } from "./roles-derive.mjs";

const ROUTE_ROLE_ENUMS = domainRouteEnums();

export const OTHER = "other";
export const NOTE_CAP = 120;

export const COST_OUTCOMES = ["pass", "fail", "partial"];

// kind -> field -> allowed values. `other` is always allowed (an already-coerced row stays put).
export const EVENT_ENUMS = {
  agent: { outcome: ["accepted", "revised", "rejected"] },
  "art-iter": { outcome: COST_OUTCOMES },
  economy: { verdict: ["solvent", "starved", "inflationary", "grind-wall", "paywall"] },
  growth: { verdict: ["scalable", "marginal", "underwater", "unmeasured"] },
  "tool-run": {
    via: ["skill", "command", "script", "pipeline"],
    // verdict-no / tool-failed: a verdict CLI's declared outcome (lib/verdict-outcome.mjs).
    outcome: ["ok", "fail", "other", "verdict-no", "tool-failed"],
  },
  "tool-update": {
    outcome: [
      "kept",
      "pending-restart",
      "pending-verify",
      "failed",
      "rolled-back",
      "rollback-failed",
    ],
  },
  "domain-route": {
    point: ["dispatch", "write", "answer"],
    // The role fields derive from the registry (lib/roles-derive.mjs domainRouteEnums).
    ...ROUTE_ROLE_ENUMS,
  },
};

const capped = (s) => (s.length > NOTE_CAP ? `${s.slice(0, NOTE_CAP - 3)}...` : s);

/**
 * A copy of `rec` with `field` coerced to `allowed` (or `other`). Absent/empty values are left
 * absent — an unknown is not invented. The raw value lands in `note` (appended to any existing one).
 */
export function coerceEnum(rec, field, allowed) {
  const v = rec?.[field];
  if (v === undefined || v === null || v === "") return rec;
  if (allowed.includes(v) || v === OTHER) return rec;
  const raw = `${field}: ${String(v)}`;
  const note = rec.note ? `${rec.note}; ${raw}` : raw;
  return { ...rec, [field]: OTHER, note: capped(note) };
}

/** Apply the kind's enum table to an event's data. Kinds without a table pass through. */
export function normalizeEnums(kind, data) {
  const table = EVENT_ENUMS[kind];
  if (!table) return data;
  let out = data;
  for (const [field, allowed] of Object.entries(table)) out = coerceEnum(out, field, allowed);
  return out;
}
