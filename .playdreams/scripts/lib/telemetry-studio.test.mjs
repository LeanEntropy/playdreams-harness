import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { summarizeCost } from "../cost-ledger.mjs";
import { appendEvent, readEvents, replayLedger } from "../sprite-studio-ledger.mjs";
import { storeRoot } from "../sprite-studio-paths.mjs";
import { collectEntries } from "../telemetry-sync.mjs";
import { payloadOf } from "./telemetry-chunks.mjs";
import { renderCost, studioCostRows } from "./telemetry-studio.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PID = "11111111-2222-4333-8444-555555555555";

// One failed Wan take (charged at the reserved bound) + one image op with two items (one charged,
// one released by the provider), with the job records the charges settle.
function studio() {
  const root = makeTempDir("pd-studio-cost-");
  const store = storeRoot(root);
  const take = join(store, "hero", "actions", "walk", "takes", "t-001");
  mkdirSync(take, { recursive: true });
  writeFileSync(
    join(take, "take.json"),
    JSON.stringify({
      itemId: "t-001",
      kind: "take",
      operationId: "op-take",
      jobState: "failed",
      request: { modelId: "wan-2.2-i2v" },
      provenanceMeta: { providerId: "runcomfy", modelId: "wan-2.2-i2v" },
    }),
  );
  mkdirSync(join(store, "jobs"), { recursive: true });
  for (const [id, state] of [
    ["img-001", "succeeded"],
    ["img-002", "failed"],
  ])
    writeFileSync(
      join(store, "jobs", `${id}.json`),
      JSON.stringify({
        itemId: id,
        kind: "image",
        operationId: "op-img",
        jobState: state,
        request: { backend: "openai", model: "gpt-image-1" },
      }),
    );
  const ev = (e) => appendEvent(store, e);
  ev({ op: "op-take", kind: "reserved", usd: 0.6, items: ["t-001"] });
  ev({ op: "op-take", kind: "submitted", items: ["t-001"] });
  ev({ op: "op-take", kind: "charged", usd: 0.6, item: "t-001" });
  ev({ op: "op-img", kind: "reserved", usd: 0.2, items: ["img-001", "img-002"] });
  ev({ op: "op-img", kind: "charged", usd: 0.1, item: "img-001" });
  ev({ op: "op-img", kind: "released", usd: 0.1, item: "img-002" });
  return { root, store, ev };
}

test("a failed charged take is costed, keyed by provider + operationId, with its model", () => {
  const { root } = studio();
  const rows = studioCostRows(root);
  assert.equal(rows.length, 2);
  const take = rows.find((r) => r.operation === "video");
  assert.equal(take.chargeId, "runcomfy:op-take:t-001");
  assert.equal(take.model, "wan-2.2-i2v");
  assert.equal(take.outcome, "fail");
  assert.equal(take.actualCostUsd, 0.6);
  assert.equal(rows.find((r) => r.operation === "image").provider, "openai");
});

test("the report total equals the studio ledger's charged total", () => {
  const { root, store } = studio();
  const { chargedUsd } = replayLedger(readEvents(store));
  assert.equal(summarizeCost(studioCostRows(root)).totalUsd, chargedUsd);
  assert.match(renderCost([], studioCostRows(root)), /\$0\.70/);
});

test("a terminal job revisited twice by crash recovery is costed once", () => {
  const { root, ev } = studio();
  ev({ op: "op-take", kind: "charged", usd: 0.6, item: "t-001" }); // the duplicate settlement
  const rows = studioCostRows(root);
  assert.equal(rows.length, 3);
  assert.equal(summarizeCost(rows).totalUsd.toFixed(2), "0.70");
  const { entries } = collectEntries(root, { projectId: PID, only: "studio" });
  const ids = entries.map((e) => e.rec.eventId);
  assert.equal(
    new Set(ids).size,
    2,
    "the duplicate shares its eventId, so the collector keeps one",
  );
});

test("sync: the studio stream ships only charges, in the costs payload, with stable ids", () => {
  const { root } = studio();
  const a = collectEntries(root, { projectId: PID, only: "studio" });
  assert.equal(a.entries.length, 2);
  const payload = payloadOf({ project: "x" }, a.entries);
  assert.equal(payload.costs.length, 2);
  assert.equal("studio" in payload, false);
  assert.equal(payload.costs[0].model, "wan-2.2-i2v");
  const b = collectEntries(root, { projectId: PID, only: "studio", rewind: true });
  assert.deepEqual(
    b.entries.map((e) => e.rec.eventId),
    a.entries.map((e) => e.rec.eventId),
  );
});

test("a charge whose job record is missing reports unknown, never a guessed provider", () => {
  const root = makeTempDir("pd-studio-orphan-");
  const store = storeRoot(root);
  mkdirSync(store, { recursive: true });
  appendEvent(store, { op: "op-x", kind: "reserved", usd: 1, items: ["t-009"] });
  appendEvent(store, { op: "op-x", kind: "charged", usd: 1, item: "t-009" });
  const [row] = studioCostRows(root);
  assert.equal(row.provider, "unknown");
  assert.equal(row.model, "unknown");
  assert.equal(row.outcome, "other");
});
