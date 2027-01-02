import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyFeature, canonicalModel, cli, composeModel } from "./economy-compose.mjs";
import { auditChannel, auditIntent, renderChannelAudit } from "./economy-compose-audit.mjs";
import {
  collapseSchedules,
  deepClone,
  normalizeFeatures,
  substituteParams,
} from "./economy-compose-core.mjs";
import { loadKb, resolveGenre } from "./economy-kb.mjs";
import { loadPreset } from "./economy-preset.mjs";
import { ECONOMY_SCHEMA, validateEconomyModel } from "./economy-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const kb = loadKb().kb;
const schema = JSON.parse(nodeFs.readFileSync(ECONOMY_SCHEMA, "utf8"));
const compose = (genreId, featureIds) =>
  composeModel({
    genreId,
    featureIds: featureIds ?? resolveGenre({ genreId, kb }).canonicalFeatures,
    kb,
    schema,
  });

// -- the golden gate: five genre-map keys reproduce their preset exactly -------------------------

const GOLDENS = [
  ["casual/puzzle", "casual-puzzle"],
  ["casual/hyper-casual", "hyper-casual"],
  ["casual/simulation/idler", "idle-incremental"],
  ["casino", "casino-slots"],
  ["mid-core", "midcore-rpg"],
];

test("GOLDEN: each genre key composes to its committed preset (order-insensitive, ignoring meta)", () => {
  for (const [genreId, preset] of GOLDENS) {
    const { model } = compose(genreId);
    assert.deepEqual(
      canonicalModel(model),
      canonicalModel(loadPreset({ genre: preset })),
      `${genreId} -> ${preset}`,
    );
  }
});

test("GOLDEN: every composed model validates with zero errors AND zero provenance warnings", () => {
  for (const [genreId] of GOLDENS) {
    const v = validateEconomyModel(compose(genreId).model, schema);
    assert.deepEqual(v.errors, [], `${genreId}: errors`);
    assert.deepEqual(v.warnings, [], `${genreId}: warnings`);
  }
});

// -- compose contract ---------------------------------------------------------------------------

