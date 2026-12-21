// Planner, sets, replay records, coverage, auto flags, blind pack and ingest. No browser, no game.
import assert from "node:assert/strict";
import { test } from "node:test";
import { combineFlags, farStipple, flatShare, frameFlags } from "./flags.mjs";
import {
  buildSets,
  hourFor,
  mulberry32,
  planningHash,
  planShot,
  totalSlots,
  validateStrata,
} from "./plan.mjs";
import { addFlat, addStipple, addSun, landscape } from "./png-testkit.mjs";
import {
  buildCoverage,
  coverageMarkdown,
  ingestScores,
  makeBlindPack,
  makeRecord,
  missingRecordKeys,
  poseDiff,
} from "./record.mjs";

const cfg = {
  strata: [
    { id: "vehicle", slots: 4, camera: { yaw: [-3, 3], pitch: [0.05, 0.4], distance: [7, 21] } },
    { id: "ashore", slots: 2, maxAttempts: 64, camera: { pitch: 0.2, distance: 10 } },
    { id: "photo", slots: 1, hours: [7, 17] },
  ],
  time: { dayStart: 6, dayHours: 12, nightShare: 0.25, shuffle: 7 },
  attempts: 32,
  sets: { fixed: [101, 205, 307], heldout: { count: 7 } },
};

test("planning is deterministic and the seed suffix picks the stratum", () => {
  const a = planShot(1205, cfg);
  assert.deepEqual(a, planShot(1205, cfg));
  assert.equal(a.stratum, "ashore");
  assert.equal(planShot(1201, cfg).stratum, "vehicle");
  assert.equal(planShot(1207, cfg).stratum, "photo");
  assert.equal(a.candidates.length, 64);
  assert.equal(planShot(1201, cfg).candidates.length, 32);
  assert.notDeepEqual(planShot(1201, cfg).candidates[0], planShot(2201, cfg).candidates[0]);
  assert.throws(() => planShot(1208, cfg), /01\.\.07/);
  assert.throws(() => planShot(1200, cfg));
  assert.equal(totalSlots(cfg), 7);
});

test("candidates are an ordered, extendable sequence (the first 32 do not change when maxAttempts grows)", () => {
  const big = {
    ...cfg,
    strata: cfg.strata.map((s) => (s.id === "vehicle" ? { ...s, maxAttempts: 128 } : s)),
  };
  assert.deepEqual(planShot(3302, big).candidates.slice(0, 32), planShot(3302, cfg).candidates);
});

test("time strata follow the day cycle: about nightShare of shots at night", () => {
  let night = 0;
  const N = 4000;
  const r = mulberry32(9);
  for (let i = 0; i < N; i++) {
    const h = hourFor(i * 100 + (i % 7) + 1, i % 7, 7, cfg.time, r);
    if (h >= 18 || h < 6) night++;
  }
  assert.ok(Math.abs(night / N - 0.25) < 0.04, `night share ${night / N}`);
  const photo = planShot(4407, cfg);
  assert.ok(photo.hour >= 7 && photo.hour <= 17);
  assert.equal(planShot(4401, { ...cfg, time: null }).hour, null);
});

test("fixed and held-out sets are disjoint, held-out covers every stratum and is reproducible from its nonce", () => {
  const s = buildSets(cfg, { nonce: 42 });
  assert.deepEqual(s.fixed, [101, 205, 307]);
  assert.equal(s.heldout.length, 7);
  assert.equal(s.heldout.filter((x) => s.fixed.includes(x)).length, 0);
  assert.deepEqual(
    new Set(s.heldout.map((x) => planShot(x, cfg).stratum)),
    new Set(["vehicle", "ashore", "photo"]),
  );
  assert.deepEqual(buildSets(cfg, { nonce: 42 }).heldout, s.heldout);
  assert.notDeepEqual(buildSets(cfg, { nonce: 43 }).heldout, s.heldout);
  assert.throws(() => buildSets({ ...cfg, sets: { fixed: [199] } }));
});

test("strata validation", () => {
  assert.deepEqual(validateStrata(cfg), []);
  assert.ok(
    validateStrata({
      strata: [
        { id: "a", slots: 60 },
        { id: "b", slots: 40 },
      ],
    }).some((e) => /at most 99/.test(e)),
  );
  assert.ok(
    validateStrata({ strata: [{ id: "a" }, { id: "a" }] }).some((e) => /duplicate/.test(e)),
  );
});

test("a replay record carries build, place, initial state, seed, resolved pose, attempt index and rejections", () => {
  const shot = planShot(1205, cfg);
  const run = {
    runId: "r",
    nonce: 1,
    configHash: planningHash(cfg),
    url: "u",
    build: "b",
    adapter: "NVIDIA",
  };
  const rec = makeRecord({
    shot,
    set: "fixed",
    attempt: shot.candidates[3],
    rejected: [{ attempt: 0, reason: "clearance" }],
    pose: { x: 1, s: 2 },
    run,
    place: { id: "p" },
    initialStateHash: "abc",
    image: "frames/1205.png",
  });
  assert.deepEqual(missingRecordKeys(rec), []);
  assert.equal(rec.attempt, 3);
  assert.deepEqual(missingRecordKeys({ ...rec, run: { runId: "r" } }).sort(), [
    "run.adapter",
    "run.build",
    "run.configHash",
    "run.url",
  ]);
  assert.deepEqual(poseDiff({ x: 1, s: 2 }, { x: 1.0004, s: 2 }), []);
  assert.equal(poseDiff({ x: 1, s: 2 }, { x: 1.5, s: 2 }).length, 1);
  assert.notEqual(planningHash(cfg), planningHash({ ...cfg, attempts: 16 }));
});

