// Nano Banana 3 through both submit surfaces — the studio's POST /images/generate and the chat's
// art_generate_image — with a mocked CLI: the dispatched model, size and background, the stored
// PNG, the billed figure, and the opaque / no-image fallbacks. Plus quote parity and "Same as
// original" sizing. No network, no spend.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { jobQuote } from "./art-gen-job-plan.mjs";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { googleQuoteUsd } from "./lib/google-image-pricing.mjs";
import { ctxFor, GEN, post } from "./lib/sprite-studio-api-image-testkit.mjs";
import { cutout, NOW } from "./lib/sprite-studio-image-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";
import { createApprovals } from "./playdreams-mcp/approvals.mjs";
import { encodePng } from "./png-codec.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { allocateImageIds, putImage, readImage } from "./sprite-studio-collection.mjs";
import { estimateImageRequest } from "./sprite-studio-images.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { resolveOriginalSize } from "./sprite-studio-size-fit.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const NB3 = "gemini-nano-banana-3";
const KEYS = { OPENAI_API_KEY: "sk-x", GEMINI_API_KEY: "g-x" };
const cfg = resolveConfig(buildConfig(KEYS), KEYS);
const BILLED = 0.04095;
const NB3_GEN = {
  ...GEN,
  backend: "google",
  model: NB3,
  size: "832x1248",
  quality: "auto",
  background: "transparent",
};
const opaque = () => encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 255) });
const flag = (argv, f) => argv[argv.indexOf(f) + 1];

/** A fake CLI that records argv, writes `bytes` at --out and reports the provider's billed cost. */
function recordingCli(argvs, bytes = cutout(), result = {}) {
  return async ({ argv }) => {
    argvs.push(argv);
    const out = flag(argv, "--out");
    if (bytes) writeFileSync(out, bytes);
    const r = { ok: true, outPath: out, estCostUsd: 0.046, actualCostUsd: BILLED, ...result };
    return { code: r.ok ? 0 : 1, results: [r] };
  };
}

function assertNb3Argv(argv) {
  assert.equal(flag(argv, "--backend"), "google");
  assert.equal(flag(argv, "--model"), NB3);
  assert.equal(flag(argv, "--size"), "832x1248");
  assert.equal(flag(argv, "--background"), "transparent");
}

test("studio: NB3 reaches the CLI with its model, size and background; the billed figure is charged", async () => {
  const argvs = [];
  const ctx = ctxFor("nb3-studio-", { cfg, runCli: recordingCli(argvs) });
  const r = await post(ctx, NB3_GEN);
  assert.equal(r.statusCode, 202, r.body);
  assert.equal(r.json().failedCount, 0);
  assertNb3Argv(argvs[0]);
  const image = readImage(ctx.root, r.json().imageIds[0]);
  assert.equal(image.billing.usd, BILLED);
  assert.equal(costReport(ctx.root).chargedUsd, BILLED);
});

test("studio: an opaque reply to a transparent NB3 request is refused, and still charged", async () => {
  const ctx = ctxFor("nb3-studio-opaque-", { cfg, runCli: recordingCli([], opaque()) });
  const r = await post(ctx, NB3_GEN);
  assert.equal(r.json().failedCount, 1);
  assert.equal(costReport(ctx.root).chargedUsd, BILLED);
});

// The CLI reports a failed item with no billing, so the studio holds it for reconciliation rather
// than guessing either way (the CLI's own cost ledger records it at $0).
test("studio: a reply with no image stores nothing, charges nothing and asks for reconciliation", async () => {
  const cli = recordingCli([], null, {
    ok: false,
    error: "Gemini returned no image (text: blocked)",
  });
  const ctx = ctxFor("nb3-studio-none-", { cfg, runCli: cli });
  const r = await post(ctx, NB3_GEN);
  assert.equal(r.json().results[0].ok, false);
  assert.match(r.json().results[0].error, /no image/);
  assert.equal(r.json().unresolvedCount, 1);
  assert.equal(costReport(ctx.root).chargedUsd, 0);
});

test("chat: art_generate_image carries the same NB3 request and records the billed figure", async () => {
  const argvs = [];
  const base = ctxFor("nb3-chat-", { cfg, runCli: recordingCli(argvs) });
  const studio = { ...base, repoRoot: resolve(base.root, "../../../..") };
  const approvals = createApprovals({ pageKey: "p".repeat(64) });
  const { characterId, prompt, label } = GEN;
  const args = { characterId, prompt, label, backend: "google", model: NB3, size: "832x1248" };
  const call = (a) =>
    invoke("art_generate_image", a, { via: "mcp" }, { deps: { studio }, approvals });
  const first = await call({ ...args, background: "transparent" });
  let done = first;
  if (first.status === "needs_confirmation") {
    approvals.decide(first.requestId, { decision: "approve" });
    done = await call({ ...args, background: "transparent", approval_request: first.requestId });
  }
  assert.equal(done.ok, true, JSON.stringify(done));
  assertNb3Argv(argvs[0]);
  assert.equal(readImage(studio.root, done.imageIds[0]).billing.usd, BILLED);
});

test("studio and chat quote NB3 the same: image output plus estimated tokens, 2K above 1K", () => {
  const est = cfg.costLedger.pricing.googleEstimate;
  for (const size of ["1024x1024", "832x1248", "1248x832", "2048x2048", "1664x2496", "2496x1664"]) {
    const req = { backend: "google", model: NB3, size, quality: "auto" };
    const studio = estimateImageRequest(null, { ...req, count: 1, cfg }).upperBoundUsd;
    const chat = jobQuote({ ...req, prompt: "a coin" }, { studio: { cfg } }).usd;
    assert.equal(chat, studio, size);
    assert.equal(
      studio,
      googleQuoteUsd(cfg.costLedger.pricing[NB3], size, { estimate: est }),
      size,
    );
  }
  const at = (size) =>
    estimateImageRequest(null, { backend: "google", model: NB3, size, count: 1, cfg })
      .upperBoundUsd;
  assert.ok(at("2048x2048") - at("1024x1024") > 0.0167);
});

function storeWith(w, h) {
  const root = join(makeTempDir("nb3-fit-"), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  const [imageId] = allocateImageIds(root, 1, { now: NOW }).imageIds;
  putImage(root, {
    imageId,
    pngBytes: encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 9) }),
    slug: "src",
    displayName: "Src",
    source: "generated",
    billing: { status: "charged", usd: 0.04, basis: "measured" },
    w,
    h,
    now: NOW,
  });
  return { root, imageId };
}

test('"Same as original" on NB3: exact when offered, else the smallest same-aspect size that covers', () => {
  const fit = (w, h) => {
    const { root, imageId } = storeWith(w, h);
    const raw = { backend: "google", model: NB3, size: "original", fromImageId: imageId };
    return resolveOriginalSize(raw, { root, cfg }, { forEstimate: true }).fit;
  };
  assert.deepEqual(fit(832, 1248), {
    sourceSize: "832x1248",
    generatedSize: "832x1248",
    targetSize: null,
  });
  assert.equal(fit(1000, 1000).generatedSize, "1024x1024");
  assert.equal(fit(1500, 1500).generatedSize, "2048x2048");
  assert.equal(fit(3000, 3000).generatedSize, "2048x2048");
});
