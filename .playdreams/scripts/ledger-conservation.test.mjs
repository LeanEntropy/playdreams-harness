import assert from "node:assert/strict";
import { test } from "node:test";
import { addPending, heldEvents } from "./ledger-pending.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { reservationShares, spendByModel } from "./model-budget.mjs";
import { reserve } from "./sprite-studio-budget.mjs";
import { readJson, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";

const mixed = {
  op: "batch",
  kind: "reserved",
  usd: 10,
  items: ["a", "b"],
  models: ["m1", "m2"],
  itemUsd: [1, 9],
};

for (const [item, remaining, byModel] of [
  ["a", 9, { m2: 9 }],
  ["b", 1, { m1: 1 }],
]) {
  test(`releasing ${item} leaves $${remaining} against both caps`, () => {
    const events = [mixed, { op: mixed.op, kind: "released", item }];
    assert.equal(replayLedger(events).reservedUsd, remaining);
    assert.deepEqual(spendByModel(events), byModel);
  });
}

const sum = (values) => values.reduce((a, b) => a + b, 0);
function close(actual, expected, context) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${context}: ${actual} != ${expected}`);
}

test("200 seeded ledgers conserve shares and agree on unresolved exposure", () => {
  let seed = 20261216;
  const pick = (n) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const price = () => (1 + pick(1000)) / 100;

  for (let run = 0; run < 200; run++) {
    const events = [];
    const paid = {};
    let reserved = 0;
    let unknown = 0;
    const batches = 1 + pick(4);
    for (let batch = 0; batch < batches; batch++) {
      const op = `op_${batch}`;
      const items = Array.from({ length: 1 + pick(4) }, (_, i) => `item_${i}`);
      const models = items.map(() => `m${pick(3)}`);
      const prices = items.map(price);
      const usd = sum(prices);
      const event = { kind: "reserved", op, items, models, usd };
      if (pick(3)) event.itemUsd = prices;
      events.push(event);
      const shares = reservationShares(event);
      assert.equal(shares.length, items.length);
      close(sum(shares), usd, `ledger ${run} ${op} shares`);
      if (!event.itemUsd)
        assert.deepEqual(
          shares,
          items.map(() => usd / items.length),
        );

      items.forEach((item, i) => {
        const share = event.itemUsd ? prices[i] : usd / items.length;
        const kind = ["charged", "released", "adjusted", "submitted", "reserved"][pick(5)];
        if (kind === "reserved") {
          reserved += share;
        } else if (kind === "submitted") {
          events.push({ op, kind, items: [item] });
          unknown += share;
        } else if (kind === "released") {
          events.push({ op, kind, item });
        } else {
          const amount = price();
          events.push({ op, kind, item, usd: amount });
          paid[models[i]] = (paid[models[i]] ?? 0) + amount;
        }
      });
    }
    const { reservedUsd, unknownUsd } = replayLedger(events);
    // Model totals include actual charges and adjustments. Isolate only their outstanding holds.
    const holds = Object.entries(spendByModel(events)).map(([m, total]) => total - (paid[m] ?? 0));
    close(reservedUsd + unknownUsd, sum(holds), `ledger ${run} unresolved`);
    close(reservedUsd, reserved, `ledger ${run} reserved`);
    close(unknownUsd, unknown, `ledger ${run} unknown`);
  }
});

test("both caps scale relative prices to the reservation total", () => {
  const event = { ...mixed, itemUsd: [1, 3] };
  assert.deepEqual(reservationShares(event), [2.5, 7.5]);
  assert.deepEqual(spendByModel([event]), { m1: 2.5, m2: 7.5 });
  assert.deepEqual(
    replayLedger([event]).unresolved.map((r) => r.usd),
    [2.5, 7.5],
  );
});

const stamp = "2026-12-16T15:00:00.000Z";

function pending(fields) {
  const root = makeTempDir("ledger-hold-");
  const p = paths(root);
  addPending(root, "claim", { usd: 10, t: stamp, ...fields });
  writeJsonAtomic(p.idemFile("claim"), { status: "pending" }, p.tmp);
  return heldEvents(root);
}

test("a pending batch holds each model's price before the reservation lands", () => {
  const events = pending({ models: mixed.models, itemUsd: mixed.itemUsd });
  assert.deepEqual(spendByModel(events), { m1: 1, m2: 9 });
  assert.deepEqual(events[0].items, ["claim#0", "claim#1"]);
  assert.equal(replayLedger(events).reservedUsd, 10);
});

for (const itemUsd of [undefined, [1]]) {
  test(`reserve persists two model shares with itemUsd=${JSON.stringify(itemUsd)}`, () => {
    const root = makeTempDir("ledger-reserve-");
    reserve(root, {
      operationId: mixed.op,
      idempotencyKey: "batch",
      count: 2,
      worstCaseUsd: 10,
      caps: { perRunUsd: 10, perDayUsd: 10 },
      approved: true,
      now: () => stamp,
      runStartedAt: stamp,
      models: mixed.models,
      itemUsd,
      allocate: () => mixed.items,
    });
    const [event] = readEvents(root);
    const record = readJson(paths(root).idemFile("batch"));
    for (const row of [record, event]) {
      assert.deepEqual(row.models, mixed.models);
      assert.deepEqual(row.itemUsd, [5, 5]);
      assert.equal(sum(row.itemUsd), event.usd);
    }
  });
}

for (const itemUsd of [undefined, [1], ["x", 9]]) {
  test(`pending models split the full hold evenly with itemUsd=${JSON.stringify(itemUsd)}`, () => {
    const events = pending({ models: mixed.models, itemUsd });
    assert.deepEqual(spendByModel(events), { m1: 5, m2: 5 });
    assert.equal(replayLedger(events).reservedUsd, 10);
  });
}

test("a pending claim without models stays one unattributed hold", () => {
  const events = pending({ itemUsd: mixed.itemUsd });
  assert.deepEqual(events[0].items, ["claim"]);
  assert.deepEqual(spendByModel(events), {});
  assert.equal(replayLedger(events).reservedUsd, 10);
});
