// The sol confirmation review of 7568f062, one probe per finding: the seal covers the decision and
// its lifetime; a first reservation needs the durable record and the operation the call checked,
// and live records are never evicted; a non-object config or a bad per-model budget fails closed;
// a recovered hold is checked and recorded in one period and outstanding claims count now; a cap
// refusal on resume keeps the claim; concurrent link-cap calls never strand an id; the card ticker
// sends terminal updates for listed and removed records.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addPending } from "./ledger-pending.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { createApprovals } from "./playdreams-mcp/approvals.mjs";
import { withDurableSpend } from "./playdreams-mcp/spend-host-approvals.mjs";
import * as spend from "./spend-approvals.mjs";
import { readLedger } from "./spend-limits.mjs";
import { reserve } from "./sprite-studio-budget.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { paths, storeRoot } from "./sprite-studio-paths.mjs";

const PK = "p".repeat(64);
const OP = { name: "art_generate_image", digest: "d".repeat(64), planDigest: null };
const CAPS = { perRunUsd: 50, perDayUsd: 50 };
function repo() {
  const repoRoot = makeTempDir("spend-confirm-");
  const store = storeRoot(repoRoot);
  mkdirSync(store, { recursive: true });
  return { repoRoot, store };
}
const ask = (store, usd = 1, op = OP) =>
  spend.createSpendApproval(store, { ...op, quote: { usd, model: "gpt-image-2", count: 1 } });
const decide = (store, id, d = "approve") =>
  spend.studioDecider(store, () => PK)(id, d, { pageKey: PK });
const checked = (store, id, usd = 1) =>
  spend.checkSpendApproval(store, id, { ...OP, quoteUsd: usd });
const hold = (store, key, usd, o = {}) =>
  reserve(store, {
    operationId: `op_${key}`,
    idempotencyKey: key,
    count: 1,
    worstCaseUsd: usd,
    caps: CAPS,
    approved: true,
    runStartedAt: "2020-01-01T00:00:00.000Z",
    allocate: () => [`i-${key.slice(-6)}`],
    ...o,
  });
const fileOf = (store) => join(store, spend.SPEND_FILE);
const tamper = (store, fn) => {
  const doc = JSON.parse(readFileSync(fileOf(store), "utf8"));
  fn(doc.records);
  writeFileSync(fileOf(store), JSON.stringify(doc));
};
const crashClaim = (store, key, usd, t) => {
  addPending(store, key, { usd, t });
  const rec = {
    operationId: `op_${key}`,
    idempotencyKey: key,
    items: ["i-9"],
    reservedUsd: usd,
    at: t,
    status: "pending",
  };
  mkdirSync(join(paths(store).idemFile(key), ".."), { recursive: true });
  writeFileSync(paths(store).idemFile(key), JSON.stringify(rec));
};

test("#1 the seal covers the decision and its lifetime: a flip or an expiry edit invalidates", () => {
  const { store } = repo();
  const r = ask(store);
  decide(store, r.id, "reject");
  tamper(store, (rs) => {
    rs[0].state = "approved";
  });
  assert.equal(checked(store, r.id).code, "APPROVAL_INVALID", "rejected → approved");
  const r2 = ask(store);
  decide(store, r2.id);
  tamper(store, (rs) => {
    rs.find((x) => x.id === r2.id).expiresAt = "2999-01-01T00:00:00.000Z";
  });
  assert.equal(checked(store, r2.id).code, "APPROVAL_INVALID", "a stretched expiry");
});

test("#3 a first reservation needs the record and the checked operation; live records survive the cap", () => {
  const { store } = repo();
  const r = ask(store);
  decide(store, r.id);
  assert.throws(() => hold(store, r.id, 1), { code: "APPROVAL_MISMATCH" }, "never checked here");
  checked(store, r.id);
  writeFileSync(fileOf(store), JSON.stringify({ records: [] })); // evicted after the check
  assert.throws(() => hold(store, r.id, 1), { code: "UNKNOWN_APPROVAL" });
  const { store: s2 } = repo();
  const a = ask(s2);
  decide(s2, a.id);
  checked(s2, a.id);
  tamper(s2, (rs) => {
    rs[0].digest = "e".repeat(64); // a different operation under the same id (re-sealed or not)
  });
  assert.throws(
    () => hold(s2, a.id, 1),
    (e) => ["NOT_APPROVED", "APPROVAL_MISMATCH"].includes(e.code),
  );
  const { store: s3 } = repo();
  const first = ask(s3);
  for (let i = 0; i < 201; i++) ask(s3);
  assert.ok(spend.getSpendApproval(s3, first.id), "a pending record is never evicted");
});

