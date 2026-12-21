// The sol review of the terminal spend approval (a691db1a), one probe per finding: the approval
// writer has fixed entries and a seal; enabling daily pre-approval is a raise; a used approval
// replays only an existing reservation; bad config and bad records fail closed; the CLI never
// forwards (its limits apply) and a dry run spends nothing; claims in flight count against the caps;
// a locked ask returns an id; the studio lists headless asks; a retry replays its reservation.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as guard } from "../hooks/budget-guard.mjs";
import { spendApproval } from "../hooks/prompt-record.mjs";
import { EXIT, run } from "./art-gen.mjs";
import { spendGate } from "./art-gen-consent.mjs";
import { raisedKeys } from "./budget-settings.mjs";
import { addPending } from "./ledger-pending.mjs";
import { JEN, jobRig, setLimits } from "./lib/art-gen-job-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";
import { createApprovals } from "./playdreams-mcp/approvals.mjs";
import { withDurableSpend } from "./playdreams-mcp/spend-host-approvals.mjs";
import * as spend from "./spend-approvals.mjs";
import { spendCaps } from "./spend-limits.mjs";
import { precheckCaps, reserve } from "./sprite-studio-budget.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { paths, storeRoot } from "./sprite-studio-paths.mjs";

const PK = "p".repeat(64);
const OP = { name: "art_generate_image", digest: "d".repeat(64), planDigest: null };
const JOB = ["--prompt", "a goblin", "--model", "gpt-image-2", "--quality", "high", "--count", "4"];
function repo() {
  const repoRoot = makeTempDir("spend-review-");
  const store = storeRoot(repoRoot);
  mkdirSync(store, { recursive: true });
  return { repoRoot, store };
}
const ask = (store, usd = 1) =>
  spend.createSpendApproval(store, { ...OP, quote: { usd, model: "gpt-image-2", count: 1 } });
const yes = (store, id) => spend.studioDecider(store, () => PK)(id, "approve", { pageKey: PK });
/** The in-process check a transport runs before the handler reserves (binds the operation). */
const checked = (store, id, usd = 1) =>
  spend.checkSpendApproval(store, id, { ...OP, quoteUsd: usd });
const typed = (repoRoot, id) =>
  spendApproval(
    { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: `approve spend ${id}` },
    { env: { CLAUDE_PROJECT_DIR: repoRoot }, login: null },
  );
const CAPS = { perRunUsd: 50, perDayUsd: 50 };
const hold = (store, key, usd, o = {}) =>
  reserve(store, {
    operationId: `op_${key}`,
    idempotencyKey: key,
    count: 1,
    worstCaseUsd: usd,
    caps: CAPS,
    approved: true,
    runStartedAt: "2026-01-01T00:00:00.000Z",
    allocate: () => [`i-${key.slice(-6)}`],
    ...o,
  });

test("#1 no generic decision writer; the studio entry needs the page key; a tampered record approves nothing", () => {
  const { store } = repo();
  assert.equal(spend.decideSpendApproval, undefined, "no actor/route-taking writer exported");
  const r = ask(store);
  const wrong = { pageKey: "x".repeat(64) };
  assert.throws(() => spend.studioDecider(store, () => PK)(r.id, "approve", wrong), {
    code: "BAD_PAGE_KEY",
  });
  yes(store, r.id);
  const file = join(store, spend.SPEND_FILE);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.records[0].quote.usd = 99; // raised after the yes
  writeFileSync(file, JSON.stringify(doc));
  const c = spend.checkSpendApproval(store, r.id, { ...OP, quoteUsd: 50 });
  assert.equal(c.code, "APPROVAL_INVALID", "the seal binds id, digest, plan and quote");
});

