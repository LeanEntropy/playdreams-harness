// economy-compose-audit — the analysis half of the composer (split from economy-compose-core for the
// 300-line cap): the incentive/KPI audit that re-derives each feature's intent facets from the KB
// (intent is KB-only, stripped from the emitted model) and flags the four design gaps, the
// genre-aware channel audit (v3 monetization layer — classification + mismatch flags against the
// genre's inherent lean / the project's declared channel), plus the order-insensitive model
// canonicalizer used by the golden tests and economy-kb-build's drift check.
import { deepClone } from "./economy-compose-core.mjs";
import { benchValue } from "./economy-invariants.mjs";
import { resolveGenre } from "./economy-kb.mjs";

// Re-derive each feature's incentive facets from the KB and summarize the lever mix by KPI / framing /
// strength, then flag the four design gaps. Advisory — findings in the report, never a gate.
export function auditIntent(featureIds, kb) {
  const facets = [];
  for (const fid of featureIds)
    for (const f of kb.features?.[fid]?.intent ?? []) facets.push({ ...f, feature: fid });
  const byKpi = { retention: 0, monetization: 0 };
  const byFraming = { gain: 0, loss: 0, both: 0 };
  const byStrength = { soft: 0, hard: 0 };
  const levers = {};
  for (const f of facets) {
    for (const k of f.kpi ?? []) byKpi[k] = (byKpi[k] ?? 0) + 1;
    byFraming[f.framing] = (byFraming[f.framing] ?? 0) + 1;
    byStrength[f.strength] = (byStrength[f.strength] ?? 0) + 1;
    levers[f.lever] = (levers[f.lever] ?? 0) + 1;
  }
  const mon = facets.filter((f) => (f.kpi ?? []).includes("monetization"));
  const ret = facets.filter((f) => (f.kpi ?? []).includes("retention"));
  const flags = [];
  if (mon.length && mon.every((f) => f.strength === "hard"))
    flags.push({
      code: "all-monetization-hard",
      note: "every monetization lever is hard (no-alternative) — add a soft path (rewarded alternative / remove-ads SKU).",
    });
  if (!ret.some((f) => f.framing === "loss" || f.framing === "both"))
    flags.push({
      code: "no-loss-framed-retention-hook",
      note: "no loss-framed retention lever — nothing to come back to avoid losing (streak / energy / offline pile).",
    });
  if (byStrength.hard > 0 && byStrength.soft === 0)
    flags.push({
      code: "no-soft-nudge-before-hard-gate",
      note: "a hard gate with no soft nudge before it — ease players in with a soft lever first.",
    });
  if (ret.length === 0 || ret.length * 2 < mon.length)
    flags.push({
      code: "thin-retention-levers",
      note: "retention levers are thin against monetization — the mix skews extractive.",
    });
  return {
    facets,
    byKpi,
    byFraming,
    byStrength,
    levers,
    flags,
    counts: { monetization: mon.length, retention: ret.length },
  };
}

// -- genre-aware channel audit (v3 monetization layer) -------------------------------------------

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
// A declared project channel (ads-first | iap-first | hybrid) maps to the KB lean vocabulary.
const DECLARED_TO_LEAN = { "ads-first": "ads", "iap-first": "iap", hybrid: "hybrid" };

// Attempt-weighted mean minutesPerAttempt across progression tiers — weight each tier by its level
// span (upTo minus the previous boundary), so the open-ended steady-state tier dominates (where most
// levels are played). Absent tiers/mpa -> 0 (never flags). Report-layer heuristic only.
function meanMinutesPerAttempt(model) {
  const tiers = model?.progression?.tiers ?? [];
  let prev = 0;
  let wSum = 0;
  let mSum = 0;
  for (const t of tiers) {
    const upTo = benchValue(t.upTo) ?? prev;
    const span = Math.max(1, upTo - prev);
    prev = upTo;
    wSum += span;
    mSum += span * (benchValue(t.minutesPerAttempt) ?? 0);
  }
  return wSum ? mSum / wSum : 0;
}

