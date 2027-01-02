// Paid approval (plan contract "Paid approval"): quote → artist Approve (page key) → retry runs
// once, bound to the request digest, single-use, 10 minutes, never above the approved quote. A
// request carrying the page key is its own approval; the auto-approve cap is a page-key route only,
// and no MCP tool schema can carry a cap or a grant. Every spend here is a spy: no backend, $0.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { ACTIONS, invoke, toolsFor } from "./action-registry.mjs";
import {
  APPROVAL_TTL_MS,
  approvalDigest,
  createApprovals,
  operationArgs,
  PAGE_KEY_HEADER,
} from "./approvals.mjs";
import { chatTools } from "./chat-tools.mjs";
import { pdTools } from "./pd-tools.mjs";
import { httpRequest, pageHeaders, serveRoutes } from "./studio-testkit.mjs";

const PAGE_KEY = "p".repeat(64);
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["prompt"],
  properties: {
    prompt: { type: "string", maxLength: 200 },
    model: { type: "string", enum: ["m1", "m2"], default: "m1" },
    count: { type: "integer", minimum: 1, maximum: 4, default: 1 },
  },
};

/** A paid fixture entry whose handler is the reserve path: `deps.reserve` is the spy. */
function paidFixture(priceOf) {
  return {
    name: "art_fixture_paid",
    kind: "domain",
    paid: true,
    destructive: false,
    description: "a paid fixture",
    schema: SCHEMA,
    quote: (a) => ({ usd: priceOf() * a.count, model: a.model, count: a.count }),
    handler: (a, deps, meta) => {
      deps.reserve(a, meta);
      return { reserved: true };
    },
  };
}

function setup() {
  let t = 1_000_000;
  let price = 0.04;
  const cards = [];
  const approvals = createApprovals({
    pageKey: PAGE_KEY,
    broadcast: (event, data) => cards.push({ event, data }),
    now: () => t,
  });
  const calls = [];
  const deps = { reserve: (a, meta) => calls.push({ a, meta }) };
  const entry = paidFixture(() => price);
  const run = (args, meta = { via: "mcp" }) =>
    invoke(entry.name, args, meta, { actions: [entry], deps, approvals });
  return {
    approvals,
    cards,
    calls,
    entry,
    run,
    advance: (ms) => {
      t += ms;
    },
    setPrice: (p) => {
      price = p;
    },
  };
}

const ARGS = { prompt: "a goblin waves" };

test("a paid call without approval returns needs_confirmation and never calls reserve", async () => {
  const s = setup();
  const r = await s.run(ARGS);
  assert.equal(r.status, "needs_confirmation");
  assert.match(r.requestId, /^apr_[0-9a-f]{24}$/);
  assert.deepEqual(r.quote, { usd: 0.04, model: "m1", count: 1 });
  assert.equal(Date.parse(r.expiresAt), 1_000_000 + APPROVAL_TTL_MS);
  assert.equal(s.calls.length, 0, "reserve must not be reached");
  const pushed = s.cards.filter((c) => c.event === "approval");
  assert.equal(pushed.length, 1, "the host pushes one approval card");
  assert.equal(pushed[0].data.requestId, r.requestId);
  assert.equal(pushed[0].data.state, "pending");
  assert.deepEqual(pushed[0].data.quote, r.quote);
});

test("quote, approve, retry runs once", async () => {
  const s = setup();
  const q = await s.run(ARGS);
  assert.deepEqual(s.approvals.decide(q.requestId, { decision: "approve" }), {
    ok: true,
    requestId: q.requestId,
    state: "approved",
  });
  const r = await s.run({ ...ARGS, approval_request: q.requestId });
  assert.deepEqual(r, { reserved: true });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].meta.approval.requestId, q.requestId, "the requestId is the idem key");
  assert.deepEqual(s.calls[0].a, { prompt: ARGS.prompt, model: "m1", count: 1 });
});

test("operationArgs ignores transport fields and applies defaults", () => {
  const d = (args) => approvalDigest("art_x", operationArgs("art_x", args, SCHEMA));
  const base = d({ prompt: "x" });
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(d({ prompt: "x", approval_request: "apr_1" }), base);
  assert.equal(d({ prompt: "x", chat_id: "c1" }), base);
  assert.equal(d({ prompt: "x", model: "m1", count: 1 }), base, "a spelled-out default");
  assert.equal(d({ count: 1, prompt: "x" }), base, "key order");
  assert.notEqual(d({ prompt: "x", count: 2 }), base);
  assert.notEqual(approvalDigest("art_y", operationArgs("art_y", { prompt: "x" }, SCHEMA)), base);
});

