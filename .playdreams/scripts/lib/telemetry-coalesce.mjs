// Fold identical telemetry events inside one upload chunk into one row (lib/telemetry-chunks.mjs).
// The collector stores the fold count in `events.n` and its reports sum it, so every count stays
// exact while a burst of repeats (a hook gate blocking the same thing 40 times, a script run on every
// prompt) costs one stored row instead of forty.
//
// Two events fold when everything but their volatile fields matches, on the same UTC day (so the
// per-day slices stay exact). Volatile: ts (the row keeps the LATEST, so "last seen" stays right),
// eventId (the row keeps the FIRST, deterministic, so a re-sent chunk is still deduplicated),
// durationMs (the row keeps the mean; the collector weighs it by the count) and session (a per-session
// id no report reads; dropped from every row, folded or not). Only the `telemetry` stream folds;
// costs, runs, insights and knowledge rows are each their own record.
//
// Cursor safety: a folded row keeps the line of its FIRST event, and rows stay in first-seen order,
// so "advance past the last row of the first half" (splitChunk) never skips an unsent event.

const VOLATILE = new Set(["ts", "eventId", "durationMs", "session", "coalesced"]);

// Stable JSON: object keys sorted at every level, so key order never splits a group.
const canon = (v) =>
  Array.isArray(v)
    ? `[${v.map(canon).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
          .join(",")}}`
      : JSON.stringify(v ?? null);

const keyOf = (rec) => {
  const rest = {};
  for (const [k, v] of Object.entries(rec)) if (!VOLATILE.has(k)) rest[k] = v;
  // A timed and an untimed event never fold, so a folded row's mean covers all its events.
  return `${String(rec.ts ?? "").slice(0, 10)}|${typeof rec.durationMs === "number"}|${canon(rest)}`;
};

const withoutSession = (rec) => {
  if (!("session" in rec)) return rec;
  const { session: _s, ...rest } = rec;
  return rest;
};

/** `entries` ({stream, lineNo, rec}) with identical telemetry events folded; order and other streams kept. */
export function coalesceEntries(entries) {
  const out = [];
  const groups = new Map();
  for (const e of entries) {
    if (e.stream !== "telemetry" || !e.rec || typeof e.rec !== "object") {
      out.push(e);
      continue;
    }
    const rec = withoutSession(e.rec);
    const key = keyOf(rec);
    const g = groups.get(key);
    if (!g) {
      const entry = { ...e, rec };
      groups.set(key, { entry, n: 1, durSum: 0, durN: 0, ts: rec.ts });
      out.push(entry);
      addDuration(groups.get(key), rec);
      continue;
    }
    g.n++;
    addDuration(g, rec);
    if (typeof rec.ts === "string" && !(String(g.ts ?? "") > rec.ts)) g.ts = rec.ts;
  }
  for (const g of groups.values()) {
    if (g.n === 1) continue;
    const rec = { ...g.entry.rec, ts: g.ts, coalesced: g.n };
    if (g.durN) rec.durationMs = Math.round(g.durSum / g.durN);
    g.entry.rec = rec;
  }
  return out;
}

function addDuration(g, rec) {
  if (typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs)) {
    g.durSum += rec.durationMs;
    g.durN++;
  }
}
