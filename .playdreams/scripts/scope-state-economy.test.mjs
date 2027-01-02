import assert from "node:assert/strict";
import { test } from "node:test";
import {
  economyModelProposed,
  initState,
  setEconomyVerdict,
  stampEconomyModelProposed,
} from "./scope-state.mjs";
import { statusReport, summarizeState } from "./scope-state-report.mjs";

const NOW = () => "2026-07-11T00:00:00.000Z";

test("initState carries the economyModel one-shot field", () => {
  const s = initState({ name: "T" }, NOW);
  assert.deepEqual(s.economyModel, {
    proposed: false,
    proposedAt: null,
    lastVerdict: null,
    registryPage: null,
  });
  assert.equal(economyModelProposed(s), false);
});

test("stampEconomyModelProposed flips the one-shot and records the registry page", () => {
  const s = stampEconomyModelProposed(
    initState({ name: "T" }, NOW),
    { registryPage: "design-economy" },
    NOW,
  );
  assert.equal(economyModelProposed(s), true);
  assert.equal(s.economyModel.proposedAt, NOW());
  assert.equal(s.economyModel.registryPage, "design-economy");
});

test("pre-economy ledgers read as not-proposed and stamp cleanly", () => {
  const legacy = initState({ name: "T" }, NOW);
  delete legacy.economyModel;
  assert.equal(economyModelProposed(legacy), false);
  const s = stampEconomyModelProposed(legacy, {}, NOW);
  assert.equal(s.economyModel.proposed, true);
  assert.equal(s.economyModel.lastVerdict, null);
});

test("setEconomyVerdict records the last verdict without touching the one-shot", () => {
  let s = stampEconomyModelProposed(
    initState({ name: "T" }, NOW),
    { registryPage: "design-economy" },
    NOW,
  );
  s = setEconomyVerdict(s, { verdict: "grind-wall", segment: "f2p", day: 9 }, NOW);
  assert.deepEqual(s.economyModel.lastVerdict, {
    verdict: "grind-wall",
    segment: "f2p",
    day: 9,
    recordedAt: NOW(),
  });
  assert.equal(s.economyModel.proposed, true);
});

test("statusReport: 'economy: not modeled' -> verdict line with segment/day + review page", () => {
  const base = initState({ name: "T" }, NOW);
  assert.ok(statusReport(base).includes("economy: not modeled"));
  let s = stampEconomyModelProposed(base, { registryPage: "design-economy" }, NOW);
  assert.ok(statusReport(s).includes("economy: proposed — review at design-economy"));
  s = setEconomyVerdict(s, { verdict: "grind-wall", segment: "f2p", day: 9 }, NOW);
  assert.ok(statusReport(s).includes("economy: grind-wall (f2p day 9) — review at design-economy"));
});

test("summarizeState carries the econ chip only once something exists", () => {
  const base = initState({ name: "T" }, NOW);
  assert.ok(!summarizeState(base).includes("econ="));
  const proposed = stampEconomyModelProposed(base, {}, NOW);
  assert.ok(summarizeState(proposed).includes("econ=proposed"));
  const verdicted = setEconomyVerdict(proposed, { verdict: "solvent" }, NOW);
  assert.ok(summarizeState(verdicted).includes("econ=solvent"));
});