// Static, no-sim channel read of a composed/authored model. Classifies the monetization spine
// (deterministic tree — rewarded ads NEVER force an "ads" label, they are the bridge payers accept),
// resolves the EXPECTED lean (declared monetization.channel > the archetype's KB channelLean,
// re-derived from meta.archetype so it stays KB-only → zero golden drift), and emits advisory
// mismatch flags + notes with the §4 non-flags baked in. kb may be absent (fail-open →
// classification-only, no genre flags). Never a gate.
export function auditChannel(model, kb) {
  const m = model ?? {};
  const kindById = new Map((m.currencies ?? []).map((c) => [c.id, c.kind]));
  const faucets = m.faucets ?? [];
  const drains = m.drains ?? [];
  const mon = m.monetization ?? {};
  const ads = mon.ads ?? {};

  const rewarded = faucets.filter((f) => f.rewardedAd === true);
  // A content unlock (premium/demo full-game key): a oneTime pack granting no currency, wired to a
  // segment. It IS the IAP spine of a premium game — one SKU, no currency economy behind it.
  const wiredPacks = new Set((m.segments ?? []).map((s) => s.iap?.packId).filter(Boolean));
  const unlocks = (mon.iapCatalog ?? []).filter(
    (p) => p.oneTime === true && !(p.grants ?? []).length && wiredPacks.has(p.id),
  );
  const signals = {
    interstitials: benchValue(ads.interstitialPerSession) ?? 0,
    rewardedFaucets: rewarded.length,
    rewardedCapPerDay: round2(rewarded.reduce((s, f) => s + (benchValue(f.capPerDay) ?? 0), 0)),
    iapPacks: (mon.iapCatalog ?? []).length,
    wiredSegments: (m.segments ?? []).filter((s) => s.iap != null).length,
    hardSinks: drains.filter((d) => kindById.get(d.currency) === "hard").length,
    continueOffers: drains.filter((d) => d.continueOffer).length,
    contentUnlocks: unlocks.length,
    faucetMix: {},
  };
  for (const f of faucets)
    if (f.sourceCategory)
      signals.faucetMix[f.sourceCategory] = (signals.faucetMix[f.sourceCategory] ?? 0) + 1;

  // A lone currency starter pack is token; a wired content unlock is a real (premium) spine.
  const iapReal = (signals.iapPacks >= 2 && signals.wiredSegments >= 1) || unlocks.length > 0;
  const adsForced = signals.interstitials >= 1; // the forced-break engine
  const adsAny = adsForced || signals.rewardedFaucets >= 1;
  let classification;
  if (iapReal && adsForced) classification = "hybrid";
  else if (iapReal)
    classification = "iap-centric"; // rewarded-only ads stay iap-centric
  else if (adsAny) classification = "ads-centric";
  else classification = "none";
  const depth =
    classification === "iap-centric"
      ? signals.hardSinks + signals.continueOffers >= 1
        ? "deep"
        : "shallow"
      : undefined;

  // Expected lean: a declared project channel wins over the genre's inherent lean (the designer's
  // call); the genre lean is re-derived from meta.archetype (or resolveGenre when meta is absent).
  const declared = mon.channel;
  const archetype =
    m.meta?.archetype ??
    (kb ? resolveGenre({ genreId: m.meta?.genreId, kb }).archetype : undefined);
  const genreLean = archetype ? kb?.genres?.[archetype]?.channelLean : undefined;
  const declaredLean = declared ? DECLARED_TO_LEAN[declared] : undefined;
  const lean = declaredLean ?? genreLean;
  const levelModel = m.progression?.levelModel;
  const monetized = classification !== "none";

  const flags = [];
  const notes = [];
  const flag = (code, note) => flags.push({ code, note });
  // Genre-lean flags — only against a resolved, non-"either" lean, on a model that has monetization
  // wired (a pre-monetization "none" classification is never genre-flagged).
  if (monetized && lean && lean !== "either") {
    if (lean === "ads" && classification === "iap-centric")
      flag(
        "channel-mismatch-ads-genre",
        "an ads-lean genre reading iap-centric — verify the IAP spine is intended (a token pack on an ads game is normal and not flagged).",
      );
    if (lean === "iap" && (classification === "ads-centric" || signals.interstitials >= 1))
      flag(
        "channel-mismatch-iap-genre",
        "an iap-lean genre carrying forced interstitials / reading ads-centric — the forced-ad tax lands on the payers the genre lives on.",
      );
    if (lean === "hybrid" && (!iapReal || !adsAny))
      flag(
        "hybrid-side-missing",
        `a hybrid-lean genre with one side absent (${!iapReal ? "no real IAP spine" : "no ad surface"}).`,
      );
  }
  // Declared-channel flags — fire against the explicit project declaration (independent of the genre).
  if (declared === "iap-first") {
    if (classification === "ads-centric" || classification === "none")
      flag(
        "declared-channel-mismatch",
        `declared iap-first but the model reads ${classification} — the IAP spine is missing.`,
      );
    if (levelModel === "moves" && signals.continueOffers === 0)
      flag(
        "iap-first-missing-near-win",
        "iap-first on a moves model with no near-win continue offer — the ~70-80% revenue surface is missing.",
      );
  }
  if (declared === "ads-first") {
    if (!adsAny)
      flag(
        "declared-channel-mismatch",
        "declared ads-first but there is no ad surface at all (no interstitials, no rewarded faucets).",
      );
    if (meanMinutesPerAttempt(m) >= 3)
      flag(
        "ads-first-slow-levels",
        "ads-first with slow levels (attempt-weighted minutesPerAttempt >= 3) — impression volume scales with attempts, so long attempts starve ad revenue.",
      );
  }
  // Notes (never flags): a declared channel unusual for the genre is the designer's call; an
  // undeclared fork genre gets one nudge to declare the channel.
  if (declared && genreLean && genreLean !== "either" && declaredLean !== genreLean)
    notes.push(
      `declared ${declared} is unusual for ${archetype} (genre lean ${genreLean}) — deliberate?`,
    );
  if (genreLean === "either" && !declared)
    notes.push(
      "this genre monetizes by channel choice — declare the fork (monetization.channel / GDD).",
    );

  return { classification, depth, lean, genreLean, declared, levelModel, signals, flags, notes };
}

