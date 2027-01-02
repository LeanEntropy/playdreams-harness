// The in-process poll loop (Task 10 driveTakes): a generate → reserve → submit → poll → succeed run
// against a stub provider drives the take to `succeeded`, books the reserved upper bound as the
// charge (this stub reports no per-call figure), and hands the finished clip to the injected extraction
// seam. No live network, $0.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ROOMY } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir, writeTestBudget } from "./lib/test-tmp.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { generateTakes } from "./sprite-studio-generate.mjs";
import { driveTakes, takeRunFields } from "./sprite-studio-generate-run.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";
import { readTakeJob } from "./sprite-studio-take-run.mjs";

const ISO = () => "2026-09-15T10:00:00.000Z";
const T0 = Date.parse(ISO());
const MODEL = "gemini-omni-1.2-flash";

function store(prefix) {
  const repo = makeTempDir(prefix);
  writeTestBudget(repo, ROOMY); // generateTakes applies the project's own limits
  const root = join(repo, STORE_REL);
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: ISO });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now: ISO });
  return root;
}

function provider() {
  const calls = { submit: [], poll: [], fetchResult: [] };
  return {
    calls,
    info: {
      providerId: "google",
      models: [
        {
          id: MODEL,
          modes: [{ durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: 0.8 }],
        },
      ],
    },
    estimateCost: () => ({ currency: "USD", upperBoundUsd: 0.8, basis: "stub" }),
    async submit() {
      calls.submit.push(1);
      return { providerJobId: "prov-1", submittedAt: ISO(), providerState: "processing" };
    },
    async poll() {
      calls.poll.push(1);
      return calls.poll.length < 2
        ? {
            state: "running",
            progress: null,
            billing: { status: "unknown", usd: null },
            error: null,
            raw: {},
          }
        : {
            state: "succeeded",
            progress: null,
            billing: { status: "charged", usd: null },
            error: null,
            raw: { url: "u" },
          };
    },
    async fetchResult(_id, dest) {
      calls.fetchResult.push(dest);
      return {
        bytes: 8,
        sha256: "abc",
        mimeType: "video/mp4",
        durationSec: 8,
        width: 1280,
        height: 720,
      };
    },
    async cancel() {
      return { ok: false };
    },
  };
}

test("generate → submit → poll → succeed: driveTakes finalizes the take and books the reserved charge", async () => {
  const root = store("ss-gen-drive-");
  const p = provider();
  const providerCtx = { fetch: () => {}, apiKey: "k" };
  const out = await generateTakes(
    root,
    {
      characterId: "goblin",
      actionId: "walk",
      model: MODEL,
      prompt: "a goblin walks",
      durationSec: 8,
      aspectRatio: "16:9",
      count: 1,
      operationId: "op_a",
      idempotencyKey: "sk_a",
      runStartedAt: "2026-09-15T00:00:00.000Z",
      now: ISO,
    },
    { provider: p, ctx: providerCtx, iso: ISO },
  );
  assert.deepEqual(out.submittedTakeIds, ["t-001"]);

  const runs = [];
  let extracted = false;
  const importFn = async () => {
    extracted = true;
    return { ok: true, extracted: true };
  };
  await driveTakes(
    root,
    [{ characterId: "goblin", actionId: "walk", takeId: "t-001" }],
    {
      provider: p,
      ctx: providerCtx,
      now: () => T0,
      iso: ISO,
      importFn,
      owner: "op_a:t-001",
      backoffMs: () => 0,
      maxProviderErrors: 3,
    },
    { delayMs: 0, sleepFn: async () => {}, record: (r) => runs.push(r) },
  );
  assert.deepEqual(
    runs.map((r) => [r.name, r.outcome]),
    [["sprite-studio-take", "ok"]],
    "one tool-run row for the take this runner drove to success",
  );

  const rec = readTakeJob(root, { characterId: "goblin", actionId: "walk", takeId: "t-001" });
  assert.equal(rec.jobState, "succeeded");
  assert.equal(rec.billingStatus, "charged");
  assert.equal(rec.actualUsd, 0.8, "figureless success books the reserved upper bound, never zero");
  assert.equal(extracted, true, "the finished clip was handed to the injected extraction seam");
  const charged = readEvents(root).filter((e) => e.kind === "charged" && e.item === "t-001");
  assert.equal(charged.length, 1);
  assert.equal(charged[0].usd, 0.8);
});

test("takeRunFields: one outcome per end state; none for a revisit or a take owned elsewhere", () => {
  assert.equal(takeRunFields({ jobState: "succeeded", done: true }), null);
  assert.equal(takeRunFields({ action: "owned-elsewhere" }), null);
  assert.deepEqual(takeRunFields({ jobState: "succeeded" }), { outcome: "ok" });
  assert.deepEqual(takeRunFields({ jobState: "failed" }), {
    outcome: "fail",
    failReason: "failed",
  });
  assert.deepEqual(takeRunFields({ jobState: "cancelled" }), {
    outcome: "other",
    failReason: "cancelled",
  });
  assert.deepEqual(takeRunFields({ jobState: null, action: "manual-reconciliation" }), {
    outcome: "other",
    failReason: "manual-reconciliation",
  });
});
