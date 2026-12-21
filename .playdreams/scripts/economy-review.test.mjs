import assert from "node:assert/strict";
import nodeFs, { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runReview, safeWrite } from "./economy-review.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  ECONOMY_CHARTS_DIR,
  ECONOMY_CSV_DIR,
  ECONOMY_MODEL,
  ECONOMY_RESULTS_DIR,
} from "./paths.mjs";

function model() {
  return {
    version: 2,
    currencies: [{ id: "coins", kind: "soft", start: 200 }],
    faucets: [
      { id: "win-reward", currency: "coins", amount: 20, per: "level_complete" },
      { id: "daily-bonus", currency: "coins", amount: 50, per: "day" },
    ],
    drains: [
      {
        id: "booster",
        currency: "coins",
        amount: 45,
        per: "level_attempt",
        probability: 0.5,
        optional: true,
      },
    ],
    progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
    horizonDays: 30,
  };
}

function setup() {
  const root = makeTempDir("econ-review-");
  const mPath = join(root, ECONOMY_MODEL);
  nodeFs.mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(mPath, JSON.stringify(model(), null, 2));
  return { root, mPath };
}

// Make a CSV read as NEWER than the model regardless of filesystem timestamp resolution.
function touchNewer(path, refPath) {
  const t = new Date(statSync(refPath).mtimeMs + 5000);
  utimesSync(path, t, t);
}

test("absent model reports absent (offer semantics — not a failure)", async () => {
  const root = makeTempDir("econ-absent-");
  const r = await runReview({ root, exportBundle: true });
  assert.equal(r.status, "absent");
  assert.match(r.messages[0], /economy-model-generation/);
  rmSync(root, { recursive: true, force: true });
});

test("first run exports the CSV bundle, results tables, and SVG charts", async () => {
  const { root } = setup();
  const r = await runReview({ root, exportBundle: true });
  assert.equal(r.status, "ok");
  assert.equal(r.dryRun, false);
  assert.equal(r.verdict.verdict, "solvent");
  for (const rel of [
    join(ECONOMY_CSV_DIR, "faucets.csv"),
    join(ECONOMY_CSV_DIR, "assumptions.csv"),
    join(ECONOMY_RESULTS_DIR, "verdict.csv"),
    join(ECONOMY_RESULTS_DIR, "sensitivity.csv"),
    join(ECONOMY_RESULTS_DIR, "timeline.csv"),
    join(ECONOMY_RESULTS_DIR, "spend-pressure.csv"),
    join(ECONOMY_CHARTS_DIR, "wallet-coins.svg"),
  ])
    assert.ok(nodeFs.existsSync(join(root, rel)), `missing ${rel}`);
  // A freshly regenerated bundle never reads as pending on the next run.
  const r2 = await runReview({ root, exportBundle: true });
  assert.equal(r2.pending, false);
  rmSync(root, { recursive: true, force: true });
});

test("CSV edit -> DRY RUN by default: delta previewed, proposed model simulated, nothing written", async () => {
  const { root, mPath } = setup();
  await runReview({ root, exportBundle: true });
  const fPath = join(root, ECONOMY_CSV_DIR, "faucets.csv");
  const edited = readFileSync(fPath, "utf8").replace("win-reward,coins,20", "win-reward,coins,35");
  writeFileSync(fPath, edited);
  touchNewer(fPath, mPath);
  const jsonBefore = readFileSync(mPath, "utf8");
  const r = await runReview({ root, exportBundle: true });
  assert.equal(r.status, "ok");
  assert.equal(r.dryRun, true);
  assert.ok(r.messages.some((m) => m.includes("~ faucets.win-reward.amount 20 -> 35")));
  assert.ok(r.messages.some((m) => m.includes("DRY RUN")));
  assert.equal(readFileSync(mPath, "utf8"), jsonBefore, "canonical JSON untouched");
  assert.equal(readFileSync(fPath, "utf8"), edited, "edited CSV not clobbered");
  assert.deepEqual(r.written, []);
  rmSync(root, { recursive: true, force: true });
});

