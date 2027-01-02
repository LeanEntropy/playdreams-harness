// jen-generate-cli on the google path: the shared size labels resolved per model, and the
// provider's billed figure (usageMetadata) carried to the result, the log and a QA-rejected item.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGenerateReq, runBatch } from "./jen-generate-cli.mjs";

const fakeCfg = () => ({
  generation: {
    backend: "runcomfy",
    runcomfy: { apiBase: "http://rc/v1", defaultModel: "flux/dev" },
  },
  costLedger: { pricing: { runcomfy: { perImageUsd: 0.03 } } },
  secretsPresent: { runcomfy: true },
  _resolved: { runcomfyKey: "RC" },
});

test("buildGenerateReq google: the shared portrait label becomes the model's own size", () => {
  const cfg = {
    generation: { backend: "google", gemini: { model: "gemini-3-pro-image" } },
    costLedger: {},
    _resolved: {},
  };
  const at = (item) => buildGenerateReq({ prompt: "p", outPath: "o.png", ...item }, cfg).size;
  assert.equal(at({ size: "1024x1536" }), "848x1264");
  assert.equal(at({ size: "1536x1024", model: "gemini-nano-banana-3" }), "1248x832");
  assert.equal(at({ size: "2048x2048", model: "gemini-nano-banana-3" }), "2048x2048");
  assert.equal(at({ size: "1024x1536", backend: "openai" }), "1024x1536");
});

test("runBatch passes the provider's billed figure through to the result and the log", async () => {
  const lines = [];
  const summary = await runBatch([{ prompt: "a", outPath: "art/a.png", label: "a" }], fakeCfg(), {
    generate: async (req) => ({
      imagePath: req.outPath,
      success: true,
      estCostUsd: 0.046,
      actualCostUsd: 0.04095,
    }),
    log: (l) => lines.push(l),
    qa: () => null,
  });
  assert.equal(summary.results[0].actualCostUsd, 0.04095);
  assert.equal(summary.results[0].estCostUsd, 0.046);
  assert.ok(
    lines.some((l) => /billed \$0\.04\d\d/.test(l)),
    lines.join("\n"),
  );
});

test("runBatch: a QA-rejected image the provider billed carries that figure as a charge", async () => {
  const gen = async (req) => ({ imagePath: req.outPath, success: true, actualCostUsd: 0.0448 });
  const qa = () => ({ status: "fail", reason: "the subject touches the left edge" });
  const billed = await runBatch([{ prompt: "a", outPath: "art/a.png" }], fakeCfg(), {
    generate: gen,
    qa,
  });
  assert.equal(billed.results[0].ok, false);
  assert.deepEqual(billed.results[0].billing, { status: "charged", usd: 0.0448 });
  const quoted = await runBatch([{ prompt: "a", outPath: "art/a.png" }], fakeCfg(), {
    generate: async (req) => ({ imagePath: req.outPath, success: true, estCostUsd: 0.04 }),
    qa,
  });
  assert.equal(quoted.results[0].billing, undefined, "no reported figure: stays unknown");
});
