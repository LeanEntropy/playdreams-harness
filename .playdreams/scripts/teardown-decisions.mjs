// teardown-decisions — the decisions-table half of teardown-ledger.mjs (split for the 300-line
// house limit; teardown-ledger re-exports everything here, so importers are unchanged): parse the
// findings-to-decisions table, check every row cites live ledger findings, and derive the
// cross-track work orders and the tag summary.
// The ledger tag vocabulary: reference-vocabulary.mjs PROVENANCE_TAGS plus `extracted`, with the
// lane's `unknown-unfilmed` generalised to `unknown` + a resolver (teardown-ledger.mjs header).
export const TAGS = ["observed", "extracted", "inferred", "user-specified", "unknown"];

const nonEmpty = (s) => typeof s === "string" && s.trim().length > 0;

// A decisions table is any markdown table whose header has a "Findings" column (and optionally a
// "Verdict" column). Rows cite F-ids.
export function parseDecisions(md) {
  const rows = [];
  let cols = null;
  md.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      cols = null;
      return;
    }
    const cells = line
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim());
    if (!cols) {
      const f = cells.findIndex((c) => /^findings?$/i.test(c));
      const v = cells.findIndex((c) => /^verdict$/i.test(c));
      cols = f >= 0 ? { findings: f, verdict: v } : { findings: -1 };
      return;
    }
    if (cols.findings < 0 || cells.every((c) => /^:?-+:?$/.test(c))) return;
    rows.push({
      line: i + 1,
      label: cells[0],
      verdict: cols.verdict >= 0 ? (cells[cols.verdict] ?? "").toLowerCase() : "",
      ids: cells[cols.findings]?.match(/F-[A-Za-z0-9_.-]+/g) ?? [],
    });
  });
  return rows;
}

export function validateDecisions(rows, entries) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const errors = [];
  const warnings = [];
  for (const r of rows) {
    const where = `decisions line ${r.line} (${r.label})`;
    if (r.ids.length === 0) {
      errors.push(`${where}: cites no finding — every decision names the F-ids it rests on`);
      continue;
    }
    const found = r.ids.map((x) => byId.get(x));
    r.ids.forEach((x, i) => {
      if (!found[i]) errors.push(`${where}: ${x} is not in the ledger`);
    });
    const live = found.filter(Boolean);
    const firm = live.filter(
      (e) => e.tag !== "unknown" && !(e.crossCheck === "conflict" && !nonEmpty(e.resolution)),
    );
    // "defer" is the correct answer to an unknown or an open conflict, so it is the one verdict exempt.
    if (live.length && firm.length === 0 && r.verdict !== "defer")
      errors.push(
        `${where}: rests only on unknown / open-conflict findings (give it the verdict "defer" until they resolve)`,
      );
    if (firm.length && firm.every((e) => e.tag === "inferred"))
      warnings.push(`${where}: rests only on inferred findings`);
    if (live.some((e) => ["experiment", "recent"].includes(e.volatility)))
      warnings.push(
        `${where}: cites a finding marked experiment/recent — the reference may be A/B testing it`,
      );
  }
  return { errors, warnings };
}

export function workOrders(entries) {
  const orders = {};
  const add = (k, o) => {
    orders[k] = [...(orders[k] ?? []), o];
  };
  for (const e of entries) {
    if (e.tag === "unknown" && e.resolver) add(e.resolver.kind, { id: e.id, ask: e.resolver.ask });
    else if (e.crossCheck !== "corroborated" && e.tag === "extracted")
      add("video", { id: e.id, ask: `corroborate on screen: ${e.claim}` });
    else if (e.crossCheck !== "corroborated" && e.tag === "observed")
      add("data", { id: e.id, ask: `find the shipped value behind: ${e.claim}` });
  }
  return orders;
}

export function summarize(entries) {
  const byTag = Object.fromEntries(TAGS.map((t) => [t, 0]));
  for (const e of entries) if (byTag[e.tag] !== undefined) byTag[e.tag]++;
  const corroborated = entries.filter((e) => e.crossCheck === "corroborated").length;
  const conflicts = entries.filter(
    (e) => e.crossCheck === "conflict" && !nonEmpty(e.resolution),
  ).length;
  return { byTag, corroborated, openConflicts: conflicts };
}
