// Tests that drive generate() with a stubbed network run it inside a throwaway project that has a
// budget: the cap in generator-spend.mjs has no off switch, not even for tests.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { providerFor } from "../cost-ledger.mjs";
import { SPEND_ITEM_ENV, spendCall } from "../generator-spend.mjs";
import { reserve, spendCaps } from "../sprite-studio-budget.mjs";
import { storeRoot } from "../sprite-studio-paths.mjs";
import { initStore } from "../sprite-studio-store-core.mjs";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const ROOMY = {
  perRunUsd: 1000,
  perDayUsd: 1000,
  monthlyBudgetUsd: 1000,
};

/** A temp project with `costLedger` as its budget (null: no config at all). Returns its path. */
export function budgetProject(costLedger = ROOMY) {
  const root = makeTempDir("pd-spend-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  // The ledger is only ever created where git ignores it.
  spawnSync("git", ["init", "-q"], { cwd: root, windowsHide: true });
  writeFileSync(join(root, ".gitignore"), "**/.playdreams/var/\n");
  if (costLedger)
    writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ costLedger }));
  return root;
}

/** Move this test process into a fresh budget project; returns its path. */
export function enterBudgetProject(costLedger) {
  const root = budgetProject(costLedger);
  process.chdir(root);
  return root;
}

/**
 * Reserve `usd` for one generate() request as an approved art-gen job does, and return its
 * PD_SPEND_ITEM value. `approved: false` records no human-approved price.
 */
export function holdItem(project, usd, req, { approved = true } = {}) {
  const call = spendCall({ ...req, provider: providerFor(req.backend) });
  const store = storeRoot(project);
  initStore(store, { cwd: project });
  const operationId = `op_${randomUUID().replaceAll("-", "")}`;
  reserve(store, {
    operationId,
    idempotencyKey: operationId,
    count: 1,
    worstCaseUsd: usd,
    caps: spendCaps(project, {}),
    models: [call.model],
    calls: [[approved ? { ...call, approvedUsd: usd } : call]],
    allocate: () => ["i-001"],
  });
  return `${operationId}/i-001`;
}

/** Run `fn` as the child of a studio job holding `usd` for the request `req`. */
export async function withHeldItem(usd, req, fn) {
  process.env[SPEND_ITEM_ENV] = holdItem(process.cwd(), usd, req);
  try {
    return await fn();
  } finally {
    delete process.env[SPEND_ITEM_ENV];
  }
}
