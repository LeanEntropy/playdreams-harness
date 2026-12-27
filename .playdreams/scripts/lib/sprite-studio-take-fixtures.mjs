// Shared fixtures for the video-take lifecycle tests (sprite-studio-take-run.test.mjs and
// sprite-studio-take-resolve.test.mjs). Split out to keep each test file under the 300-line cap
// (M9). Every provider call goes through an INJECTED stub — no live network, $0.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reserve } from "../sprite-studio-budget.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { submitTake } from "../sprite-studio-take-run.mjs";
import { videoCall } from "../video-spend.mjs";
import { ROOMY } from "./generator-spend-testkit.mjs";
import { makeTempDir, writeTestBudget } from "./test-tmp.mjs";

export const IDS = { characterId: "goblin", actionId: "idle", takeId: "t-001" };
export const RUN_STARTED = "2026-09-15T00:00:00.000Z";
export const ISO = () => "2026-09-15T10:00:00.000Z";
export const PRICE = 0.8; // the 8s mode-table upper bound

// A store in a temp project with a roomy budget: the real adapters spend only within one.
export function store(prefix) {
  const repo = makeTempDir(prefix);
  writeTestBudget(repo, ROOMY);
  const root = join(repo, STORE_REL);
  mkdirSync(join(root, "tmp"), { recursive: true });
  return root;
}

// One reservation for one take, exactly as Task 10's endpoint would leave the ledger before the
// lifecycle runs. worstCaseUsd is the mode-table upper bound.
export function reserveOne(
  root,
  {
    operationId = "op_1",
    idempotencyKey = "sk_a",
    worstCaseUsd = PRICE,
    provider = SUBMIT_OPTS.providerId,
    request = REQUEST,
  } = {},
) {
  return reserve(root, {
    operationId,
    idempotencyKey,
    count: 1,
    worstCaseUsd,
    calls: [[videoCall(provider, request)]], // what the adapter may draw on, as generateTakes lists it
    allocate: () => [IDS.takeId],
    runStartedAt: RUN_STARTED,
    now: ISO,
  });
}

export const REQUEST = {
  modelId: "gemini-omni-1.2-flash",
  prompt: "a goblin walks, on a solid magenta background",
  durationSec: 8,
  resolution: "720p",
  aspectRatio: "16:9",
  conditioning: "start",
  clientRequestId: "crq_1",
};

export const SUBMIT_OPTS = {
  operationId: "op_1",
  clientRequestId: "crq_1",
  idempotencyKey: "sk_a",
  request: REQUEST,
  estimatedUsd: PRICE,
  reservedUsd: PRICE,
  providerId: "google",
  modelId: REQUEST.modelId,
  promptSha256: "deadbeef",
};

// A configurable stub provider. Each method records its calls so a test can prove a submit did or
// did NOT happen. No network, no filesystem except fetchResult which writes the destination.
export function stubProvider(overrides = {}) {
  const calls = { submit: [], poll: [], fetchResult: [], cancel: [] };
  return {
    calls,
    async submit(req, ctx) {
      calls.submit.push({ req, ctx });
      if (overrides.submit) return overrides.submit(req, ctx);
      return { providerJobId: "prov-9", submittedAt: ISO(), providerState: "processing" };
    },
    async poll(id, ctx) {
      calls.poll.push({ id, ctx });
      if (overrides.poll) return overrides.poll(id, ctx, calls.poll.length);
      return {
        state: "running",
        progress: null,
        error: null,
        billing: { status: "unknown", usd: null },
        raw: {},
      };
    },
    async fetchResult(id, dest, ctx) {
      calls.fetchResult.push({ id, dest, ctx });
      if (overrides.fetchResult) return overrides.fetchResult(id, dest, ctx);
      writeFileSync(dest, "MP4BYTES");
      return {
        bytes: 8,
        sha256: "abc123",
        mimeType: "video/mp4",
        durationSec: 8,
        width: 1280,
        height: 720,
      };
    },
    async cancel(id, ctx) {
      calls.cancel.push({ id, ctx });
      if (overrides.cancel) return overrides.cancel(id, ctx);
      return { ok: false, reason: "the provider cannot cancel an in-flight generation" };
    },
    info: { providerId: "google" },
  };
}

// A deps bundle with a controllable clock; ms clock for scheduling/timeout, iso for stamps.
export function deps(provider, over = {}) {
  const importFn = over.importFn ?? (async () => ({ ok: true }));
  return {
    provider,
    ctx: { fetch: () => {}, apiKey: "k" },
    now: over.now ?? (() => Date.parse(ISO())),
    iso: over.iso ?? ISO,
    importFn,
    timeoutMs: over.timeoutMs ?? 15 * 60_000,
    maxProviderErrors: over.maxProviderErrors ?? 3,
    owner: over.owner ?? "crq_1",
    backoffMs: over.backoffMs ?? (() => 1_000),
    leaseTtlMs: over.leaseTtlMs ?? 60_000,
    heartbeatMs: over.heartbeatMs ?? 3_600_000,
  };
}

export async function submitted(root, provider, d) {
  reserveOne(root);
  return submitTake(root, IDS, SUBMIT_OPTS, d ?? deps(provider));
}