test("--apply writes the delta to the JSON, then regenerates the bundle", async () => {
  const { root, mPath } = setup();
  await runReview({ root, exportBundle: true });
  const fPath = join(root, ECONOMY_CSV_DIR, "faucets.csv");
  writeFileSync(
    fPath,
    readFileSync(fPath, "utf8").replace("win-reward,coins,20", "win-reward,coins,35"),
  );
  touchNewer(fPath, mPath);
  const r = await runReview({ root, apply: true, exportBundle: true });
  assert.equal(r.status, "ok");
  assert.equal(r.dryRun, false);
  const m = JSON.parse(readFileSync(mPath, "utf8"));
  assert.equal(m.faucets[0].amount, 35);
  assert.ok(readFileSync(fPath, "utf8").includes("win-reward,coins,35"));
  rmSync(root, { recursive: true, force: true });
});

test("delta errors (duplicate id) stop the run with exit-1 semantics", async () => {
  const { root, mPath } = setup();
  await runReview({ root, exportBundle: true });
  const fPath = join(root, ECONOMY_CSV_DIR, "drains.csv");
  const text = readFileSync(fPath, "utf8");
  writeFileSync(fPath, `${text}${text.split("\r\n")[1]}\r\n`);
  touchNewer(fPath, mPath);
  const r = await runReview({ root, exportBundle: true });
  assert.equal(r.status, "error");
  assert.ok(r.messages.some((m) => m.includes('duplicate id "booster"')));
  rmSync(root, { recursive: true, force: true });
});

test("validation failure exits before simulation (invalid applied model stays on disk, errors printed)", async () => {
  const { root, mPath } = setup();
  await runReview({ root, exportBundle: true });
  const fPath = join(root, ECONOMY_CSV_DIR, "faucets.csv");
  writeFileSync(
    fPath,
    readFileSync(fPath, "utf8").replaceAll("win-reward,coins", "win-reward,gold"),
  );
  touchNewer(fPath, mPath);
  const r = await runReview({ root, apply: true, exportBundle: true });
  assert.equal(r.status, "invalid");
  assert.ok(r.messages.some((m) => m.includes('unknown currency "gold"')));
  rmSync(root, { recursive: true, force: true });
});

test("Windows open-handle lock: a locked export target falls back to a .new.* sibling", async () => {
  // Deterministic cross-platform simulation of the Excel exclusive lock: the injected fs throws
  // EBUSY for the held path exactly as the OS does with an open handle during export.
  const { root } = setup();
  const held = join(root, ECONOMY_CSV_DIR, "faucets.csv");
  const fsLike = Object.create(nodeFs);
  fsLike.writeFileSync = (p, c) => {
    if (p === held) {
      const err = new Error("EBUSY: resource busy or locked");
      err.code = "EBUSY";
      throw err;
    }
    return nodeFs.writeFileSync(p, c);
  };
  const r = await runReview({ root, fsLike, exportBundle: true });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.locked, [join(root, ECONOMY_CSV_DIR, "faucets.new.csv")]);
  assert.ok(nodeFs.existsSync(join(root, ECONOMY_CSV_DIR, "faucets.new.csv")));
  assert.ok(!nodeFs.existsSync(held));
  assert.ok(r.messages.some((m) => m.includes("locked")));
  rmSync(root, { recursive: true, force: true });
});

test("safeWrite rethrows non-lock errors", () => {
  const fsLike = {
    writeFileSync: () => {
      const err = new Error("ENOSPC");
      err.code = "ENOSPC";
      throw err;
    },
  };
  assert.throws(() => safeWrite(fsLike, "x.csv", "y"), /ENOSPC/);
});

test("telemetry + ledger side channels fire on a real (non-dry) run, best-effort", async () => {
  const { root } = setup();
  const events = [];
  const ledger = [];
  const deps = {
    telemetry: (kind, data) => events.push({ kind, ...data }),
    scopeState: {
      loadState: () => ({ stage: "gdd" }),
      setEconomyVerdict: (s, v) => ({ ...s, economyModel: { lastVerdict: v } }),
      saveState: (s) => ledger.push(s),
    },
  };
  const r = await runReview({ root, deps, projectRoot: root });
  assert.equal(r.status, "ok");
  assert.equal(events[0].kind, "economy");
  assert.equal(events[0].verdict, "solvent");
  assert.equal(events[0].segments, 1);
  assert.equal(ledger[0].economyModel.lastVerdict.verdict, "solvent");
  rmSync(root, { recursive: true, force: true });
});

