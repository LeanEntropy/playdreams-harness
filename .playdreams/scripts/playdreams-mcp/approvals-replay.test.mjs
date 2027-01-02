// The used-approval rule: a destructive confirm runs its handler once and never again (a replay is
// refused APPROVAL_USED, at any time); a paid approval replays only within its expiry and only
// because the paid reserve path is idempotent by requestId (the ledger and job store answer from
// disk). Expiry is checked before any used record. Every operation is a spy or the stub CLI: $0.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { ctxFor as imageCtx } from "../lib/sprite-studio-api-image-testkit.mjs";
import { costReport } from "../sprite-studio-budget.mjs";
import { ACTIONS, invoke } from "./action-registry.mjs";
import { APPROVAL_TTL_MS, createApprovals } from "./approvals.mjs";

const PAGE_KEY = "p".repeat(64);
const reservations = (root) => costReport(root).events.filter((e) => e.kind === "reserved").length;

function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms) => (t += ms) };
}

const destructiveFixture = (calls) => ({
  name: "art_fixture_destructive",
  kind: "domain",
  paid: false,
  destructive: true,
  description: "a destructive fixture",
  schema: { type: "object", additionalProperties: false, properties: { id: { type: "string" } } },
  handler: (a) => {
    calls.push(a);
    return { ok: true, n: calls.length };
  },
});

const paidFixture = (calls) => ({
  name: "art_fixture_paid",
  kind: "domain",
  paid: true,
  destructive: false,
  description: "a paid fixture",
  schema: { type: "object", additionalProperties: false, properties: { id: { type: "string" } } },
  quote: () => ({ usd: 0.04, model: "m1", count: 1 }),
  handler: (_a, _deps, meta) => {
    calls.push(meta.approval);
    return { ok: true };
  },
});

async function approvedRun(entry, c) {
  const approvals = createApprovals({ pageKey: PAGE_KEY, now: c.now });
  const run = (args) => invoke(entry.name, args, { via: "mcp" }, { actions: [entry], approvals });
  const q = await run({ id: "a" });
  assert.equal(q.status, "needs_confirmation");
  approvals.decide(q.requestId, { decision: "approve" });
  return { run, retry: { id: "a", approval_request: q.requestId } };
}

test("a used destructive approval never runs the handler a second time, at any time", async () => {
  const calls = [];
  const c = clock();
  const { run, retry } = await approvedRun(destructiveFixture(calls), c);
  assert.deepEqual(await run(retry), { ok: true, n: 1 });
  const again = await run(retry);
  assert.equal(again.code, "APPROVAL_USED", JSON.stringify(again));
  c.advance(APPROVAL_TTL_MS + 1);
  const late = await run(retry);
  assert.equal(late.status, "refused", JSON.stringify(late));
  assert.equal(calls.length, 1, "the destructive handler ran exactly once");
});

test("art_cancel on one approval cancels once; a replay is refused", async () => {
  const calls = [];
  const c = clock();
  const approvals = createApprovals({ pageKey: PAGE_KEY, now: c.now });
  const deps = {
    studio: { root: "unused-root", deps: { provider: {}, providerCtx: {} } },
    cancelTake: async (_root, ids) => {
      calls.push(ids);
      return { ok: true, providerConfirmed: false };
    },
  };
  const ids = { characterId: "goblin", actionId: "walk", takeId: "t-001" };
  const run = (args) => invoke("art_cancel", args, { via: "mcp" }, { deps, approvals });
  const q = await run(ids);
  approvals.decide(q.requestId, { decision: "approve" });
  const retry = { ...ids, approval_request: q.requestId };
  assert.equal((await run(retry)).ok, true);
  assert.equal((await run(retry)).code, "APPROVAL_USED");
  assert.equal(calls.length, 1);
  assert.ok(ACTIONS.find((a) => a.name === "art_export").destructive, "art_export shares the rule");
});

test("a used paid approval replays only within expiry; after expiry it is refused", async () => {
  const calls = [];
  const c = clock();
  const { run, retry } = await approvedRun(paidFixture(calls), c);
  await run(retry);
  c.advance(APPROVAL_TTL_MS - 1);
  await run(retry);
  assert.deepEqual(
    calls.map((a) => a.via),
    ["browser", "replay"],
  );
  c.advance(2);
  const expired = await run(retry);
  assert.equal(expired.code, "APPROVAL_EXPIRED", JSON.stringify(expired));
  assert.equal(calls.length, 2, "no handler run after expiry");
});

test("a paid replay within expiry reserves nothing new and returns the same job", async () => {
  const base = imageCtx("art-replay-");
  // A temp (non-git) project home: "." would resolve the write target against the real repo.
  const studio = { ...base, repoRoot: resolve(base.root, "../../../..") };
  const c = clock();
  const approvals = createApprovals({ pageKey: PAGE_KEY, now: c.now });
  const args = {
    characterId: "goblin",
    prompt: "a squat green goblin",
    model: "gpt-image-2.5-flare",
  };
  const run = (a) =>
    invoke("art_generate_image", a, { via: "mcp" }, { deps: { studio }, approvals });
  const q = await run(args);
  approvals.decide(q.requestId, { decision: "approve" });
  const retry = { ...args, approval_request: q.requestId };
  const done = await run(retry);
  assert.equal(done.ok, true, JSON.stringify(done));
  c.advance(APPROVAL_TTL_MS - 1);
  const again = await run(retry);
  assert.deepEqual(again.imageIds, done.imageIds);
  assert.equal(reservations(studio.root), 1, "the replay reserves nothing more");
  c.advance(2);
  assert.equal((await run(retry)).code, "APPROVAL_EXPIRED");
  assert.equal(reservations(studio.root), 1);
});