test("coverage reports per stratum, rejected candidates by reason and uncovered strata", () => {
  const planned = [planShot(101, cfg), planShot(205, cfg), planShot(307, cfg)];
  const records = [{ stratum: "vehicle", set: "fixed", attempt: 0, hour: 9, rejected: [] }];
  const failures = [
    {
      stratum: "ashore",
      rejected: [{ reason: "no-landing" }, { reason: "no-landing" }, { reason: "clearance" }],
    },
  ];
  const cov = buildCoverage({ planned, records, failures });
  assert.equal(cov.strata.ashore.noValidPose, 1);
  assert.equal(cov.strata.ashore.rejectReasons["no-landing"], 2);
  assert.deepEqual(cov.uncovered.sort(), ["ashore", "photo"]);
  assert.equal(cov.strata.vehicle.hours.day, 1);
  assert.match(coverageMarkdown(cov), /Uncovered strata/);
});

test("Eval B: a white stippled far band is auto-flagged; a clean frame and a sun disk are not", () => {
  const w = 480;
  const h = 270;
  const clean = landscape(w, h, 3);
  assert.deepEqual(farStipple(clean, w, h), []);
  assert.deepEqual(farStipple(addSun(landscape(w, h, 4), w, 240, 50, 30), w, h), []);
  const st = addStipple(landscape(w, h, 5), w, [100, 20, 300, 100]);
  const boxes = farStipple(st, w, h);
  assert.equal(boxes.length, 1);
  const [x0, y0, x1, y1] = boxes[0];
  assert.ok(x0 <= 125 && x1 >= 275 && y0 <= 45 && y1 >= 75, `box ${boxes[0]}`);
  assert.equal(frameFlags(st, w, h).stippleFail, true);
  assert.equal(frameFlags(clean, w, h).stippleFail, false);
});

test("flat-tile share flags bare ground past the project cutoff", () => {
  const w = 320;
  const h = 192;
  assert.ok(flatShare(landscape(w, h, 6), w, h) < 0.05);
  const bare = addFlat(landscape(w, h, 7), w, [0, 64, 320, 192]);
  const f = frameFlags(bare, w, h, { flatShareMax: 0.25 });
  assert.ok(f.flat > 0.6);
  assert.equal(f.flatFail, true);
  assert.equal(
    frameFlags(bare, w, h, { flatShareMax: 0.9 }).flatFail,
    false,
    "the cutoff is project config",
  );
  assert.deepEqual(
    combineFlags({ flatFail: false, stippleFail: false }, { farTrees: { flag: true } }).reasons,
    ["probe farTrees"],
  );
});

test("the blind pack leaks nothing but opaque ids; the key unblinds; anchors are mixed in", () => {
  const records = [101, 205, 1307].map((seed, i) => ({
    id: String(seed),
    seed,
    set: i < 2 ? "fixed" : "heldout",
    stratum: "vehicle",
    image: `/x/frames/${seed}.png`,
  }));
  const p = makeBlindPack({
    records,
    anchors: [{ image: "/cal/good.png", expected: 8.5 }],
    nonce: "n1",
  });
  assert.equal(p.entries.length, 4);
  for (const e of p.entries) {
    assert.match(e.opaque, /^[0-9a-f]{10}$/);
    for (const r of records) assert.ok(!e.opaque.includes(r.id));
  }
  assert.equal(Object.values(p.key).filter((k) => k.kind === "anchor").length, 1);
  assert.deepEqual(
    makeBlindPack({ records, nonce: "n1" }).key,
    makeBlindPack({ records, nonce: "n1" }).key,
  );
});

test("ingest: per-set median/min, worst N, calibration, self-score never gates, overfitting signal", () => {
  const records = [];
  for (let i = 1; i <= 6; i++) records.push({ id: `f${i}`, seed: i, set: "fixed", stratum: "s" });
  for (let i = 1; i <= 6; i++)
    records.push({ id: `h${i}`, seed: 100 + i, set: "heldout", stratum: "s" });
  const p = makeBlindPack({ records, anchors: [{ image: "a", expected: 8 }], nonce: "z" });
  const scores = {};
  for (const [o, k] of Object.entries(p.key))
    scores[o] = {
      score: k.kind === "anchor" ? 7.5 : k.set === "fixed" ? 8.5 : k.id === "h3" ? 1.8 : 5.5,
      notes: "n",
    };
  const gate = { median: 8, min: 7, overfitGap: 1.0, worstN: 5 };
  const r = ingestScores({ scores, key: p.key, gate, judge: { id: "j", kind: "subagent" } });
  assert.equal(r.calibrated, true);
  assert.equal(r.sets.fixed.median, 8.5);
  assert.equal(r.sets.heldout.min, 1.8);
  assert.equal(r.verdicts.fixed, "PASS");
  assert.equal(r.verdicts.heldout, "FAIL");
  assert.equal(r.worst[0].id, "h3");
  assert.equal(r.worst.length, 5);
  assert.ok(r.notes.some((n) => /overfitting/.test(n)));
  const self = ingestScores({ scores, key: p.key, gate, judge: { id: "builder", kind: "self" } });
  assert.equal(self.verdicts.fixed, "NOT A GATE RESULT");
  const anchorOff = { ...scores };
  for (const [o, k] of Object.entries(p.key)) if (k.kind === "anchor") anchorOff[o] = { score: 2 };
  assert.equal(ingestScores({ scores: anchorOff, key: p.key, gate }).calibrated, false);
  assert.equal(
    ingestScores({ scores: anchorOff, key: p.key, gate }).verdicts.fixed,
    "NOT A GATE RESULT",
  );
  assert.match(ingestScores({ scores, key: p.key, gate: {} }).verdicts.fixed, /REPORT-ONLY/);
});
