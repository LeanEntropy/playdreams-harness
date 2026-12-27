// Exercise the Studio host's paid MCP gate and the real reservation under its lock.
// imageCtx supplies a stub CLI. The take provider quotes the same amount and never polls.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CFG, GEN, ctxFor as imageCtx } from "../lib/sprite-studio-api-image-testkit.mjs";
import { PAGE_KEY } from "../lib/sprite-studio-api-testkit.mjs";
import { getSpendApproval } from "../spend-approvals.mjs";
import { addAction } from "../sprite-studio-actions.mjs";
import { parseGenerateBody } from "../sprite-studio-api-image-body.mjs";
import { estimateBatchUsd } from "../sprite-studio-backends.mjs";
import { costReport, spendCaps } from "../sprite-studio-budget.mjs";
import { appendEvent } from "../sprite-studio-ledger.mjs";
import { createPaidWork } from "../sprite-studio-paid-work.mjs";
import { invoke } from "./action-registry.mjs";
import { studioApprovals } from "./spend-host-approvals.mjs";

const Q = estimateBatchUsd({ ...parseGenerateBody(GEN), cfg: CFG }).upperBoundUsd;
const TAKE = { characterId: "goblin", actionId: "walk", prompt: "walks", durationSec: 8 };
const mode = { durationSec: TAKE.durationSec, resolution: "720p", aspectRatio: "16:9", usd: Q };
const provider = {
  info: { providerId: "stub", models: [{ id: "stub-take", modes: [mode] }] },
  estimateCost: () => ({ currency: "USD", upperBoundUsd: Q, basis: "stub" }),
  submit: async () => ({ providerJobId: "stub-job", providerState: "processing" }),
};

function setup(name, limits) {
  const studio = imageCtx("mcp-line-");
  const { repoRoot, root, now } = studio;
  if (name === "art_generate_take") {
    addAction(root, TAKE.characterId, {
      actionId: TAKE.actionId,
      label: "Walk",
      kind: "loop",
      now,
    });
    studio.deps = { provider, providerCtx: {}, autoDrive: false };
  }
  const costLedger = {
    perRunUsd: 100,
    perDayUsd: 100,
    monthlyBudgetUsd: 100,
    perModelMonthlyUsd: { [GEN.model]: 100, "stub-take": 100 },
    ...limits,
  };
  writeFileSync(join(repoRoot, ".playdreams", "config.json"), JSON.stringify({ costLedger }));
  studio.caps = spendCaps(repoRoot, {});
  const approvals = studioApprovals({
    ctx: { pageKey: PAGE_KEY },
    hub: { broadcast() {} },
    store: root,
  });
  const args = name === "art_generate_take" ? TAKE : GEN;
  const run = (extra = {}) =>
    invoke(name, { ...args, ...extra }, { via: "mcp" }, { deps: { studio }, approvals });
  const reservations = () => costReport(root).events.filter((e) => e.kind === "reserved");
  return { studio, approvals, run, reservations };
}

async function check(job, expected, extra) {
  const result = await job.run(extra);
  const rows = job.reservations();
  assert.equal(rows.length, expected, "number of ledger reservations");
  if (expected === 0) {
    assert.equal(result.status, "needs_confirmation");
    assert.equal(result.quote.usd, Q);
    const pending = job.approvals.pending().map((card) => card.requestId);
    assert.deepEqual(pending, [result.requestId]);
  } else {
    assert.equal(rows[0].usd, Q);
    assert.equal(job.approvals.pending().length, 0);
    if (job.studio.deps?.provider) assert.equal(result.submittedTakeIds.length, 1);
    else assert.equal(result.ok, true);
  }
  return result;
}

for (const name of ["art_generate_image", "art_generate_take"]) {
  test(`${name}: one cent above the threshold asks before reserving`, async () => {
    const job = setup(name, { requireApprovalAboveUsd: Q - 0.01 });
    const ask = await check(job, 0);
    assert.equal(getSpendApproval(job.studio.root, ask.requestId).reason, "threshold");
    job.approvals.decide(ask.requestId, { decision: "approve" }, PAGE_KEY);
    await check(job, 1, { approval_request: ask.requestId });
  });

  test(`${name}: exactly at the threshold reserves once`, async () => {
    await check(setup(name, { requireApprovalAboveUsd: Q }), 1);
  });

  test(`${name}: one cent below the threshold reserves once`, async () => {
    await check(setup(name, { requireApprovalAboveUsd: Q + 0.01 }), 1);
  });

  for (const [room, expected] of [
    [Q - 0.01, 0],
    [Q, 1],
  ]) {
    const label = expected ? "exact daily room reserves once" : "one cent short today asks";
    test(`${name}: ${label}`, async (t) => {
      const job = setup(name, { perDayUsd: 1 + room });
      // The host reads today's spend by wall clock. Match the fixture clock used by reserve().
      const stamp = job.studio.now();
      t.mock.timers.enable({ apis: ["Date"], now: Date.parse(stamp) });
      appendEvent(job.studio.root, { kind: "charged", op: "prior", item: "prior", usd: 1 });
      const result = await check(job, expected);
      if (!expected)
        assert.equal(getSpendApproval(job.studio.root, result.requestId).reason, "daily");
    });
  }

  test(`${name}: a forced within-threshold result above the line still asks under lock`, async () => {
    const job = setup(name, { requireApprovalAboveUsd: Q - 0.01 });
    job.approvals.check = async () => ({ status: "approved", via: "within-threshold" });
    await check(job, 0);
  });
}

for (const name of ["art_generate_image", "art_generate_take"])
  test(`${name}: an approval refused by a closing studio still works on the next one`, async () => {
    const job = setup(name, { requireApprovalAboveUsd: Q - 0.01 });
    const ask = await check(job, 0);
    job.approvals.decide(ask.requestId, { decision: "approve" }, PAGE_KEY);
    job.studio.paidWork = createPaidWork();
    job.studio.paidWork.close();
    await assert.rejects(job.run({ approval_request: ask.requestId }), { code: "STUDIO_CLOSING" });
    assert.equal(job.reservations().length, 0);
    assert.equal(getSpendApproval(job.studio.root, ask.requestId).state, "approved", "not used up");
    job.studio.paidWork = createPaidWork(); // the next host: a new gate over the same store
    const ctx = { pageKey: "another-page-key" };
    const approvals = studioApprovals({ ctx, hub: { broadcast() {} }, store: job.studio.root });
    const deps = { studio: job.studio };
    const args = {
      ...(name === "art_generate_take" ? TAKE : GEN),
      approval_request: ask.requestId,
    };
    await invoke(name, args, { via: "mcp" }, { deps, approvals });
    assert.equal(job.reservations().length, 1);
  });
