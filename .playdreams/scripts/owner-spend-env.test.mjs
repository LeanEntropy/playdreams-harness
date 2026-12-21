// The owner's .env sets the spend limits in BOTH directions and wins (owner request 2026-12-17);
// the process env still only tightens, and only a key the owner's .env does not set, so an agent's
// `X=1 node …` prefix can never raise a limit. Unset .env -> the config (Studio Settings) decides.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { describeLimits, describeModelBudgets } from "./budget-settings.mjs";
import { ownerEnv } from "./lib/owner-env.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { spendCaps } from "./spend-limits.mjs";

function project({ ledger = { perDayUsd: 10, perRunUsd: 2 }, env = "", envLocal = "" } = {}) {
  const root = makeTempDir("owner-spend-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const cfg = ledger === null ? { mode: "cli" } : { mode: "cli", costLedger: ledger };
  writeFileSync(join(root, ".playdreams", "config.json"), `${JSON.stringify(cfg, null, 2)}\n`);
  if (env) writeFileSync(join(root, ".env"), env);
  if (envLocal) writeFileSync(join(root, ".env.local"), envLocal);
  return root;
}

test("env RAISE: the owner's .env sets a limit above the config, and it wins", () => {
  const root = project({
    env: "SPRITE_STUDIO_MAX_USD_PER_DAY=40\nSPRITE_STUDIO_MAX_USD_PER_RUN=9\n",
  });
  const caps = spendCaps(root, {});
  assert.equal(caps.perDayUsd, 40);
  assert.equal(caps.perRunUsd, 9);
});

test("env LOWER: the owner's .env sets a limit below the config, and it wins", () => {
  const root = project({ env: "SPRITE_STUDIO_MAX_USD_PER_DAY=3\n" });
  assert.equal(spendCaps(root, {}).perDayUsd, 3);
});

test("unset .env: the config value is in effect; the process env only tightens", () => {
  const root = project();
  assert.equal(spendCaps(root, {}).perDayUsd, 10);
  assert.equal(spendCaps(root, { SPRITE_STUDIO_MAX_USD_PER_DAY: "4" }).perDayUsd, 4);
  // An agent's own `VAR=… node …` prefix never raises: no .env, so min(config, process).
  assert.equal(spendCaps(root, { SPRITE_STUDIO_MAX_USD_PER_DAY: "900" }).perDayUsd, 10);
});

test("a key the owner's .env sets ignores the process env both ways", () => {
  const root = project({ env: "SPRITE_STUDIO_MAX_USD_PER_DAY=40\n" });
  assert.equal(spendCaps(root, { SPRITE_STUDIO_MAX_USD_PER_DAY: "900" }).perDayUsd, 40);
  assert.equal(spendCaps(root, { SPRITE_STUDIO_MAX_USD_PER_DAY: "1" }).perDayUsd, 40);
});

test("the OS environment alone is not the owner's .env: ownerEnv reads the files only", () => {
  const root = project({ envLocal: "JEN_MONTHLY_BUDGET_USD=off\n" });
  const found = ownerEnv(root, ["JEN_MONTHLY_BUDGET_USD", "SPRITE_STUDIO_MAX_USD_PER_DAY"]);
  assert.deepEqual(found, { JEN_MONTHLY_BUDGET_USD: { value: "off", file: ".env.local" } });
});

test(".env with a budget enables paid generation even with no costLedger; off turns a limit off", () => {
  const root = project({
    ledger: null,
    env: "SPRITE_STUDIO_MAX_USD_PER_DAY=12\nJEN_MONTHLY_BUDGET_USD=off\n",
  });
  const caps = spendCaps(root, {});
  assert.equal(caps.configError, undefined);
  assert.equal(caps.perDayUsd, 12);
  assert.equal(caps.perMonthUsd, undefined, "monthly off");
  assert.equal(caps.dailyPreapproval, true, "an owner-set daily limit is their pre-approval");
  assert.equal(spendCaps(project({ ledger: null }), {}).configCode, "BUDGET_NOT_SET");
});

test("a bad .env value is ignored with a warning; the config stays in effect", () => {
  const root = project({
    env: "SPRITE_STUDIO_MAX_USD_PER_RUN=off\nSPRITE_STUDIO_MAX_USD_PER_DAY=lots\n",
  });
  const caps = spendCaps(root, {});
  assert.equal(caps.perRunUsd, 2);
  assert.equal(caps.perDayUsd, 10);
  const rows = Object.fromEntries(describeLimits(root, {}).map((r) => [r.key, r]));
  assert.match(rows.perRunUsd.warning, /cannot be off/);
  assert.match(rows.perDayUsd.warning, /not dollars/);
  assert.equal(rows.perDayUsd.envOverride, false);
});

test("describeLimits: source env + envOverride for an owner .env value, read-only on the page", () => {
  const root = project({ env: "SPRITE_STUDIO_MAX_USD_PER_DAY=40\n" });
  const rows = Object.fromEntries(
    describeLimits(root, { SPRITE_STUDIO_MAX_USD_PER_RUN: "1" }).map((r) => [r.key, r]),
  );
  assert.equal(rows.perDayUsd.source, "env");
  assert.equal(rows.perDayUsd.envOverride, true);
  assert.equal(rows.perDayUsd.envFile, ".env");
  assert.equal(rows.perDayUsd.effective, 40);
  assert.equal(rows.perDayUsd.configured, 10, "the config value is still shown");
  assert.equal(rows.perRunUsd.source, "env", "tightened by the process env");
  assert.equal(rows.perRunUsd.envOverride, false, "a process tighten keeps the control editable");
  assert.equal(rows.monthlyBudgetUsd.source, "default");
});

test("JEN_MODEL_MONTHLY_BUDGET_USD in the owner's .env sets every model's cap, both ways", () => {
  const root = project({
    ledger: { perDayUsd: 10, perModelMonthlyUsd: { "m-a": 1 } },
    env: "JEN_MODEL_MONTHLY_BUDGET_USD=20\n",
  });
  const caps = spendCaps(root, { JEN_MODEL_MONTHLY_BUDGET_USD: "0.5" }).perModelMonthUsd;
  assert.equal(caps.byModel["m-a"], 20);
  assert.equal(caps.defaultUsd, 20);
  const [row] = describeModelBudgets(root, {}, [{ id: "m-a", kind: "image", label: "A" }]);
  assert.equal(row.effective, 20);
  assert.equal(row.envOverride, true);
  assert.equal(row.source, "env");
});
