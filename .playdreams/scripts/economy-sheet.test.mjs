import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDelimiter, parseCsv, toCsv } from "./csv-codec.mjs";
import { chartFiles, resultsTables } from "./economy-results.mjs";
import {
  applyDelta,
  computeDelta,
  decodeCell,
  encodeCell,
  formatDelta,
  modelToTables,
  tableFromCsv,
} from "./economy-sheet.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

function makeModel() {
  return {
    version: 2,
    currencies: [
      { id: "coins", kind: "soft", start: 200 },
      { id: "gems", kind: "hard", start: 20 },
    ],
    faucets: [
      {
        id: "win-reward",
        currency: "coins",
        amount: { value: 50, source: "genre-guide", note: "match-3 guide" },
        per: "level_complete",
      },
      { id: "daily-bonus", currency: "coins", amount: 100, per: "day" },
      {
        id: "rewarded-ad",
        currency: "coins",
        amount: 30,
        per: "session_start",
        capPerDay: 3,
        rewardedAd: true,
        adoption: { f2p: 0.6, whale: 0.1 },
      },
    ],
    drains: [
      {
        id: "booster",
        currency: "coins",
        amount: 80,
        per: "level_attempt",
        probability: 0.35,
        optional: true,
      },
      { id: "gate", currency: "coins", amount: 600, per: "tier_advance", optional: false },
    ],
    progression: { unit: "level", tiers: [{ upTo: 10, winRate: 0.9, minutesPerAttempt: 3 }] },
    segments: [
      { id: "f2p", share: 0.95, sessionsPerDay: 3, minutesPerSession: 8, iap: null },
      {
        id: "whale",
        share: 0.05,
        sessionsPerDay: 6,
        minutesPerSession: 20,
        iap: { packId: "mega", propensityPerDay: 0.15 },
      },
    ],
    monetization: {
      iapCatalog: [
        {
          id: "mega",
          usd: 49.99,
          grants: [
            { currency: "gems", amount: 7500 },
            { currency: "coins", amount: 100 },
          ],
        },
      ],
      ads: { interstitialPerSession: 1, ecpmUsd: 10, rewardedEcpmUsd: 18 },
    },
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 }, grindWallMinutes: 240 },
    thresholds: { starvedDays: 2, inflationMultiple: 20 },
    horizonDays: 30,
  };
}

// A model exercising every M5 field: a continueOffer rider, nearWinRate, currency.max, onFail,
// levelModel, channel, AND a byTier schedule (gems.max) that can't be flattened into one cell.
function makeRiderModel() {
  return {
    version: 2,
    currencies: [
      { id: "coins", kind: "soft", start: 200 },
      { id: "gems", kind: "hard", start: 20, max: { byTier: [100, 200, 300] } },
    ],
    faucets: [{ id: "win-reward", currency: "coins", amount: 50, per: "level_complete" }],
    drains: [
      {
        id: "continue-moves",
        currency: "gems",
        amount: 9,
        per: "level_fail",
        probability: 0.5,
        optional: true,
        onFail: true,
        continueOffer: {
          winAfterContinue: { value: 0.8, source: "assumption" },
          adShare: { value: 0.4, source: "assumption" },
          movesForCurrency: 5,
          movesForAd: 3,
        },
      },
      { id: "gate", currency: "coins", amount: 600, per: "tier_advance", optional: false },
    ],
    progression: {
      unit: "level",
      levelModel: "moves",
      tiers: [
        { upTo: 20, winRate: 0.8, minutesPerAttempt: 3 },
        {
          upTo: 50,
          winRate: 0.65,
          minutesPerAttempt: 4,
          nearWinRate: { value: 0.35, source: "genre-guide" },
        },
      ],
    },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
    monetization: {
      channel: "iap-first",
      iapCatalog: [{ id: "mega", usd: 49.99, grants: [{ currency: "gems", amount: 1200 }] }],
      ads: { interstitialPerSession: 0, ecpmUsd: 10, rewardedEcpmUsd: 18 },
    },
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
    horizonDays: 30,
  };
}

