import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import {
  growthModelProposed,
  initState,
  setGrowthVerdict,
  stampGrowthModelProposed,
} from "./scope-state.mjs";
import { runCli } from "./scope-state-cli.mjs";

const now = () => "2026-07-24T00:00:00.000Z";

test("initState seeds an unproposed growthModel", () => {
  const s = initState({ name: "T" }, now);
  assert.deepEqual(s.growthModel, {
    proposed: false,
    proposedAt: null,
    lastVerdict: null,
    registryPage: null,
  });
  assert.equal(growthModelProposed(s), false);
});

test("stampGrowthModelProposed flips the one-shot and records the page", () => {
  const s = stampGrowthModelProposed(
    initState({ name: "T" }, now),
    { registryPage: "growth-positioning" },
    now,
  );
  assert.equal(growthModelProposed(s), true);
  assert.equal(s.growthModel.registryPage, "growth-positioning");
});

test("setGrowthVerdict refreshes lastVerdict with a timestamp", () => {
  const s = setGrowthVerdict(
    initState({ name: "T" }, now),
    { verdict: "marginal", roas: 0.94, evaluationDay: 7 },
    now,
  );
  assert.equal(s.growthModel.lastVerdict.verdict, "marginal");
  assert.equal(s.growthModel.lastVerdict.roas, 0.94);
  assert.equal(s.growthModel.lastVerdict.recordedAt, now());
});

test("growthModel absent (old ledger) reads as not proposed", () => {
  assert.equal(growthModelProposed({}), false);
});

test("stamp-growth-model CLI flips the one-shot and records the page", async () => {
  const root = makeTempDir("growth-cli-");
  const p = join(root, SCOPE_STATE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(initState({ name: "T" }, now)));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await runCli(["stamp-growth-model", "--registry-page", "growth-positioning"]);
  } finally {
    process.chdir(cwd);
  }
  const s = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(s.growthModel.proposed, true);
  assert.equal(s.growthModel.registryPage, "growth-positioning");
  rmSync(root, { recursive: true, force: true });
});
