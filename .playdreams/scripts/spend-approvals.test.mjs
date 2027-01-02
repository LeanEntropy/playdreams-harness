// The durable spend approval (spend-approvals.mjs): one record, decided on
// the studio card; budget-guard denies an agent's tool call that would type the phrase, write
// the record file or import the decider. The host wrapper serves the durable record as the card.
// reserve() treats an owner-set daily limit as an approval line; monthly and per-run stay walls.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as guard, SPEND_REASON } from "../hooks/budget-guard.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { createApprovals } from "./playdreams-mcp/approvals.mjs";
import { withDurableSpend } from "./playdreams-mcp/spend-host-approvals.mjs";
import {
  checkSpendApproval,
  createSpendApproval,
  getSpendApproval,
  studioDecider,
} from "./spend-approvals.mjs";
import { approvalNeeded } from "./spend-limits.mjs";
import { precheckCaps } from "./sprite-studio-budget.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

const PK = "p".repeat(64);
const DIGEST = "d".repeat(64);
const OP = { name: "art_generate_image", digest: DIGEST, planDigest: null };
function repo() {
  const repoRoot = makeTempDir("spend-appr-");
  const store = storeRoot(repoRoot);
  mkdirSync(store, { recursive: true });
  return { repoRoot, store };
}
const record = (store, usd = 1) =>
  createSpendApproval(store, { ...OP, quote: { usd, model: "gpt-image-2", count: 1 } });
const approve = (store, id) => studioDecider(store, () => PK)(id, "approve", { pageKey: PK });
const check = (store, id, usd = 1, o = {}) =>
  checkSpendApproval(store, id, { ...OP, quoteUsd: usd, ...o });

test("the human's click approves the record; the retry check passes", () => {
  const { store } = repo();
  const r = record(store);
  assert.equal(check(store, r.id).code, "NOT_APPROVED", "pending approves nothing");
  approve(store, r.id);
  assert.equal(getSpendApproval(store, r.id).route, "studio-card");
  assert.equal(check(store, r.id).via, "studio");
  assert.equal(check(store, r.id).via, "studio", "a check never consumes (reserve does)");
});

test("a retry must match: digest, quote, expiry", () => {
  const { store } = repo();
  const r = record(store, 1);
  approve(store, r.id);
  assert.equal(check(store, r.id, 2).code, "QUOTE_RAISED");
  assert.equal(check(store, r.id, 1, { digest: "e".repeat(64) }).code, "APPROVAL_MISMATCH");
  assert.equal(check(store, r.id, 1, { now: Date.now() + 11 * 60_000 }).code, "APPROVAL_EXPIRED");
});

test("an agent cannot self-approve: the phrase, the record file and the decider are denied", () => {
  const cwd = join(import.meta.dirname, "..", "..");
  const bash = (command) => guard({ tool_name: "Bash", tool_input: { command }, cwd });
  const id = `spa_${"a".repeat(24)}`;
  const typedByAgent = bash(`echo "approve spend ${id}" | claude -p`);
  assert.equal(typedByAgent.block, true);
  assert.equal(typedByAgent.reason, SPEND_REASON);
  const ps = { command: `Write-Output 'approve  spend ${id}'` };
  assert.equal(guard({ tool_name: "PowerShell", tool_input: ps, cwd }).block, true);
  const file = ".playdreams/var/jen/sprite-studio/spend-approvals.json";
  const write = { file_path: file, content: "{}" };
  assert.equal(guard({ tool_name: "Write", tool_input: write, cwd }).block, true);
  assert.equal(bash(`node -e "1" > ${file}`).block, true);
  const imp = `node -e "import('./.playdreams/scripts/spend-approvals.mjs').then((m) => m.studioDecider())"`;
  assert.equal(bash(imp).block, true, "importing the decider is denied");
  assert.equal(bash(`cat .playdreams/scripts/spend-approvals.mjs`).block, false, "reading passes");
});

/** The host wrapper over the real in-memory approvals, with a fixed-quote paid entry. */
function host(usd, caps = { perRunUsd: 50, perDayUsd: 50, approvalAboveUsd: 0.5 }) {
  const { repoRoot, store } = repo();
  const pushed = [];
  const inner = createApprovals({ pageKey: PK });
  const gate = withDurableSpend(inner, {
    store,
    hostKey: () => PK,
    broadcast: (_e, d) => pushed.push(d),
  });
  const entry = { quote: async () => ({ usd, model: "gpt-image-2", count: 1 }) };
  const call = (meta = {}) =>
    gate.check({
      entry,
      name: OP.name,
      args: { prompt: "x" },
      meta,
      deps: { studio: { root: store, caps } },
    });
  return { repoRoot, store, inner, gate, call, pushed };
}

test("host: one durable card; a second click is 409, the retry passes", async () => {
  const h = host(1);
  const ask = await h.call();
  assert.equal(ask.status, "needs_confirmation");
  assert.deepEqual(
    h.gate.pending().map((c) => c.requestId),
    [ask.requestId],
    "the studio card is the durable record",
  );
  assert.equal(h.inner.pending().length, 0, "no second, in-memory record");
  h.gate.decide(ask.requestId, { decision: "approve" }, PK);
  assert.equal(h.gate.pending().length, 0, "the card no longer waits");
  assert.equal(h.pushed.at(-1).state, "approved");
  assert.throws(() => h.gate.decide(ask.requestId, { decision: "reject" }, PK), {
    code: "ALREADY_DECIDED",
  });
  const ran = await h.call({ approvalRequest: ask.requestId });
  assert.equal(ran.status, "approved");
  assert.equal(ran.via, "studio");
});

test("host: within an owner-set daily limit no card is shown", async () => {
  const h = host(3, { perRunUsd: 50, perDayUsd: 10, dailyPreapproval: true });
  assert.equal((await h.call()).via, "within-threshold");
  assert.equal(h.gate.pending().length, 0);
  const over = host(12, { perRunUsd: 50, perDayUsd: 10, dailyPreapproval: true });
  assert.equal((await over.call()).status, "needs_confirmation");
});

test("the rule: the daily limit is the line; a set threshold still asks; walls stay walls", () => {
  const daily = { perRunUsd: 5, perDayUsd: 2, dailyPreapproval: true, perMonthUsd: 10 };
  assert.equal(approvalNeeded(daily, 1.5, 0), null);
  assert.equal(approvalNeeded(daily, 1.5, 1), "daily");
  assert.equal(approvalNeeded({ ...daily, approvalAboveUsd: 1 }, 1.5, 0), "threshold");
  const dflt = { perRunUsd: 5, perDayUsd: 25, approvalAboveUsd: 0.5 };
  assert.equal(approvalNeeded(dflt, 0.6), "threshold");
  const root = repo().store;
  const pre = (o) => () => precheckCaps(root, { caps: daily, approved: false, ...o });
  pre({ worstCaseUsd: 1.5 })();
  assert.throws(pre({ worstCaseUsd: 3 }), { code: "APPROVAL_REQUIRED" });
  pre({ worstCaseUsd: 3, approved: true })(); // the human's yes passes the daily line
  const wall = (caps) => () =>
    precheckCaps(root, { caps: { ...daily, ...caps }, worstCaseUsd: 3, approved: true });
  assert.throws(wall({ perMonthUsd: 2.5 }), { code: "BUDGET_EXCEEDED" });
  assert.throws(wall({ perRunUsd: 2.8 }), { code: "BUDGET_EXCEEDED" });
});