// Round-trip the exported tables through real CSV text back into parsed tables.
function roundTripTables(model, { delimiter = "," } = {}) {
  const tables = modelToTables(model);
  const parsed = {};
  for (const [name, t] of Object.entries(tables))
    parsed[name] = tableFromCsv(toCsv([t.header, ...t.rows], { delimiter }));
  return parsed;
}

// -- csv-codec -------------------------------------------------------------------------------------
test("parseCsv: quoted fields, escaped quotes, embedded delimiters and newlines", () => {
  const { rows } = parseCsv('id,note\n"a,1","he said ""hi""\nsecond line"\r\nb,plain\r\n');
  assert.deepEqual(rows, [
    ["id", "note"],
    ["a,1", 'he said "hi"\nsecond line'],
    ["b", "plain"],
  ]);
});

test("parseCsv: auto-detects the European semicolon delimiter and strips the Excel BOM", () => {
  const excel = "﻿id;kind;start\r\ncoins;soft;200\r\ngems;hard;20\r\n";
  assert.equal(detectDelimiter(excel.slice(1)), ";");
  const { rows, delimiter } = parseCsv(excel);
  assert.equal(delimiter, ";");
  assert.deepEqual(rows[1], ["coins", "soft", "200"]);
});

test("toCsv quotes only when needed and round-trips", () => {
  const rows = [
    ["id", "x"],
    ["a;b", 'q"q'],
    ["plain", "1.5"],
  ];
  const text = toCsv(rows, { delimiter: ";" });
  assert.deepEqual(parseCsv(text).rows, rows);
});

// -- cell codec ------------------------------------------------------------------------------------
test("encode/decode cells: benchmarks keep provenance, booleans are y/n, grants pipe-encode", () => {
  assert.equal(encodeCell({ value: 0.6, source: "genre-guide" }), "0.6 @genre-guide");
  assert.deepEqual(decodeCell("0.6 @genre-guide", "benchmark", "t"), {
    value: 0.6,
    source: "genre-guide",
  });
  assert.equal(decodeCell("0.6", "benchmark", "t"), 0.6);
  assert.equal(encodeCell(true), "y");
  assert.equal(decodeCell("n", "boolean", "t"), false);
  assert.deepEqual(decodeCell("gems:10|coins:5", "grants", "t"), [
    { currency: "gems", amount: 10 },
    { currency: "coins", amount: 5 },
  ]);
});

test("comma-decimal and date-like cells hard-error with the exact fix wording", () => {
  assert.throws(
    () => decodeCell("0,35", "number", "faucets.csv row x col amount"),
    /dot-decimal.*locale/s,
  );
  assert.throws(() => decodeCell("07/11/2026", "number", "t"), /looks like a date/);
});

// -- export -> import identity ----------------------------------------------------------------------
test("export->import identity: a regenerated bundle produces zero changes (comma AND semicolon)", () => {
  const model = makeModel();
  for (const delimiter of [",", ";"]) {
    const delta = computeDelta(model, roundTripTables(model, { delimiter }));
    assert.deepEqual(delta.errors, []);
    assert.deepEqual(delta.changes, [], `dialect "${delimiter}"`);
  }
});

test("row reorder and blank-row insertion produce zero changes (import locates by key)", () => {
  const model = makeModel();
  const tables = modelToTables(model);
  const f = tables.faucets;
  const text = toCsv([f.header, f.rows[2], f.rows[0], f.rows[1]]);
  const delta = computeDelta(model, { faucets: tableFromCsv(text) });
  assert.deepEqual(delta.changes, []);
});