test("compose stamps meta (archetype, genreId, sorted features, kbVersion, composedAt) + version 2", () => {
  const { model } = compose("casual/puzzle");
  assert.equal(model.version, 2);
  assert.equal(model.meta.archetype, "casual-puzzle");
  assert.equal(model.meta.genreId, "casual/puzzle");
  assert.equal(model.meta.kbVersion, 1);
  assert.deepEqual(model.meta.features, [
    "boosters",
    "daily-bonus",
    "iap-shop",
    "retry",
    "rewarded-ads",
  ]);
  assert.match(model.meta.composedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("compose is order-independent: shuffled feature input yields the same canonical model", () => {
  const feats = resolveGenre({ genreId: "casino", kb }).canonicalFeatures;
  const a = compose("casino", feats).model;
  const b = compose("casino", [...feats].reverse()).model;
  assert.deepEqual(canonicalModel(a), canonicalModel(b));
});

test("compose fails LOUDLY: missing archetype + conflicting features throw, never emit", () => {
  // A real genre-map has a `default` fallback, so an unknown genre still resolves; the throw is for a
  // genre-map entry that points at an archetype file that isn't loaded.
  const dangling = {
    genres: {},
    features: {},
    genreMap: { x: { archetype: "ghost", canonicalFeatures: [] } },
  };
  assert.throws(
    () => composeModel({ genreId: "x", featureIds: [], kb: dangling, schema }),
    /no archetype/,
  );
  const synthetic = {
    genres: {
      g: {
        archetypeId: "g",
        kbVersion: 1,
        base: {
          currencies: [{ id: "c", kind: "soft", start: 1, role: "soft-primary" }],
          segments: [{ id: "f2p", share: 1, sessionsPerDay: 1, minutesPerSession: 1, iap: null }],
          horizonDays: 30,
        },
      },
    },
    features: {
      a: { featureId: "a", title: "a", intent: [], adds: {}, conflicts: ["b"] },
      b: { featureId: "b", title: "b", intent: [], adds: {} },
    },
    genreMap: { default: { archetype: "g", canonicalFeatures: [] } },
  };
  assert.throws(
    () => composeModel({ genreId: "default", featureIds: ["a", "b"], kb: synthetic, schema }),
    /conflict/i,
  );
});

// -- $param, ifRolePresent, fromRoleDefault, dedup ----------------------------------------------

test("$param substitutes verbatim: bare stays bare, object/array spliced whole", () => {
  const out = substituteParams(
    { id: { $param: "id" }, amount: { $param: "amt" }, catalog: { $param: "cat" }, keep: 3 },
    { id: "x", amt: 80, cat: [{ id: "p", usd: 2.99 }] },
  );
  assert.deepEqual(out, { id: "x", amount: 80, catalog: [{ id: "p", usd: 2.99 }], keep: 3 });
  assert.throws(() => substituteParams({ v: { $param: "missing" } }, {}), /unknown \$param/);
});

test("ifRolePresent: casino boosters-premium instantiates once iap-shop adds hard-primary; idle drops it", () => {
  const casino = compose("casino").model;
  const gemSpin = casino.drains.find((d) => d.id === "gem-spin");
  assert.ok(
    gemSpin && gemSpin.currency === "gems",
    "gem-spin bound to gems (deferred, then placed)",
  );
  assert.equal(casino.currencies.filter((c) => c.kind === "hard").length, 1);

  const idle = compose("casual/simulation/idler").model;
  assert.equal(
    idle.currencies.filter((c) => c.kind === "hard").length,
    0,
    "no hard-primary roleDefault -> dropped",
  );
  assert.ok(
    !idle.drains.some((d) => d.id === "premium-booster"),
    "premium-booster deferred forever, dropped",
  );
});

test("fromRoleDefault skips when the archetype has no roleDefault (hyper-casual soft-only catalog)", () => {
  const hc = compose("casual/hyper-casual").model;
  assert.deepEqual(
    hc.currencies.map((c) => c.id),
    ["coins"],
  );
  assert.ok(hc.monetization.iapCatalog.every((p) => p.grants.every((g) => g.currency === "coins")));
});

test("needsRoles + role dedup: gacha binds to the existing hard currency (no second one)", () => {
  const cp = compose("casual/puzzle").model;
  const r = applyFeature({ model: cp, featureId: "gacha", kb, schema });
  assert.equal(
    r.proposal.currencies.filter((c) => c.kind === "hard").length,
    1,
    "one hard currency, deduped",
  );
  assert.equal(r.proposal.drains.find((d) => d.id === "gacha-pull").currency, "gems");
});

// -- EV-collapse --------------------------------------------------------------------------------

test("collapseSchedules folds a byTier schedule to its tier-0 value (day loop reads scalars)", () => {
  const node = { faucets: [{ id: "f", amount: { byTier: [200, 300, 450] } }] };
  const report = { collapsed: [] };
  collapseSchedules(node, report);
  assert.equal(node.faucets[0].amount, 200);
  assert.equal(report.collapsed.length, 1);
});

test("battle-pass byTier reward EV-collapses to tier-0 in a proposal", () => {
  const mc = compose("mid-core").model;
  const r = applyFeature({ model: mc, featureId: "battle-pass", kb, schema });
  assert.equal(r.report.valid, true);
  assert.equal(r.proposal.faucets.find((f) => f.id === "pass-track-rewards").amount, 200);
  assert.ok(r.diff.added.some((s) => s.includes("pass-points")));
});

// -- applyFeature: single-writer-safe, additive-only --------------------------------------------

test("applyFeature never mutates the input model", () => {
  const cp = compose("casual/puzzle").model;
  const snapshot = deepClone(cp);
  applyFeature({ model: cp, featureId: "cosmetics", kb, schema });
  assert.deepEqual(cp, snapshot);
});

test("applyFeature is additive: new rows applied, patches become suggestions (never edits)", () => {
  const partial = compose("casual/puzzle", ["boosters", "daily-bonus"]).model; // no iap-shop yet
  const r = applyFeature({
    model: partial,
    featureId: "iap-shop",
    genreId: "casual/puzzle",
    kb,
    schema,
  });
  assert.ok(
    r.proposal.currencies.some((c) => c.id === "gems"),
    "hard currency added (additive)",
  );
  assert.ok(r.proposal.monetization.iapCatalog.length >= 1, "catalog appended (additive)");
  assert.ok(
    r.suggestions.some((s) => /patch segments/.test(s)),
    "segment wiring downgraded to a suggestion",
  );
  assert.ok(
    r.proposal.segments.every((s) => s.iap === null),
    "segments left untouched",
  );
});

test("applyFeature reports declared conflicts against the present feature set", () => {
  const synthetic = {
    genres: kb.genres,
    features: {
      ...kb.features,
      foo: { featureId: "foo", title: "foo", intent: [], adds: {}, conflicts: ["iap-shop"] },
    },
    genreMap: kb.genreMap,
  };
  const model = compose("casual/puzzle").model; // meta.features includes iap-shop
  const r = applyFeature({ model, featureId: "foo", kb: synthetic, schema });
  assert.deepEqual(r.conflicts, ["iap-shop"]);
});

// -- normalization + audit ----------------------------------------------------------------------

test("normalizeFeatures: aliases -> canonical, dedupe, alphabetical topo, requires closure", () => {
  const n = normalizeFeatures(["lives", "shop", "boosters", "boosters"], kb); // lives->energy, shop->iap-shop
  assert.deepEqual(n.ordered, ["boosters", "energy", "iap-shop"]);
  assert.deepEqual(n.unmatched, []);
  const un = normalizeFeatures(["not-a-feature"], kb);
  assert.deepEqual(un.unmatched, ["not-a-feature"]);
});

test("auditIntent: flags all-monetization-hard on interstitials; a balanced set is clean", () => {
  const hard = auditIntent(["interstitials"], kb);
  assert.ok(hard.flags.some((f) => f.code === "all-monetization-hard"));
  assert.equal(hard.byStrength.hard, 1);
  const clean = auditIntent(["boosters", "daily-bonus", "iap-shop", "retry", "rewarded-ads"], kb);
  assert.deepEqual(clean.flags, []);
  assert.ok(clean.byKpi.retention > clean.byKpi.monetization);
});

test("auditIntent re-derives intent from the KB (not the emitted model)", () => {
  const { model, report } = compose("casual/hyper-casual");
  assert.equal(model.meta.features.includes("interstitials"), true);
  // interstitials is present -> the composed audit surfaces its hard monetization facet.
  assert.ok(report.audit.byStrength.hard >= 1);
});

// -- M3: applicability spine (level-model flag, skip-before-conflict, apply refusal) -------------

// A synthetic near-win continue-offer feature (M4 authors the real one): appliesWhen moves, conflicts
// retry, adds a rider drain. Layered onto the real KB so composed models still validate.
const CONTINUE = {
  featureId: "continue-offer",
  title: "Near-win continue",
  aliases: ["more-moves", "near-win-continue"],
  appliesWhen: { levelModel: ["moves"] },
  conflicts: ["retry"],
  intent: [
    {
      behaviour: "buy more moves at the near-win fail",
      framing: "loss",
      strength: "soft",
      kpi: ["monetization"],
      lever: "sunk-cost",
    },
  ],
  adds: {
    drains: [
      {
        id: "continue-moves",
        currency: "@hard",
        amount: 9,
        per: "level_fail",
        probability: 0.5,
        optional: true,
        continueOffer: {
          winAfterContinue: { value: 0.8, source: "assumption" },
          adShare: { value: 0.4, source: "assumption" },
          movesForCurrency: 5,
          movesForAd: 3,
        },
      },
    ],
  },
};
const kbC = {
  genres: kb.genres,
  features: { ...kb.features, "continue-offer": CONTINUE },
  genreMap: kb.genreMap,
};

test("resolveGenre surfaces the genre-map entry's levelModel (undefined when none)", () => {
  const withLM = {
    genres: kb.genres,
    features: kb.features,
    genreMap: {
      ...kb.genreMap,
      "casual/puzzle/match-3": { ...kb.genreMap["casual/puzzle/match-3"], levelModel: "moves" },
    },
  };
  assert.equal(resolveGenre({ genreId: "casual/puzzle/match-3", kb: withLM }).levelModel, "moves");
  assert.equal(resolveGenre({ genreId: "casual/puzzle", kb }).levelModel, undefined);
});

test("t1 skip-before-conflict: retry + continue-offer on an undeclared genre skips continue-offer, keeps retry, never throws", () => {
  const { model, report } = composeModel({
    genreId: "casual/puzzle",
    featureIds: ["retry", "continue-offer"],
    kb: kbC,
    schema,
  });
  assert.ok(
    report.skipped.includes("continue-offer (appliesWhen.levelModel=[moves], resolved=undeclared)"),
    "the skip line names the unmet condition",
  );
  assert.deepEqual(model.meta.features, ["retry"], "only retry composes");
  assert.ok(
    model.drains.some((d) => d.id === "retry"),
    "the generic retry drain is kept",
  );
  assert.ok(!model.drains.some((d) => d.continueOffer), "no rider composed in");
  // Declaring moves makes continue-offer apply -> it now conflicts with retry -> compose throws (never both).
  assert.throws(
    () =>
      composeModel({
        genreId: "casual/puzzle",
        featureIds: ["retry", "continue-offer"],
        kb: kbC,
        schema,
        levelModel: "moves",
      }),
    /conflict/i,
  );
});

test("--level-model / --channel stamp the model; a composed rider triggers the nearWinRate suggestion", () => {
  const { model, report } = composeModel({
    genreId: "casual/puzzle",
    featureIds: ["continue-offer"],
    kb: kbC,
    schema,
    levelModel: "moves",
    channel: "iap-first",
  });
  assert.equal(model.progression.levelModel, "moves");
  assert.equal(model.monetization.channel, "iap-first");
  assert.ok(
    model.drains.some((d) => d.continueOffer),
    "the rider drain composed in (appliesWhen satisfied)",
  );
  assert.deepEqual(
    report.skipped,
    [],
    "nothing skipped when the level model satisfies appliesWhen",
  );
  assert.ok(
    report.suggestions.some((s) => /nearWinRate/.test(s)),
    "nudges nearWinRate on the spike tiers",
  );
});

test("t2 add-feature --apply refuses a CONFLICTING proposal: model untouched, exit 1, proposal still written", () => {
  const dir = makeTempDir("econ-apply-");
  try {
    const mPath = join(dir, "model.json");
    const before = `${JSON.stringify(compose("casual/puzzle").model, null, 2)}\n`; // meta.features includes iap-shop
    writeFileSync(mPath, before);
    const synthetic = {
      genres: kb.genres,
      features: {
        ...kb.features,
        foo: { featureId: "foo", title: "foo", intent: [], adds: {}, conflicts: ["iap-shop"] },
      },
      genreMap: kb.genreMap,
    };
    const code = cli(
      ["add-feature", "--feature", "foo", "--model", mPath, "--apply"],
      nodeFs,
      synthetic,
    );
    assert.equal(code, 1, "exit 1 on refusal");
    assert.equal(readFileSync(mPath, "utf8"), before, "economy-model.json left untouched");
    assert.ok(
      existsSync(mPath.replace(/\.json$/, ".proposed.json")),
      "the proposal is still written for inspection",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("t2 add-feature --apply refuses a NON-APPLICABLE proposal (appliesWhen unmet): model untouched, exit 1", () => {
  const dir = makeTempDir("econ-apply-");
  try {
    const mPath = join(dir, "model.json");
    const before = `${JSON.stringify(compose("casual/puzzle", ["daily-bonus"]).model, null, 2)}\n`; // no retry, no levelModel
    writeFileSync(mPath, before);
    const code = cli(
      ["add-feature", "--feature", "continue-offer", "--model", mPath, "--apply"],
      nodeFs,
      kbC,
    );
    assert.equal(code, 1, "exit 1 — appliesWhen unmet against the model's (absent) level model");
    assert.equal(readFileSync(mPath, "utf8"), before, "economy-model.json left untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- M3: genre-aware channel audit (§4) ---------------------------------------------------------

const leanKb = {
  genres: {
    hc: { archetypeId: "hc", kbVersion: 1, base: {}, channelLean: "ads" },
    mid: { archetypeId: "mid", kbVersion: 1, base: {}, channelLean: "iap" },
    puz: { archetypeId: "puz", kbVersion: 1, base: {}, channelLean: "either" },
    idle: { archetypeId: "idle", kbVersion: 1, base: {}, channelLean: "hybrid" },
  },
  features: {},
  genreMap: {},
};
const pack = (id) => ({ id, usd: 4.99, grants: [] });
const wired = [{ id: "whale", iap: { propensity: 0.1 } }];
const twoPacks = { iapCatalog: [pack("a"), pack("b")] };
const chModel = (o = {}) => ({
  currencies: [
    { id: "coins", kind: "soft" },
    { id: "gems", kind: "hard" },
  ],
  faucets: o.faucets ?? [],
  drains: o.drains ?? [],
  segments: o.segments ?? [{ id: "f2p", iap: null }],
  monetization: o.monetization ?? {},
  progression: o.progression ?? { tiers: [{ upTo: 1000, minutesPerAttempt: 2 }] },
  meta: o.meta ?? {},
});
const codes = (ca) => ca.flags.map((f) => f.code);

test("channel audit classification tree: none / iap-centric (deep|shallow) / ads-centric / hybrid / rewarded-only", () => {
  assert.equal(
    auditChannel(chModel({ meta: { archetype: "puz" } }), leanKb).classification,
    "none",
  );
  const deep = auditChannel(
    chModel({
      monetization: twoPacks,
      segments: wired,
      drains: [{ id: "buy", currency: "gems", amount: 100, per: "level_attempt" }],
    }),
    leanKb,
  );
  assert.equal(deep.classification, "iap-centric");
  assert.equal(deep.depth, "deep");
  const shallow = auditChannel(chModel({ monetization: twoPacks, segments: wired }), leanKb);
  assert.equal(shallow.classification, "iap-centric");
  assert.equal(shallow.depth, "shallow");
  assert.equal(
    auditChannel(chModel({ monetization: { ads: { interstitialPerSession: 2 } } }), leanKb)
      .classification,
    "ads-centric",
  );
  assert.equal(
    auditChannel(
      chModel({
        monetization: { ...twoPacks, ads: { interstitialPerSession: 1 } },
        segments: wired,
      }),
      leanKb,
    ).classification,
    "hybrid",
  );
  // rewarded ads NEVER force an ads label — a rewarded-only IAP game stays iap-centric.
  const rew = auditChannel(
    chModel({
      monetization: twoPacks,
      segments: wired,
      faucets: [{ id: "rv", currency: "coins", amount: 50, per: "day", rewardedAd: true }],
    }),
    leanKb,
  );
  assert.equal(rew.classification, "iap-centric");
});

test("channel audit genre flags fire only against a resolved non-either lean (with the §4 non-flags)", () => {
  const adsGenre = auditChannel(
    chModel({ meta: { archetype: "hc" }, monetization: twoPacks, segments: wired }),
    leanKb,
  );
  assert.ok(codes(adsGenre).includes("channel-mismatch-ads-genre"));
  // NON-FLAG: hyper-casual with interstitials + a lone token pack -> ads-centric, lean ads -> no flags.
  const hcNormal = auditChannel(
    chModel({
      meta: { archetype: "hc" },
      monetization: { iapCatalog: [pack("starter")], ads: { interstitialPerSession: 2 } },
      segments: wired,
    }),
    leanKb,
  );
  assert.deepEqual(codes(hcNormal), []);
  const iapGenre = auditChannel(
    chModel({ meta: { archetype: "mid" }, monetization: { ads: { interstitialPerSession: 2 } } }),
    leanKb,
  );
  assert.ok(codes(iapGenre).includes("channel-mismatch-iap-genre"));
  // forced interstitials on an iap-lean genre flag even while otherwise iap-centric (the payer ad-tax).
  const iapForced = auditChannel(
    chModel({
      meta: { archetype: "mid" },
      monetization: { ...twoPacks, ads: { interstitialPerSession: 1 } },
      segments: wired,
    }),
    leanKb,
  );
  assert.ok(codes(iapForced).includes("channel-mismatch-iap-genre"));
  // NON-FLAG: midcore with interstitials 0.5 + a capped rewarded faucet (the bridge) -> not flagged.
  const midBridge = auditChannel(
    chModel({
      meta: { archetype: "mid" },
      monetization: { ...twoPacks, ads: { interstitialPerSession: 0.5 } },
      segments: wired,
      faucets: [
        { id: "rv", currency: "coins", amount: 10, per: "day", rewardedAd: true, capPerDay: 3 },
      ],
    }),
    leanKb,
  );
  assert.deepEqual(codes(midBridge), []);
  const hybridMiss = auditChannel(
    chModel({ meta: { archetype: "idle" }, monetization: twoPacks, segments: wired }),
    leanKb,
  );
  assert.ok(codes(hybridMiss).includes("hybrid-side-missing"));
  // either-lean (casual-puzzle) emits NO genre flags; undeclared -> the declare-the-fork nudge note.
  const either = auditChannel(
    chModel({ meta: { archetype: "puz" }, monetization: twoPacks, segments: wired }),
    leanKb,
  );
  assert.deepEqual(codes(either), []);
  assert.ok(either.notes.some((n) => /declare the fork/.test(n)));
});

test("channel audit declared-channel flags + the rewarded-only-safe non-flags", () => {
  assert.ok(
    codes(
      auditChannel(
        chModel({ monetization: { channel: "iap-first", ads: { interstitialPerSession: 2 } } }),
        leanKb,
      ),
    ).includes("declared-channel-mismatch"),
  );
  assert.ok(
    codes(
      auditChannel(
        chModel({ monetization: { channel: "ads-first", ...twoPacks }, segments: wired }),
        leanKb,
      ),
    ).includes("declared-channel-mismatch"),
  );
  // NON-FLAG: declared ads-first, no interstitials but a rewarded faucet — a legit rewarded-only spine.
  const rewardedOnly = auditChannel(
    chModel({
      monetization: { channel: "ads-first" },
      faucets: [{ id: "rv", currency: "coins", amount: 50, per: "day", rewardedAd: true }],
    }),
    leanKb,
  );
  assert.ok(!codes(rewardedOnly).includes("declared-channel-mismatch"));
  // iap-first-missing-near-win fires ONLY on a moves model with no continue offer.
  const missNW = auditChannel(
    chModel({
      monetization: { channel: "iap-first", ...twoPacks },
      segments: wired,
      progression: { levelModel: "moves", tiers: [{ upTo: 1000, minutesPerAttempt: 2 }] },
    }),
    leanKb,
  );
  assert.ok(codes(missNW).includes("iap-first-missing-near-win"));
  const objModel = auditChannel(
    chModel({
      monetization: { channel: "iap-first", ...twoPacks },
      segments: wired,
      progression: { levelModel: "objective", tiers: [{ upTo: 1000, minutesPerAttempt: 2 }] },
    }),
    leanKb,
  );
  assert.ok(!codes(objModel).includes("iap-first-missing-near-win"));
  // ads-first-slow-levels fires on attempt-weighted mean minutesPerAttempt >= 3 (rewarded included).
  assert.ok(
    codes(
      auditChannel(
        chModel({
          monetization: { channel: "ads-first", ads: { interstitialPerSession: 2 } },
          progression: { tiers: [{ upTo: 1000, minutesPerAttempt: 4 }] },
        }),
        leanKb,
      ),
    ).includes("ads-first-slow-levels"),
  );
  assert.ok(
    !codes(
      auditChannel(
        chModel({
          monetization: { channel: "ads-first", ads: { interstitialPerSession: 2 } },
          progression: { tiers: [{ upTo: 1000, minutesPerAttempt: 2 }] },
        }),
        leanKb,
      ),
    ).includes("ads-first-slow-levels"),
  );
});

test("channel audit is fail-open (KB absent -> classification only, no genre flags) and renders a block", () => {
  const ca = auditChannel(
    chModel({ meta: { archetype: "hc" }, monetization: twoPacks, segments: wired }),
    undefined,
  );
  assert.equal(ca.classification, "iap-centric");
  assert.deepEqual(ca.flags, [], "no genre flags without a KB lean");
  const text = renderChannelAudit(ca);
  assert.match(text, /Channel audit \(genre-aware\)/);
  assert.match(text, /classification: iap-centric/);
});