test("#4 a non-object config or a malformed per-model budget fails closed", () => {
  const read = (text) => {
    const root = makeTempDir("spend-cfg-");
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(join(root, ".playdreams", "config.json"), text);
    return readLedger(root).error;
  };
  assert.match(read("[1,2]"), /not a JSON object/);
  assert.match(read("7"), /not a JSON object/);
  const pm = (v) => read(JSON.stringify({ costLedger: { perDayUsd: 5, perModelMonthlyUsd: v } }));
  assert.match(pm({ "gpt-image-2": "x" }), /perModelMonthlyUsd/);
  assert.match(pm({ "gpt-image-2": -1 }), /perModelMonthlyUsd/);
  assert.match(pm([3]), /perModelMonthlyUsd/);
  assert.equal(pm({ "gpt-image-2": 4 }), null);
});

test("#7 an outstanding claim counts now, and recovery records the hold in the period it checked", () => {
  const caps = { ...CAPS, perMonthUsd: 1 };
  const lastMonth = "2000-01-31T23:59:00.000Z";
  const { store } = repo();
  crashClaim(store, "k_old", 0.75, lastMonth);
  assert.throws(() => hold(store, "k_new", 0.75, { caps }), { code: "BUDGET_EXCEEDED" });
  const resumed = hold(store, "k_old", 0.75, { caps });
  assert.equal(resumed.replayed, true);
  const ev = readEvents(store).find((e) => e.idem === "k_old");
  assert.notEqual(ev.t, lastMonth, "stamped in the period it was checked in");
  assert.equal(ev.t.slice(0, 7), new Date().toISOString().slice(0, 7));
  assert.throws(() => hold(store, "k_new", 0.75, { caps }), { code: "BUDGET_EXCEEDED" });
});

test("#11 a cap refusal on resume keeps the claim; a later retry replays the original ids", () => {
  const { store } = repo();
  const t = new Date().toISOString();
  crashClaim(store, "k_job", 0.75, t);
  assert.throws(() => hold(store, "k_job", 0.75, { caps: { ...CAPS, perRunUsd: 0.5 } }), {
    code: "BUDGET_EXCEEDED",
  });
  const again = hold(store, "k_job", 0.75);
  assert.equal(again.replayed, true);
  assert.deepEqual(again.items, ["i-9"], "the original ids, nothing allocated twice");
  assert.equal(readEvents(store).filter((e) => e.kind === "reserved").length, 1);
});

test("new: concurrent link-cap calls: one auto, the other a durable ask both surfaces can use", async () => {
  const { store } = repo();
  const inner = createApprovals({ pageKey: PK });
  inner.setCap({ linkId: "lnk_a", usd: 5 });
  const gate = withDurableSpend(inner, { store, hostKey: () => PK });
  const entry = { quote: async () => ({ usd: 3, model: "gpt-image-2", count: 1 }) };
  const caps = { ...CAPS, approvalAboveUsd: 0.5 };
  const call = () =>
    gate.check({
      entry,
      name: OP.name,
      args: {},
      meta: { linkId: "lnk_a" },
      deps: { studio: { root: store, caps } },
    });
  const [a, b] = await Promise.all([call(), call()]);
  const autoOne = [a, b].find((x) => x.via === "auto");
  const askOne = [a, b].find((x) => x.status === "needs_confirmation");
  assert.ok(autoOne && askOne, JSON.stringify([a, b]));
  assert.ok(spend.getSpendApproval(store, askOne.requestId), "the ask is durable");
  assert.equal(gate.decide(askOne.requestId, { decision: "approve" }, PK).state, "approved");
});

test("new P2: the ticker sends terminal updates for a listed-only record and a removed one", async () => {
  const { store } = repo();
  const pushed = [];
  const gate = withDurableSpend(createApprovals({ pageKey: PK }), {
    store,
    hostKey: () => PK,
    broadcast: (_e, d) => pushed.push(d),
  });
  const r = ask(store);
  const gone = ask(store);
  assert.equal(gate.pending().length, 2, "listed before any tick");
  decide(store, r.id);
  tamper(store, (rs) =>
    rs.splice(
      rs.findIndex((x) => x.id === gone.id),
      1,
    ),
  );
  gate.tick();
  assert.ok(pushed.some((c) => c.requestId === r.id && c.state === "approved"));
  assert.ok(pushed.some((c) => c.requestId === gone.id && c.state === "gone"));
});