test("approve needs the page key", async () => {
  const s = setup();
  const srv = await serveRoutes({ approvals: s.approvals });
  try {
    const q = await s.run(ARGS);
    const path = `/api/approve/${q.requestId}`;
    const body = { decision: "approve" };
    const bare = await httpRequest(srv.port, {
      method: "POST",
      path,
      headers: pageHeaders(srv),
      body,
    });
    assert.equal(bare.status, 403, "the link token alone cannot approve");
    assert.equal(bare.json.code, "BAD_PAGE_KEY");
    const early = await s.run({ ...ARGS, approval_request: q.requestId });
    assert.equal(early.status, "refused");
    assert.equal(early.code, "NOT_APPROVED");
    const wrong = await httpRequest(srv.port, {
      method: "POST",
      path,
      headers: pageHeaders(srv, { [PAGE_KEY_HEADER]: "x".repeat(64) }),
      body,
    });
    assert.equal(wrong.status, 403);
    const ok = await httpRequest(srv.port, {
      method: "POST",
      path,
      headers: pageHeaders(srv, { [PAGE_KEY_HEADER]: srv.ctx.pageKey }),
      body,
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.state, "approved");
    assert.deepEqual(await s.run({ ...ARGS, approval_request: q.requestId }), { reserved: true });
    assert.equal(s.calls.length, 1);
  } finally {
    await srv.close();
  }
});

test("an approval binds to the digest", async () => {
  const s = setup();
  const q = await s.run(ARGS);
  s.approvals.decide(q.requestId, { decision: "approve" });
  for (const changed of [
    { ...ARGS, count: 2 },
    { ...ARGS, model: "m2" },
    { prompt: "a goblin attacks" },
  ]) {
    const r = await s.run({ ...changed, approval_request: q.requestId });
    assert.equal(r.status, "refused", JSON.stringify(changed));
    assert.equal(r.code, "APPROVAL_MISMATCH");
  }
  assert.equal(s.calls.length, 0);
  assert.deepEqual(await s.run({ ...ARGS, approval_request: q.requestId }), { reserved: true });
  assert.equal(s.calls.length, 1);
});

test("a higher current quote is refused", async () => {
  const s = setup();
  const q = await s.run(ARGS);
  s.approvals.decide(q.requestId, { decision: "approve" });
  s.setPrice(0.05);
  const r = await s.run({ ...ARGS, approval_request: q.requestId });
  assert.equal(r.status, "refused");
  assert.equal(r.code, "QUOTE_RAISED");
  assert.equal(s.calls.length, 0);
  s.setPrice(0.03);
  assert.deepEqual(await s.run({ ...ARGS, approval_request: q.requestId }), { reserved: true });
});

test("an approval is single-use (a same-request retry replays it) and expires in 10 min", async () => {
  const s = setup();
  const q = await s.run(ARGS);
  s.approvals.decide(q.requestId, { decision: "approve" });
  await s.run({ ...ARGS, approval_request: q.requestId });
  // A retry of the SAME request replays it under the same key (the ledger answers from disk); a
  // different request naming the used id is refused.
  await s.run({ ...ARGS, approval_request: q.requestId });
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].meta.approval.via, "replay");
  assert.equal(s.calls[1].meta.approval.requestId, q.requestId);
  const other = await s.run({ ...ARGS, prompt: "something else", approval_request: q.requestId });
  assert.equal(other.code, "APPROVAL_USED");
  assert.equal(s.calls.length, 2);
  s.calls.length = 1;

  const late = await s.run(ARGS);
  s.approvals.decide(late.requestId, { decision: "approve" });
  s.advance(APPROVAL_TTL_MS + 1);
  const expired = await s.run({ ...ARGS, approval_request: late.requestId });
  assert.equal(expired.code, "APPROVAL_EXPIRED");
  assert.equal(s.calls.length, 1);

  const slow = await s.run(ARGS);
  s.advance(APPROVAL_TTL_MS + 1);
  assert.throws(
    () => s.approvals.decide(slow.requestId, { decision: "approve" }),
    (e) => e.status === 410 && e.code === "APPROVAL_EXPIRED",
  );

  const inTime = await s.run(ARGS);
  s.approvals.decide(inTime.requestId, { decision: "approve" });
  s.advance(APPROVAL_TTL_MS - 1);
  assert.deepEqual(await s.run({ ...ARGS, approval_request: inTime.requestId }), {
    reserved: true,
  });

  const rejected = await s.run(ARGS);
  s.approvals.decide(rejected.requestId, { decision: "reject" });
  assert.equal(
    (await s.run({ ...ARGS, approval_request: rejected.requestId })).code,
    "APPROVAL_REJECTED",
  );
  assert.equal(
    (await s.run({ ...ARGS, approval_request: "apr_000000000000000000000000" })).code,
    "UNKNOWN_APPROVAL",
  );
  assert.equal(s.calls.length, 2);
});

