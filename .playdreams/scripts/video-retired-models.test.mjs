// What stays of Veo after Google shut it down: no request can buy it, an old take can be redone with
// Omni only after its model and price were shown, an open job is explained and stays counted without
// a network call, and a monthly limit set for Veo holds for Omni too.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { describeModelBudgets } from "./budget-settings.mjs";
import {
  IDS,
  REQUEST,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { configModelLimit, modelCapOf, modelCaps } from "./model-budget.mjs";
import { catalogueModels } from "./model-budget-catalogue.mjs";
import { retakeBody, takeBatchQuote } from "./playdreams-mcp/actions-art-run.mjs";
import { patchJobRecord } from "./sprite-studio-jobs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { unsettledPaidJobs } from "./sprite-studio-paid-report.mjs";
import { resumePaidJobs } from "./sprite-studio-paid-resume.mjs";
import { reconcile, runReconcileCli } from "./sprite-studio-reconcile.mjs";
import { providerForTake, takeOffer } from "./sprite-studio-take-plan.mjs";
import { readTakeJob, takeLocator } from "./sprite-studio-take-run.mjs";
import { getProvider } from "./video-providers/index.mjs";

const VEO = "veo-3.1-fast-generate-preview";
const OMNI = "gemini-omni-1.2-flash";
const ARGS = { characterId: "goblin", actionId: "idle", takeId: "t-001" };
const stored = (request) => ({ readTakeJob: () => ({ request }) });

async function openVeoJob(prefix, request = { modelId: VEO }) {
  const root = store(prefix);
  await submitted(root, stubProvider());
  const rec = readTakeJob(root, IDS);
  const locator = takeLocator(root, IDS);
  patchJobRecord(root, IDS.takeId, { request: { ...rec.request, ...request } }, { locator });
  return root;
}

test("an order for Veo is refused and names the model to use instead", () => {
  for (const model of [VEO, "veo-3.1-fast"])
    assert.throws(
      () => takeOffer({}, { model, durationSec: 4 }),
      (e) =>
        e.code === "MODEL_RETIRED" &&
        /October 22, 2026/.test(e.message) &&
        e.message.includes(OMNI),
    );
});

test("a Veo take is redone with Omni only when the call names it, after model and price were shown", () => {
  const deps = stored({ ...REQUEST, modelId: VEO, durationSec: 4 });
  for (const ask of [retakeBody, takeBatchQuote])
    assert.throws(
      () => (ask === retakeBody ? ask(ARGS, deps) : ask(retakeBody(ARGS, deps), deps)),
      (e) => {
        assert.equal(e.code, "MODEL_RETIRED");
        assert.match(e.message, /Gemini Omni 1\.2 Flash \(gemini-omni-1\.2-flash\)/);
        assert.match(e.message, /\$0\.33/);
        assert.match(e.message, /show the user/i);
        return true;
      },
    );
  const body = retakeBody({ ...ARGS, model: OMNI }, deps);
  assert.deepEqual([body.model, body.durationSec, body.aspectRatio], [OMNI, 4, "16:9"]);
  assert.deepEqual(takeBatchQuote(body), { usd: 0.33, model: OMNI, count: 1 });
  const wan = retakeBody(ARGS, stored({ ...REQUEST, modelId: "wan2.2-i2v-plus" }));
  assert.equal(wan.model, "wan2.2-i2v-plus", "other takes are redone as before");
});

test("an open Veo job is closed as unknown without a network call, explained, and stays counted", async () => {
  for (const request of [{ modelId: VEO }, { modelId: undefined }]) {
    const root = await openVeoJob("retired-open-", request);
    assert.notEqual(providerForTake({ root }, IDS), getProvider("google"), "never Omni's adapter");
    const before = replayLedger(readEvents(root)).totalAgainstCap;
    // No key at all: there is nobody to ask, so the job does not wait for one.
    const r = await resumePaidJobs({ root, cfg: {}, deps: undefined });
    await r.driving;
    const rec = readTakeJob(root, IDS);
    assert.equal(rec.jobState, "provider-failed-unknown");
    assert.equal(rec.billingStatus, "unknown");
    assert.match(rec.error, /shut .*Veo.* down on October 22, 2026/i);
    assert.equal(replayLedger(readEvents(root)).totalAgainstCap, before);
    const [job] = unsettledPaidJobs(root).jobs;
    assert.match(job.reason, /can't be collected/);
    assert.match(job.outcome, /don't send it again/);
  }
});

test("a Veo job that ran out of time before the update is explained too", async () => {
  const root = await openVeoJob("retired-old-");
  patchJobRecord(
    root,
    IDS.takeId,
    { jobState: "timed-out-unknown", billingStatus: "unknown" },
    { locator: takeLocator(root, IDS) },
  );
  assert.match(unsettledPaidJobs(root).jobs[0].reason, /Veo/);
  const lines = [];
  await runReconcileCli([], { root, log: (l) => lines.push(l) });
  assert.match(lines.join("\n"), /still unknown.*: 1\n.*can't be collected/);
  const seen = await reconcile(root, {
    resolve: () => ({ provider: providerForTake({ root }, IDS) }),
  });
  assert.equal(seen.resolved.length, 0);
});

test("a monthly limit for Veo holds for Omni until Omni has its own", () => {
  const cap = (block, env, owner) =>
    modelCapOf(modelCaps({ perModelMonthlyUsd: block }, env, owner), OMNI);
  assert.equal(cap({}), 3, "nothing set: the default");
  assert.equal(cap({ [VEO]: 1 }), 1);
  assert.equal(cap({ [VEO]: 0 }), 0);
  assert.equal(cap({ [VEO]: 30 }), 3, "it can only lower the default");
  assert.equal(cap({ [VEO]: 1, [OMNI]: 8 }), 8);
  assert.equal(cap({ [VEO]: 2 }, { JEN_MODEL_MONTHLY_BUDGET_USD: "1" }), 1);
  assert.equal(cap({ [VEO]: 1 }, {}, 5), 5, "the owner's .env sets every model's cap");
  assert.equal(configModelLimit({ perModelMonthlyUsd: { [VEO]: 1 } }, OMNI), 1);
});

test("Settings shows the inherited limit, and Veo and gpt-image-2 as no longer offered", () => {
  const cfg = { costLedger: { perModelMonthlyUsd: { [VEO]: 1, "gpt-image-2": 2 } } };
  const root = makeTempDir("retired-settings-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(cfg));
  const rows = describeModelBudgets(root, {}, catalogueModels());
  const row = (id) => rows.find((r) => r.model === id);
  assert.equal(row(OMNI).effective, 1);
  assert.notEqual(row(OMNI).source, "default");
  assert.match(row(VEO).label, /no longer offered/);
  assert.match(row("gpt-image-2").label, /no longer offered/);
});
