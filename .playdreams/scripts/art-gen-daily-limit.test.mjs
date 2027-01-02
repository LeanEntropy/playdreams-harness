// A generation approval on the studio card, and the daily limit as pre-approval (v1.200.1). With no
// studio, a job above the line answers APPROVAL_REQUIRED with an id; the human's
// click approves it and the retry runs. An owner-set
// daily limit lets a job within today's remainder run with no ask, even above the default threshold;
// past it, it asks. Monthly and per-run caps still refuse outright. The CLI is a mock: no spend.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { JEN, jobRig, setLimits } from "./lib/art-gen-job-testkit.mjs";
import { studioDecider } from "./spend-approvals.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

// gpt-image-2.5-flare max x4 quotes $0.844: above the default $0.50 threshold.
const JOB = [
  "--prompt",
  "a goblin",
  "--model",
  "gpt-image-2.5-flare",
  "--quality",
  "max",
  "--count",
  "4",
];
const GEN = ["generate", ...JOB];
const approve = (r, id) =>
  studioDecider(storeRoot(r.repoRoot), () => "k")(id, "approve", { pageKey: "k" });

async function quoteOf(r) {
  const q = await run(["quote", ...JOB], { env: JEN, ...r.deps() });
  assert.ok(q.out.usd > 0.5, `the job is above the default threshold (${q.out.usd})`);
  return q.out.usd;
}

test("a set daily limit pre-approves: a job above the default threshold runs with no ask", async () => {
  const r = jobRig("daily-under-");
  const usd = await quoteOf(r);
  setLimits(r.repoRoot, { perDayUsd: usd * 3 });
  const out = await run(GEN, { env: JEN, ...r.deps() });
  assert.notEqual(out.out.code, "APPROVAL_REQUIRED", JSON.stringify(out.out));
  assert.equal(out.out.status, undefined, "no needs_confirmation");
  assert.equal(r.seen.length, 4, "it ran: one spawn per image");
});

test("past the daily limit it asks; the human's click approves; the retry runs", async () => {
  const r = jobRig("daily-over-");
  const usd = await quoteOf(r);
  setLimits(r.repoRoot, { perDayUsd: usd / 2 });
  const ask = await run(GEN, { env: JEN, ...r.deps() });
  assert.equal(ask.code, EXIT.APPROVAL_REQUIRED, JSON.stringify(ask.out));
  assert.equal(ask.out.status, "needs_confirmation");
  assert.match(ask.out.error, /daily limit/);
  const id = ask.out.requestId;
  assert.match(ask.out.error, /Approve on its card/);
  assert.equal(r.seen.length, 0, "nothing spent before the yes");
  // The agent's own retry before the human answered approves nothing.
  const early = await run([...GEN, "--approval-request", id], { env: JEN, ...r.deps() });
  assert.equal(early.out.code, "NOT_APPROVED");
  assert.equal(r.seen.length, 0);
  approve(r, id);
  const retry = await run([...GEN, "--approval-request", id], { env: JEN, ...r.deps() });
  assert.notEqual(retry.out.status, "refused", JSON.stringify(retry.out));
  assert.equal(r.seen.length, 4, "the approved job ran past the daily line");
});

test("an owner-set threshold still asks within the daily limit", async () => {
  const r = jobRig("daily-thr-");
  const usd = await quoteOf(r);
  setLimits(r.repoRoot, { perDayUsd: usd * 3, requireApprovalAboveUsd: usd / 2 });
  const ask = await run(GEN, { env: JEN, ...r.deps() });
  assert.equal(ask.code, EXIT.APPROVAL_REQUIRED);
  assert.match(ask.out.error, /approval threshold/);
});

test("with no daily limit set, the default threshold asks as before", async () => {
  const r = jobRig("daily-none-");
  await quoteOf(r);
  setLimits(r.repoRoot, { perRunUsd: 5 }); // a budget, but no daily limit of its own
  const ask = await run(GEN, { env: JEN, ...r.deps() });
  assert.equal(ask.code, EXIT.APPROVAL_REQUIRED);
  assert.equal(r.seen.length, 0);
});

test("monthly and per-run caps still refuse outright, approval or not", async () => {
  const r = jobRig("daily-caps-");
  const usd = await quoteOf(r);
  for (const cap of [{ monthlyBudgetUsd: usd / 2 }, { perRunUsd: usd / 2 }]) {
    setLimits(r.repoRoot, { perDayUsd: usd * 3, ...cap });
    const out = await run(GEN, { env: JEN, ...r.deps() });
    assert.equal(out.out.code, "BUDGET_EXCEEDED", JSON.stringify(cap));
  }
  assert.equal(r.seen.length, 0);
});