// -- delta correctness -------------------------------------------------------------------------------
test("delta: modifications, additions, and deletions are explicit and preview-formatted", () => {
  const model = makeModel();
  const tables = modelToTables(model);
  const f = tables.faucets;
  const rows = f.rows.map((r) => [...r]);
  rows[0][f.header.indexOf("amount")] = "65 @genre-guide"; // modify win-reward.amount 50 -> 65
  rows.splice(1, 1); // delete daily-bonus
  rows.push(["pity-drop", "coins", "5", "level_fail", "", "", "", "0.8", ""]); // add
  const delta = computeDelta(model, { faucets: tableFromCsv(toCsv([f.header, ...rows])) });
  assert.deepEqual(delta.errors, []);
  const ops = delta.changes.map((c) => c.op).sort();
  assert.deepEqual(ops, ["add", "delete", "modify"]);
  const mod = delta.changes.find((c) => c.op === "modify");
  assert.equal(mod.key, "win-reward");
  // The JSON-side note survives a value-only edit (source unchanged).
  assert.deepEqual(mod.to, { value: 65, source: "genre-guide", note: "match-3 guide" });
  const lines = formatDelta(delta);
  assert.ok(
    lines.some((l) =>
      l.startsWith("~ faucets.win-reward.amount 50 @genre-guide -> 65 @genre-guide"),
    ),
  );
  assert.ok(lines.includes("+ faucets.pity-drop"));
  assert.ok(lines.includes("- faucets.daily-bonus"));
  // applyDelta lands all three (adoption dynamic column included on the added row).
  const next = applyDelta(model, delta.changes);
  assert.equal(next.faucets.find((x) => x.id === "win-reward").amount.value, 65);
  assert.ok(!next.faucets.some((x) => x.id === "daily-bonus"));
  const added = next.faucets.find((x) => x.id === "pity-drop");
  assert.deepEqual(added.adoption, { f2p: 0.8 });
  assert.deepEqual(model, makeModel(), "applyDelta must not mutate the input");
});

test("delta: segments iap flattening and assumptions scalars apply correctly", () => {
  const model = makeModel();
  const tables = modelToTables(model);
  const s = tables.segments;
  const rows = s.rows.map((r) => [...r]);
  rows[1][s.header.indexOf("iapPropensityPerDay")] = "0.2";
  const a = tables.assumptions;
  const arows = a.rows
    .map((r) => [...r])
    .map((r) => (r[0] === "horizonDays" ? ["horizonDays", "14"] : r));
  const delta = computeDelta(model, {
    segments: tableFromCsv(toCsv([s.header, ...rows])),
    assumptions: tableFromCsv(toCsv([a.header, ...arows])),
  });
  assert.deepEqual(delta.errors, []);
  const next = applyDelta(model, delta.changes);
  assert.equal(next.segments[1].iap.propensityPerDay, 0.2);
  assert.equal(next.horizonDays, 14);
});

test("a missing table file never mass-deletes (only present tables diff)", () => {
  const model = makeModel();
  const delta = computeDelta(model, {}); // no files newer / present
  assert.deepEqual(delta.changes, []);
});

// -- hard errors --------------------------------------------------------------------------------------
test("duplicate id in a CSV is a hard error naming file and id", () => {
  const model = makeModel();
  const t = modelToTables(model).drains;
  const delta = computeDelta(model, {
    drains: tableFromCsv(toCsv([t.header, ...t.rows, t.rows[0]])),
  });
  assert.ok(delta.errors.some((e) => e.includes('drains.csv: duplicate id "booster"')));
});

test("schemaVersion mismatch in assumptions.csv is a hard error with the regenerate hint", () => {
  const model = makeModel();
  const delta = computeDelta(model, {
    assumptions: tableFromCsv("key,value\nschemaVersion,99\n"),
  });
  assert.ok(
    delta.errors.some((e) => /schemaVersion mismatch.*economy-review\.mjs --export/.test(e)),
  );
});

test("unknown columns warn and are ignored; comma-decimal cells error with the fix", () => {
  const model = makeModel();
  const delta = computeDelta(model, {
    currencies: tableFromCsv('id,kind,start,color\ncoins,soft,"200,5",red\ngems,hard,20,blue\n'),
  });
  assert.ok(delta.warnings.some((w) => w.includes('unknown column "color"')));
  assert.ok(delta.errors.some((e) => e.includes("comma-decimal") && e.includes('row "coins"')));
});

// -- real spreadsheet-app export dialects (byte-faithful fixtures) ------------------------------------
test("Excel dialect fixture: BOM + semicolon + CRLF + quoted cells import cleanly", () => {
  // Byte-faithful to Excel's "CSV (semicolon, European locale)" export of the currencies table.
  const excel = '﻿id;kind;start\r\ncoins;soft;200\r\n"gems";hard;20\r\n';
  const model = makeModel();
  const delta = computeDelta(model, { currencies: tableFromCsv(excel) });
  assert.deepEqual(delta.errors, []);
  assert.deepEqual(delta.changes, []);
});

