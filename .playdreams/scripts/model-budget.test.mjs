// Per-model monthly budgets: every model starts at $3 with no config, reserve() refuses a job that
// would pass its model's cap BEFORE anything is allocated or spent (BUDGET_EXCEEDED names the
// model), a Settings save persists the cap under costLedger.perModelMonthlyUsd and audits it, the
// budget-request flow can raise one, and budget-guard denies an agent's raise.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../hooks/budget-guard.mjs";
import { parseArgs } from "./budget.mjs";
import { applyRequest, createRequest, readAudit } from "./budget-requests.mjs";
import { describeModelBudgets, raisedKeys, rawOf, writeCostLedger } from "./budget-settings.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { itemShares, modelLimitKey, spendByModel } from "./model-budget.mjs";
import { catalogueModels } from "./model-budget-catalogue.mjs";
import { reserve, spendCaps } from "./sprite-studio-budget.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

const FLARE = "gpt-image-2.5-flare";
const NOW = "2026-11-18T10:00:00.000Z";
function project(costLedger) {
  const root = makeTempDir("model-budget-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const cfg = costLedger ? { mode: "cli", costLedger } : { mode: "cli" };
  writeFileSync(join(root, ".playdreams", "config.json"), `${JSON.stringify(cfg, null, 2)}\n`);
  mkdirSync(join(storeRoot(root), "ledger", "idem"), { recursive: true });
  mkdirSync(join(storeRoot(root), "tmp"), { recursive: true });
  return root;
}
const configOf = (root) =>
  JSON.parse(readFileSync(join(root, ".playdreams", "config.json"), "utf8"));
let n = 0;
function job(root, { usd, models, count = 1, itemUsd, caps = spendCaps(root, {}) }) {
  n += 1;
  let allocated = false;
  const call = () =>
    reserve(storeRoot(root), {
      operationId: `op_${n}`,
      idempotencyKey: `k${String(n).padStart(8, "0")}`,
      count,
      worstCaseUsd: usd,
      caps: { ...caps, perRunUsd: 100, perDayUsd: 100, perMonthUsd: 100 },
      approved: true,
      runStartedAt: NOW,
      now: () => NOW,
      models,
      itemUsd,
      allocate: () => {
        allocated = true;
        return Array.from({ length: count }, (_, i) => `i-${String(n * 10 + i).padStart(3, "0")}`);
      },
    });
  return { call, allocated: () => allocated };
}

test("no per-model config: every model's monthly budget is $3, and an over-cap job is refused before spend", () => {
  const root = project({ perRunUsd: 5 });
  const ok = job(root, { usd: 2, models: FLARE });
  assert.deepEqual(ok.call().items.length, 1);
  const over = job(root, { usd: 1.5, models: FLARE });
  assert.throws(over.call, (e) => {
    assert.equal(e.code, "BUDGET_EXCEEDED");
    assert.equal(e.model, FLARE);
    assert.match(e.message, new RegExp(`model "${FLARE}" \\(\\$3\\)`));
    return true;
  });
  assert.equal(over.allocated(), false, "nothing allocated");
  const reserved = readEvents(storeRoot(root)).filter((e) => e.kind === "reserved");
  assert.equal(reserved.length, 1, "nothing reserved for the refused job");
  assert.deepEqual(reserved[0].models, [FLARE]);
  // Another model has its own $3.
  assert.equal(job(root, { usd: 2.5, models: "gemini-3-pro-image" }).call().items.length, 1);
  // Exactly at the cap is allowed (2 + 1 = 3).
  assert.equal(job(root, { usd: 1, models: FLARE }).call().items.length, 1);
});

test("a config cap applies; a mixed batch charges each model its own share", () => {
  const root = project({ perModelMonthlyUsd: { [FLARE]: 5 } });
  assert.equal(job(root, { usd: 4.5, models: FLARE }).call().items.length, 1);
  const mixed = job(root, {
    usd: 2,
    count: 2,
    models: [FLARE, "gpt-image-2"],
    itemUsd: [0.6, 1.4],
  });
  assert.throws(mixed.call, (e) => e.model === FLARE, "flare: 4.5 + 0.6 > 5");
  assert.deepEqual(itemShares(2, [0.6, 1.4], 2), [0.6, 1.4]);
  assert.deepEqual(itemShares(2, [0.6, null], 2), [1, 1], "an unknown item price: even shares");
});

test("spend per model replays the ledger: a release frees the share, a charge counts", () => {
  const events = [
    { op: "a", kind: "reserved", usd: 2, items: ["x", "y"], models: ["m1", "m2"] },
    { op: "a", kind: "charged", item: "x", usd: 0.4 },
    { op: "a", kind: "released", item: "y" },
    { op: "b", kind: "reserved", usd: 1, items: ["z"], models: ["m1"] },
    { op: "c", kind: "reserved", usd: 9, items: ["w"] },
  ];
  assert.deepEqual(spendByModel(events), { m1: 1.4 });
});

test("the cap is written under the per-model block, every other key kept; never off, capped", () => {
  const root = project();
  const key = modelLimitKey(FLARE);
  const rows = describeModelBudgets(root, {}, catalogueModels(), new Date(NOW));
  const row = rows.find((r) => r.model === FLARE);
  assert.equal(row.configured, 3, "prefilled with $3");
  assert.equal(row.source, "default");
  assert.ok(
    rows.some((r) => r.kind === "video"),
    "video models are listed too",
  );
  writeCostLedger(root, { [key]: 2.5 }, { expect: { [key]: row.config } });
  assert.deepEqual(configOf(root).costLedger, { perModelMonthlyUsd: { [FLARE]: 2.5 } });
  assert.equal(configOf(root).mode, "cli", "every other key is kept");
  assert.deepEqual(rawOf(configOf(root).costLedger, key), { present: true, value: 2.5 });
  const after = describeModelBudgets(root, {}, catalogueModels(), new Date(NOW));
  assert.equal(after.find((r) => r.model === FLARE).source, "config");
  assert.throws(() => writeCostLedger(root, { [key]: null }), /cannot be turned off/);
  assert.throws(() => writeCostLedger(root, { [key]: 5000 }), /at most \$1000/);
  assert.deepEqual(raisedKeys({}, { perModelMonthlyUsd: { [FLARE]: 4 } }), [key]);
  assert.deepEqual(
    raisedKeys({ perModelMonthlyUsd: { [FLARE]: 1 } }, {}),
    [key],
    "removed: back to $3",
  );
  assert.deepEqual(raisedKeys({}, { perModelMonthlyUsd: { [FLARE]: 2 } }), [key], "first budget");
});

test("a budget request raises a model's cap only when the human applies it, and it is audited", () => {
  const root = project();
  const p = parseArgs(["request", "--model", `${FLARE}=8`, "--reason", "hero sheet"]);
  assert.deepEqual(p.changes, { [modelLimitKey(FLARE)]: 8 });
  assert.match(parseArgs(["request", "--model", "nope"]).error, /<model id>=<usd>/);
  const r = createRequest(root, { changes: p.changes, reason: p.reason, requester: "agent:jen" });
  assert.equal(configOf(root).costLedger, undefined, "nothing written by the request");
  applyRequest(root, r.id, { actor: "github:octo-cat", route: "studio-card" });
  assert.deepEqual(configOf(root).costLedger.perModelMonthlyUsd, { [FLARE]: 8 });
  const [a] = readAudit(root);
  assert.deepEqual([a.key, a.from, a.fromDefault, a.to], [modelLimitKey(FLARE), null, true, 8]);
});

test("budget-guard denies an agent's raise of a model's cap and lets a lower or the request through", () => {
  const root = project({ perModelMonthlyUsd: { [FLARE]: 2 } });
  const file = join(root, ".playdreams", "config.json");
  const text = readFileSync(file, "utf8");
  const edit = (from, to) =>
    decide({
      tool_name: "Edit",
      cwd: root,
      tool_input: { file_path: file, old_string: from, new_string: to },
    });
  const up = edit(`"${FLARE}": 2`, `"${FLARE}": 9`);
  assert.equal(up.block, true);
  assert.match(up.reason, /perModelMonthlyUsd\.gpt-image-2\.5-flare/);
  assert.match(up.reason, /--model <model id>=<usd>/);
  assert.equal(edit(`"${FLARE}": 2`, `"${FLARE}": 1`).block, false, "a lower passes");
  assert.equal(
    edit(`"${FLARE}": 2`, `"${FLARE}": 2, "veo-3.1-fast-generate-preview": 30`).block,
    true,
  );
  const write = decide({
    tool_name: "Write",
    cwd: root,
    tool_input: { file_path: file, content: text.replace(/"perModelMonthlyUsd"[^}]*\},?/, "") },
  });
  assert.equal(write.block, true, "dropping a lowered entry restores $3: a raise");
  const ask = `node .playdreams/scripts/budget.mjs request --model ${FLARE}=9 --reason "x"`;
  assert.equal(decide({ tool_name: "Bash", cwd: root, tool_input: { command: ask } }).block, false);
});