test("a request carrying the page key needs no card", async () => {
  const s = setup();
  const r = await s.run(ARGS, { via: "ui", pageKey: PAGE_KEY });
  assert.deepEqual(r, { reserved: true });
  assert.equal(s.cards.length, 0, "no approval card");
  assert.equal(s.calls.length, 1);
  assert.ok(!("pageKey" in s.calls[0].meta), "the page key never reaches a handler");
  const wrong = await s.run(ARGS, { via: "ui", pageKey: "x".repeat(64) });
  assert.equal(wrong.status, "needs_confirmation");
  assert.equal(s.calls.length, 1);
});

test("no MCP tool schema has a cap or approval-grant field", () => {
  const forward = async () => ({});
  const paid = paidFixture(() => 0.01);
  const tools = [
    ...toolsFor({ forward, actions: [...ACTIONS, paid] }),
    ...chatTools({ runtime: {} }),
    ...pdTools({}),
  ];
  const FORBIDDEN = /(^|_)cap($|_)|grant|auto_?approve|^approve|approved|page_?key|pagekey|budget/i;
  const names = [];
  const walk = (schema) => {
    for (const [k, s] of Object.entries(schema?.properties ?? {})) {
      names.push(k);
      walk(s);
      if (s?.items) walk(s.items);
    }
  };
  // The Images tab's `approved` facet is a read-only filter (yes/no/all), not a grant.
  for (const t of tools) {
    const { approved: _readFilter, ...rest } = t.inputSchema.properties ?? {};
    walk(t.name === "studio_filter" ? { properties: rest } : t.inputSchema);
  }
  assert.ok(names.length > 0);
  for (const n of names) assert.doesNotMatch(n, FORBIDDEN, `tool field ${n}`);
  const paidTool = tools.find((t) => t.name === paid.name);
  assert.ok(paidTool.inputSchema.properties.approval_request, "a paid tool takes approval_request");
  const free = tools.find((t) => t.name === "studio_select");
  assert.ok(!free.inputSchema.properties.approval_request, "a free tool does not");
});

test("approvalDigest without a plan digest is today's digest; with one it also covers the plan", () => {
  const op = { prompt: "a goblin", count: 1 };
  const today = createHash("sha256")
    .update('{"name":"art_x","operationArgs":{"count":1,"prompt":"a goblin"}}')
    .digest("hex");
  assert.equal(approvalDigest("art_x", op), today);
  assert.equal(approvalDigest("art_x", op, null), today);
  const pinned = approvalDigest("art_x", op, "a".repeat(64));
  assert.notEqual(pinned, today);
  assert.notEqual(pinned, approvalDigest("art_x", op, "b".repeat(64)));
});

test("check() with a plan digest refuses PLAN_CHANGED when the approved plan differs", async () => {
  const s = setup();
  const check = (planDigest, approvalRequest) =>
    s.approvals.check({
      entry: s.entry,
      name: s.entry.name,
      args: ARGS,
      meta: { planDigest, plan: { prompt: "p" }, approvalRequest },
    });
  const q = await check("a".repeat(64));
  assert.equal(q.status, "needs_confirmation");
  assert.equal(s.cards.at(-1).data.planDigest, "a".repeat(64), "the card names the stored plan");
  assert.deepEqual(s.cards.at(-1).data.plan, { prompt: "p" }, "the card shows the plan");
  s.approvals.decide(q.requestId, { decision: "approve" });
  const drifted = await check("b".repeat(64), q.requestId);
  assert.equal(drifted.code, "PLAN_CHANGED", JSON.stringify(drifted));
  const same = await check("a".repeat(64), q.requestId);
  assert.equal(same.status, "approved", JSON.stringify(same));
});