test("Google Sheets dialect fixture: comma + LF, no BOM, quotes only where needed", () => {
  const sheets =
    "id,currency,amount,per,probability,capPerDay,rewardedAd,adoption.f2p,adoption.whale\nwin-reward,coins,50 @genre-guide,level_complete,,,,,\ndaily-bonus,coins,100,day,,,,,\nrewarded-ad,coins,30,session_start,,3,y,0.6,0.1\n";
  const model = makeModel();
  const delta = computeDelta(model, { faucets: tableFromCsv(sheets) });
  assert.deepEqual(delta.errors, []);
  assert.deepEqual(delta.changes, []);
});

// -- M5: new-field CSV round-trip (continueOffer / nearWinRate / max / onFail / levelModel / channel) --
test("M5 export: every new field renders in its cell (byTier -> the (byTier) sentinel, not a broken cell)", () => {
  const t = modelToTables(makeRiderModel());
  // currency.max as a byTier schedule -> the sentinel (never "undefined @assumption").
  const cH = t.currencies.header;
  const gems = t.currencies.rows.find((r) => r[cH.indexOf("id")] === "gems");
  assert.equal(gems[cH.indexOf("max")], "(byTier)");
  // A plain currency has an empty max cell.
  const coins = t.currencies.rows.find((r) => r[cH.indexOf("id")] === "coins");
  assert.equal(coins[cH.indexOf("max")], "");
  // drains: onFail + the four dotted continueOffer columns.
  const dH = t.drains.header;
  const co = t.drains.rows.find((r) => r[dH.indexOf("id")] === "continue-moves");
  assert.equal(co[dH.indexOf("onFail")], "y");
  assert.equal(co[dH.indexOf("continueOffer.winAfterContinue")], "0.8 @assumption");
  assert.equal(co[dH.indexOf("continueOffer.adShare")], "0.4 @assumption");
  assert.equal(co[dH.indexOf("continueOffer.movesForCurrency")], "5");
  assert.equal(co[dH.indexOf("continueOffer.movesForAd")], "3");
  // A drain without a rider leaves all five cells empty.
  const gate = t.drains.rows.find((r) => r[dH.indexOf("id")] === "gate");
  for (const c of [
    "onFail",
    "continueOffer.winAfterContinue",
    "continueOffer.adShare",
    "continueOffer.movesForCurrency",
    "continueOffer.movesForAd",
  ])
    assert.equal(gate[dH.indexOf(c)], "");
  // progression.nearWinRate.
  const pH = t.progression.header;
  const t50 = t.progression.rows.find((r) => r[pH.indexOf("upTo")] === "50");
  assert.equal(t50[pH.indexOf("nearWinRate")], "0.35 @genre-guide");
  // Summary sheet: levelModel + channel rows.
  const a = Object.fromEntries(t.assumptions.rows);
  assert.equal(a["progression.levelModel"], "moves");
  assert.equal(a["monetization.channel"], "iap-first");
});

test("M5 round-trip: rider + nearWinRate + max + onFail + levelModel + channel + a byTier schedule deep-equal the original", () => {
  const model = makeRiderModel();
  for (const delimiter of [",", ";"]) {
    const delta = computeDelta(model, roundTripTables(model, { delimiter }));
    assert.deepEqual(delta.errors, []);
    assert.deepEqual(delta.changes, [], `dialect "${delimiter}"`);
    // Deep-equal proof: a regenerated bundle applies zero changes -> the model is untouched, the
    // byTier schedule preserved through its sentinel cell.
    assert.deepEqual(applyDelta(model, delta.changes), model);
  }
});

test("M5 byTier ignore-and-preserve: an edit to a (byTier) cell is a no-op that keeps the schedule intact", () => {
  const model = makeRiderModel();
  const t = modelToTables(model);
  const c = t.currencies;
  const rows = c.rows.map((r) => [...r]);
  const gems = rows.find((r) => r[c.header.indexOf("id")] === "gems");
  gems[c.header.indexOf("max")] = "500 @direct"; // designer overwrites the schedule cell
  const delta = computeDelta(model, { currencies: tableFromCsv(toCsv([c.header, ...rows])) });
  assert.deepEqual(delta.errors, []);
  assert.deepEqual(delta.changes, [], "the schedule cell edit produces no change");
  assert.ok(delta.warnings.some((w) => /\(byTier\) schedule/.test(w) && w.includes("max")));
  // The underlying schedule is byte-for-byte intact after apply.
  const next = applyDelta(model, delta.changes);
  assert.deepEqual(next.currencies.find((x) => x.id === "gems").max, { byTier: [100, 200, 300] });
});