// B13: a premium/demo game's lone one-time content unlock (no currency granted) IS its IAP spine — a
// declared iap-first channel must not read as missing one.
test("channel audit: a one-time content unlock is not a declared-channel-mismatch", async () => {
  const root = makeTempDir("econ-review-unlock-");
  nodeFs.mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  const m = model();
  m.segments = [
    { id: "f2p", share: 0.9, sessionsPerDay: 2, minutesPerSession: 20, iap: null },
    {
      id: "buyer",
      share: 0.1,
      sessionsPerDay: 2,
      minutesPerSession: 20,
      iap: { packId: "full-game", propensityPerDay: 0.1 },
    },
  ];
  m.monetization = {
    channel: "iap-first",
    iapCatalog: [{ id: "full-game", usd: 14.99, oneTime: true, grants: [] }],
  };
  writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(m, null, 2));
  const r = await runReview({ root, exportBundle: true });
  assert.equal(r.status, "ok");
  const codes = r.channelAudit.flags.map((f) => f.code);
  assert.ok(!codes.includes("declared-channel-mismatch"), codes.join(","));
  assert.equal(r.channelAudit.classification, "iap-centric");
  assert.equal(r.channelAudit.signals.contentUnlocks, 1);
  // Guard: a lone CURRENCY pack bought repeatably is still a token spine -> still flagged.
  m.monetization.iapCatalog = [
    { id: "full-game", usd: 2.99, grants: [{ currency: "coins", amount: 5 }] },
  ];
  writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(m, null, 2));
  const r2 = await runReview({ root, exportBundle: true });
  assert.ok(r2.channelAudit.flags.some((f) => f.code === "declared-channel-mismatch"));
  rmSync(root, { recursive: true, force: true });
});

test("horizon override propagates to the verdict", async () => {
  const { root } = setup();
  const r = await runReview({ root, horizon: 7 });
  assert.equal(r.verdict.assumptions.horizonDays, 7);
  rmSync(root, { recursive: true, force: true });
});

test("A01: no --export writes no bundle; a scratch root never stamps telemetry or the ledger", async () => {
  const { root, mPath } = setup();
  const before = readFileSync(mPath, "utf8");
  const events = [];
  const ledger = [];
  const deps = {
    telemetry: (kind, data) => events.push({ kind, ...data }),
    scopeState: {
      loadState: () => ({ stage: "gdd" }),
      setEconomyVerdict: (s, v) => ({ ...s, economyModel: { lastVerdict: v } }),
      saveState: (s) => ledger.push(s),
    },
  };
  const r = await runReview({ root, deps, projectRoot: makeTempDir("econ-project-") });
  assert.equal(r.status, "ok");
  assert.equal(r.verdict.verdict, "solvent");
  assert.deepEqual(r.written, []);
  assert.ok(!nodeFs.existsSync(join(root, ECONOMY_CSV_DIR)), "no bundle without --export");
  assert.equal(readFileSync(mPath, "utf8"), before);
  assert.deepEqual(events, [], "scratch root: no telemetry row");
  assert.deepEqual(ledger, [], "scratch root: no ledger stamp");
  assert.ok(r.messages.some((m) => m.includes("--export")));
  // The same run AT the project root stamps (still without exporting).
  const r2 = await runReview({ root, deps, projectRoot: root });
  assert.deepEqual(r2.written, []);
  assert.equal(ledger.length, 1);
  // A what-if --model at the project root is not the project's model: no stamp.
  const whatIf = join(makeTempDir("econ-whatif-"), "model.json");
  writeFileSync(whatIf, before);
  await runReview({ root, deps, projectRoot: root, modelPath: whatIf });
  assert.equal(ledger.length, 1, "a what-if --model never stamps the ledger");
  rmSync(root, { recursive: true, force: true });
});
