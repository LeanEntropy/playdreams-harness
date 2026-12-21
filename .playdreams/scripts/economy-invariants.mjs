// economy-invariants — field-path resolution + static invariant checking for the economy model
// (schema v2, learning 5). Split out of economy-validate so the validator stays under the file cap;
// economy-compose (W2-3) also reads checkInvariants to echo held/drifted ratios in its report.
// Pure, deps-free: all functions take a parsed model and return plain data.

// Coerce a benchmark-class value to a scalar: a bare number, a { value } object, or a tier schedule
// (its tier-0 entry — the EV-collapse convention). Anything non-numeric -> undefined.
export function benchValue(v) {
  if (typeof v === "number") return v;
  if (v && typeof v === "object") {
    if (typeof v.value === "number") return v.value;
    if (Array.isArray(v.byTier) && v.byTier.length) return benchValue(v.byTier[0]);
  }
  return undefined;
}

// Resolve a benchmarkEntries-style field path against a model. Understands the addressing scheme
// benchmarkEntries emits: array collections (currencies/faucets/drains/segments/gacha/...) are keyed
// by their `id`; a `name[i]` token indexes an array positionally (progression.tiers[0]); every other
// token is a plain object key. Returns the node at the path, or undefined when any hop is missing.
export function getByPath(root, path) {
  let node = root;
  for (const tok of String(path).split(".")) {
    if (node == null) return undefined;
    const m = tok.match(/^(.+)\[(\d+)\]$/);
    if (m) {
      const arr = node[m[1]];
      node = Array.isArray(arr) ? arr[Number(m[2])] : undefined;
    } else if (Array.isArray(node)) {
      node = node.find((el) => el && el.id === tok);
    } else if (typeof node === "object") {
      node = node[tok];
    } else return undefined;
  }
  return node;
}

// Static invariant check: for each { id, a, b, ratio, tolerancePct } resolve both paths to scalars,
// compare actual = a/b against the target ratio within tolerancePct (default 10). Returns one record
// per invariant: { id, a, b, resolved, held, actual?, target?, tolerancePct?, missing? }. Unresolved
// paths (or a zero denominator) set resolved:false + `missing`; drift sets held:false. Advisory —
// the caller decides that unresolved is fatal while drift is a warning.
export function checkInvariants(model) {
  return (model?.invariants ?? []).map((inv) => {
    const va = benchValue(getByPath(model, inv.a));
    const vb = benchValue(getByPath(model, inv.b));
    const tolerancePct = inv.tolerancePct ?? 10;
    if (va === undefined || vb === undefined || vb === 0) {
      const missing =
        va === undefined ? inv.a : vb === undefined ? inv.b : `${inv.b} (resolves to 0)`;
      return { id: inv.id, a: inv.a, b: inv.b, resolved: false, held: false, missing };
    }
    const actual = va / vb;
    const held = Math.abs(actual / inv.ratio - 1) * 100 <= tolerancePct;
    return {
      id: inv.id,
      a: inv.a,
      b: inv.b,
      resolved: true,
      held,
      actual,
      target: inv.ratio,
      tolerancePct,
    };
  });
}

// Every benchmark-class field location (the provenance layer) — the enumeration side of the same
// addressing scheme getByPath resolves. Returns [{path, value}] for each present field; the
// validator warns on bare numbers here and solvency-report reuses the walk for the verdict's
// provenance summary. Split out of economy-validate so that file stays under the 300-line cap.
export function benchmarkEntries(model) {
  const out = [];
  const push = (path, value) => {
    if (value !== undefined) out.push({ path, value });
  };
  for (const s of model?.segments ?? []) {
    push(`segments.${s.id}.share`, s.share);
    push(`segments.${s.id}.sessionsPerDay`, s.sessionsPerDay);
    push(`segments.${s.id}.minutesPerSession`, s.minutesPerSession);
    if (s.iap) push(`segments.${s.id}.iap.propensityPerDay`, s.iap.propensityPerDay);
  }
  (model?.progression?.tiers ?? []).forEach((t, i) => {
    push(`progression.tiers[${i}].winRate`, t.winRate);
    // v3 monetization layer: the designed near-win share carries provenance too.
    push(`progression.tiers[${i}].nearWinRate`, t.nearWinRate);
    push(`progression.tiers[${i}].minutesPerAttempt`, t.minutesPerAttempt);
  });
  for (const f of model?.faucets ?? [])
    for (const [seg, v] of Object.entries(f.adoption ?? {}))
      push(`faucets.${f.id}.adoption.${seg}`, v);
  push("monetization.ads.ecpmUsd", model?.monetization?.ads?.ecpmUsd);
  push("monetization.ads.rewardedEcpmUsd", model?.monetization?.ads?.rewardedEcpmUsd);
  for (const d of ["d1", "d7", "d30"]) push(`churn.baseline.${d}`, model?.churn?.baseline?.[d]);
  // v2 benchmark-bearing fields. A tier schedule contributes one entry per tier (so provenance
  // rides each rank's value); a scalar cap/grant contributes itself. faucet/drain scalar AMOUNTS
  // stay out of the walk (design choices, not benchmarks) — only their schedule entries are walked.
  const sched = (base, v) => {
    if (v && typeof v === "object" && Array.isArray(v.byTier)) {
      v.byTier.forEach((e, i) => {
        push(`${base}.byTier[${i}]`, e);
      });
      return true;
    }
    return false;
  };
  for (const c of model?.currencies ?? [])
    if (!sched(`currencies.${c.id}.max`, c.max)) push(`currencies.${c.id}.max`, c.max);
  for (const f of model?.faucets ?? []) {
    sched(`faucets.${f.id}.amount`, f.amount);
    sched(`faucets.${f.id}.capPerDay`, f.capPerDay);
  }
  for (const d of model?.drains ?? []) {
    sched(`drains.${d.id}.amount`, d.amount);
    (d.grants ?? []).forEach((g, i) => {
      const base = `drains.${d.id}.grants[${i}].amount`;
      if (!sched(base, g.amount)) push(base, g.amount);
    });
    // v3 monetization layer: the continue-offer rider's two share inputs are benchmarks; the
    // movesForCurrency/movesForAd counts are display metadata (integers) — excluded from the walk.
    if (d.continueOffer) {
      push(`drains.${d.id}.continueOffer.winAfterContinue`, d.continueOffer.winAfterContinue);
      push(`drains.${d.id}.continueOffer.adShare`, d.continueOffer.adShare);
    }
  }
  for (const p of model?.monetization?.iapCatalog ?? [])
    (p.grants ?? []).forEach((g, i) => {
      sched(`monetization.iapCatalog.${p.id}.grants[${i}].amount`, g.amount);
    });
  return out;
}