test("M5 import: each new column applies correctly (rider fields, max, nearWinRate, levelModel, channel)", () => {
  const model = makeRiderModel();
  const t = modelToTables(model);
  const d = t.drains;
  const drows = d.rows.map((r) => [...r]);
  const co = drows.find((r) => r[d.header.indexOf("id")] === "continue-moves");
  co[d.header.indexOf("continueOffer.adShare")] = "0.5 @assumption";
  co[d.header.indexOf("continueOffer.movesForCurrency")] = "6";
  co[d.header.indexOf("onFail")] = "n";
  const c = t.currencies;
  const crows = c.rows.map((r) => [...r]);
  crows.find((r) => r[c.header.indexOf("id")] === "coins")[c.header.indexOf("max")] =
    "5000 @direct";
  const p = t.progression;
  const prows = p.rows.map((r) => [...r]);
  prows.find((r) => r[p.header.indexOf("upTo")] === "50")[p.header.indexOf("nearWinRate")] =
    "0.6 @genre-guide";
  const a = t.assumptions;
  const arows = a.rows.map((r) =>
    r[0] === "progression.levelModel"
      ? ["progression.levelModel", "time"]
      : r[0] === "monetization.channel"
        ? ["monetization.channel", "hybrid"]
        : [...r],
  );
  const delta = computeDelta(model, {
    drains: tableFromCsv(toCsv([d.header, ...drows])),
    currencies: tableFromCsv(toCsv([c.header, ...crows])),
    progression: tableFromCsv(toCsv([p.header, ...prows])),
    assumptions: tableFromCsv(toCsv([a.header, ...arows])),
  });
  assert.deepEqual(delta.errors, []);
  const next = applyDelta(model, delta.changes);
  const con = next.drains.find((x) => x.id === "continue-moves");
  assert.equal(con.continueOffer.adShare.value, 0.5);
  assert.equal(con.continueOffer.movesForCurrency, 6);
  assert.equal(con.onFail, false);
  // Untouched rider fields survive the partial edit.
  assert.deepEqual(con.continueOffer.winAfterContinue, { value: 0.8, source: "assumption" });
  assert.equal(con.continueOffer.movesForAd, 3);
  assert.deepEqual(next.currencies.find((x) => x.id === "coins").max, {
    value: 5000,
    source: "direct",
  });
  assert.equal(next.progression.tiers.find((x) => x.upTo === 50).nearWinRate.value, 0.6);
  assert.equal(next.progression.levelModel, "time");
  assert.equal(next.monetization.channel, "hybrid");
  assert.deepEqual(model, makeRiderModel(), "applyDelta must not mutate the input");
});

// -- results tables + charts ---------------------------------------------------------------------------
test("resultsTables render verdict/sensitivity/timeline/spend-pressure; charts are valid SVG", () => {
  const model = makeModel();
  const result = solvencyVerdict(model);
  const t = resultsTables(result, model);
  assert.equal(t.verdict[1][0], "overall");
  assert.ok(t.verdict.some((r) => r[0] === "provenance.assumption"));
  assert.equal(t.sensitivity.length, 4); // header + 3 params
  assert.equal(t.timeline.length, 1 + 2 * 31); // header + 2 segments x day0..30
  assert.ok(t["spend-pressure"].some((r) => r[0] === "ad-break"));
  const charts = chartFiles(result, model);
  assert.deepEqual(
    charts.map((c) => c.name),
    ["wallet-coins.svg", "wallet-gems.svg"],
  );
  for (const c of charts) {
    assert.ok(c.svg.startsWith("<svg "));
    assert.ok(c.svg.includes("<polyline"));
    assert.ok(c.svg.includes("</svg>"));
  }
});