// Render the channel audit as an advisory text block (mirrors renderAudit's incentive block).
export function renderChannelAudit(ca) {
  const s = ca.signals;
  const head =
    `classification: ${ca.classification}${ca.depth ? ` (${ca.depth})` : ""}` +
    `${ca.lean ? ` · expected lean ${ca.lean}` : ""}${ca.declared ? ` · declared ${ca.declared}` : ""}`;
  const lines = [
    "Channel audit (genre-aware):",
    `  ${head}`,
    `  signals: interstitials ${s.interstitials} · rewarded faucets ${s.rewardedFaucets} (cap/day ${s.rewardedCapPerDay}) · iap packs ${s.iapPacks} · wired segments ${s.wiredSegments} · hard sinks ${s.hardSinks} · continue offers ${s.continueOffers}`,
  ];
  const mix = Object.entries(s.faucetMix);
  if (mix.length) lines.push(`  faucet mix: ${mix.map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  if (s.contentUnlocks)
    lines.push(`  content unlocks (one-time, no currency): ${s.contentUnlocks}`);
  if (ca.flags.length) {
    lines.push("  channel flags:");
    for (const f of ca.flags) lines.push(`    [!] ${f.code} — ${f.note}`);
  } else lines.push("  channel flags: none");
  for (const n of ca.notes) lines.push(`  note: ${n}`);
  return lines.join("\n");
}

// -- order-insensitive canonicalization (golden compare + kb-build drift) ------------------------

const ID_ARRAYS = ["currencies", "faucets", "drains", "segments", "gacha", "invariants"];
const sortById = (a) => [...a].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

// Recursively sort object keys (leaving array order intact — positional arrays like progression.tiers
// and gacha outcomes are meaningful) so the result serializes identically regardless of insertion order.
function sortKeysDeep(x) {
  if (Array.isArray(x)) return x.map(sortKeysDeep);
  if (x && typeof x === "object") {
    const out = {};
    for (const k of Object.keys(x).sort()) out[k] = sortKeysDeep(x[k]);
    return out;
  }
  return x;
}

// Drop the composer-added meta/version (+ any generatedFrom stamp), sort every id-keyed collection,
// and sort object keys — a true canonical form usable with both deepEqual and JSON.stringify, so two
// models that differ only in row order, key order, or bookkeeping compare equal.
export function canonicalModel(model) {
  const m = deepClone(model);
  delete m.meta;
  delete m.version;
  delete m.generatedFrom;
  for (const k of ID_ARRAYS) if (Array.isArray(m[k])) m[k] = sortById(m[k]);
  if (Array.isArray(m.monetization?.iapCatalog))
    m.monetization.iapCatalog = sortById(m.monetization.iapCatalog);
  return sortKeysDeep(m);
}