test("#2 turning on daily pre-approval is a raise, even as a lower number; the guard blocks it", () => {
  assert.deepEqual(raisedKeys({}, { perDayUsd: 1 }), ["perDayUsd", "requireApprovalAboveUsd"]);
  const was = { perDayUsd: 5, requireApprovalAboveUsd: 0.5 };
  assert.ok(raisedKeys(was, { perDayUsd: 5 }).includes("requireApprovalAboveUsd"));
  assert.deepEqual(raisedKeys({}, { perRunUsd: 1 }), ["perRunUsd"], "enables paid generation");
  const root = makeTempDir("spend-guard-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const cfg = join(root, ".playdreams", "config.json");
  writeFileSync(cfg, "{}");
  const content = JSON.stringify({ costLedger: { perDayUsd: 1 } });
  const v = guard({ tool_name: "Write", tool_input: { file_path: cfg, content }, cwd: root });
  assert.equal(v.block, true);
  assert.match(v.reason, /perDayUsd/);
});

test("#3 a reservation consumes the approval once; quote, expiry and a used approval are checked under the lock", () => {
  const { store } = repo();
  const r = ask(store, 1);
  yes(store, r.id);
  checked(store, r.id);
  assert.throws(() => hold(store, r.id, 2), { code: "QUOTE_RAISED" });
  const late = { now: () => new Date(Date.now() + 11 * 60_000).toISOString() };
  assert.throws(() => hold(store, r.id, 1, late), { code: "NOT_APPROVED" });
  assert.equal(hold(store, r.id, 1).replayed, false);
  assert.equal(spend.getSpendApproval(store, r.id).state, "used");
  assert.equal(hold(store, r.id, 1).replayed, true, "the same reservation replays");
  const r2 = ask(store, 1);
  yes(store, r2.id);
  checked(store, r2.id);
  spend.markSpendUsed(store, r2.id); // used, and no reservation behind it
  assert.throws(() => hold(store, r2.id, 1), { code: "APPROVAL_USED" });
});

test("#4 bad config fails closed", () => {
  const bad = (text) => {
    const root = makeTempDir("spend-cfg-");
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(join(root, ".playdreams", "config.json"), text);
    return spendCaps(root, {});
  };
  assert.match(bad("{ nope").configError, /does not parse/);
  const malformed = bad(JSON.stringify({ costLedger: { perDayUsd: 1, monthlyBudgetUsd: "x" } }));
  assert.match(malformed.configError, /monthlyBudgetUsd/);
  assert.match(bad(JSON.stringify({ costLedger: [] })).configError, /not an object/);
  const { store } = repo();
  assert.throws(() => precheckCaps(store, { caps: malformed, worstCaseUsd: 0.75 }), {
    code: "BUDGET_CONFIG_INVALID",
  });
});

test("#5 the studio resolves the durable record only: gone, corrupt or malformed refuses", async () => {
  const { store } = repo();
  const gate = withDurableSpend(createApprovals({ pageKey: PK }), { store, hostKey: () => PK });
  const entry = { quote: async () => ({ usd: 1, model: "gpt-image-2", count: 1 }) };
  const call = (meta) =>
    gate.check({
      entry,
      name: OP.name,
      args: {},
      meta,
      deps: { studio: { root: store, caps: { ...CAPS, approvalAboveUsd: 0.5 } } },
    });
  const a = await call({});
  gate.decide(a.requestId, { decision: "approve" }, PK);
  const file = join(store, spend.SPEND_FILE);
  writeFileSync(file, JSON.stringify({ records: [] }));
  assert.equal((await call({ approvalRequest: a.requestId })).code, "UNKNOWN_APPROVAL");
  writeFileSync(file, "{ torn");
  await assert.rejects(call({ approvalRequest: a.requestId }), { code: "SPEND_STORE_CORRUPT" });
  writeFileSync(file, JSON.stringify({ records: [] }));
  const b = await call({});
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.records[0].expiresAt = "not a date";
  writeFileSync(file, JSON.stringify(doc));
  assert.equal((await call({ approvalRequest: b.requestId })).code, "APPROVAL_INVALID");
});

test("#6 the CLI never forwards to a running studio: its tightened limits apply", async () => {
  const r = jobRig("review-6-");
  setLimits(r.repoRoot, { perRunUsd: 5 });
  let connects = 0;
  const env = { ...JEN, JEN_APPROVAL_ABOVE_USD: "0.001" };
  const cheap = ["generate", "--prompt", "x", "--model", "gpt-image-2", "--quality", "low"];
  const out = await run(cheap, { env, ...r.deps({ connect: async () => connects++ }) });
  assert.equal(out.code, EXIT.APPROVAL_REQUIRED, JSON.stringify(out.out));
  assert.equal(connects, 0);
  assert.equal(r.seen.length, 0);
});

test("#7 a crashed claim counts against the caps, and its recovery rechecks them", () => {
  const { store } = repo();
  const caps = { ...CAPS, perMonthUsd: 1 };
  const t = new Date().toISOString();
  const crash = (key) => {
    addPending(store, key, { usd: 0.75, t });
    const rec = {
      operationId: `op_${key}`,
      idempotencyKey: key,
      items: ["i-1"],
      reservedUsd: 0.75,
      at: t,
      status: "pending",
    };
    mkdirSync(join(paths(store).idemFile(key), ".."), { recursive: true });
    writeFileSync(paths(store).idemFile(key), JSON.stringify(rec));
  };
  crash("k_a");
  assert.throws(() => hold(store, "k_b", 0.75, { caps }), { code: "BUDGET_EXCEEDED" });
  const other = repo().store;
  hold(other, "k_b", 0.75, { caps });
  const t2 = new Date().toISOString();
  addPending(other, "k_a", { usd: 0.75, t: t2 });
  const rec = {
    operationId: "op_k_a",
    idempotencyKey: "k_a",
    items: ["i-2"],
    reservedUsd: 0.75,
    at: t2,
    status: "pending",
  };
  mkdirSync(join(paths(other).idemFile("k_a"), ".."), { recursive: true });
  writeFileSync(paths(other).idemFile("k_a"), JSON.stringify(rec));
  assert.throws(() => hold(other, "k_a", 0.75, { caps }), { code: "BUDGET_EXCEEDED" });
  const total = readEvents(other)
    .filter((e) => e.kind === "reserved")
    .reduce((s, e) => s + e.usd, 0);
  assert.equal(total, 0.75, "never $1.50 under a $1 cap");
});

test("#8 a dry run with an approval id and a live studio spends nothing", async () => {
  const r = jobRig("review-8-");
  let connects = 0;
  const id = `spa_${"b".repeat(24)}`;
  const out = await run(["generate", ...JOB, "--dry-run", "--approval-request", id], {
    env: JEN,
    ...r.deps({ connect: async () => connects++ }),
  });
  assert.equal(out.out.status, "dry-run", JSON.stringify(out.out));
  assert.equal(connects, 0);
  assert.equal(r.seen.length, 0);
});

test("#9 a job pushed past the daily line under the lock gets a durable id", async () => {
  const { store } = repo();
  const caps = { ...CAPS, perDayUsd: 5, dailyPreapproval: true };
  const entry = {
    name: "paid_probe",
    paid: true,
    schema: { type: "object", properties: {}, additionalProperties: false },
    quote: async () => ({ usd: 3, model: "gpt-image-2", count: 1 }),
    handler: async () => {
      hold(store, "k_other", 3, { caps }); // the concurrent job takes the remainder first
      return hold(store, "k_this", 3, { caps, approved: false });
    },
  };
  const out = await invoke(
    "paid_probe",
    {},
    { via: "mcp" },
    {
      actions: [entry],
      deps: { studio: { root: store, caps } },
      approvals: spendGate(caps),
    },
  );
  assert.equal(out.status, "needs_confirmation", JSON.stringify(out));
  assert.equal(spend.getSpendApproval(store, out.requestId).reason, "daily");
});

test("#10 the studio lists a headless ask and decides it under the same id", async () => {
  const { store } = repo();
  const r = ask(store);
  const pushed = [];
  const gate = withDurableSpend(createApprovals({ pageKey: PK }), {
    store,
    hostKey: () => PK,
    broadcast: (_e, d) => pushed.push(d),
  });
  gate.tick();
  assert.equal(pushed.at(-1).requestId, r.id, "the card is pushed");
  assert.deepEqual(
    gate.pending().map((c) => c.requestId),
    [r.id],
  );
  assert.equal(gate.decide(r.id, { decision: "approve" }, PK).state, "approved");
  assert.equal(spend.getSpendApproval(store, r.id).route, "studio-card");
});

test("#11 an approved retry replays its reservation instead of being prechecked as new spend", async () => {
  const r = jobRig("review-11-");
  const q = await run(["quote", ...JOB], { env: JEN, ...r.deps() });
  setLimits(r.repoRoot, { monthlyBudgetUsd: q.out.usd * 1.5 });
  const first = await run(["generate", ...JOB], { env: JEN, ...r.deps() });
  assert.equal(first.code, EXIT.APPROVAL_REQUIRED);
  assert.equal((await typed(r.repoRoot, first.out.requestId)).ok, true);
  const again = ["generate", ...JOB, "--approval-request", first.out.requestId];
  const ran = await run(again, { env: JEN, ...r.deps() });
  assert.notEqual(ran.out.status, "refused", JSON.stringify(ran.out));
  const spawned = r.seen.length;
  const replay = await run(again, { env: JEN, ...r.deps() });
  assert.notEqual(replay.out.code, "BUDGET_EXCEEDED", JSON.stringify(replay.out));
  assert.equal(r.seen.length, spawned, "nothing spawned twice");
});
