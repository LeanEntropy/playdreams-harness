// Wave 4.1: RunComfy reference/edit models through jen-generate — fixture network only, no spend.

import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateCostDetailed } from "./cost-ledger.mjs";
import { buildConfig } from "./jen-config.mjs";
import { generate, shapeRequest } from "./jen-generate.mjs";
import { resolveRefs } from "./jen-generate-cli.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { assertRunComfyRefs, refUri } from "./runcomfy-models.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const FLUX3 = "blackforestlabs/flux-3/image-edit";
const FLUX2_EDIT = "blackforestlabs/flux-2/dev/edit";
const local = (b) => ({ role: "character", mimeType: "image/png", base64: b });

function fixtureNet() {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method ?? "GET", body: opts.body, headers: opts.headers });
    if (opts.method === "POST") return { ok: true, json: async () => ({ request_id: "rq1" }) };
    if (u.endsWith("/status")) return { ok: true, json: async () => ({ status: "completed" }) };
    if (u.endsWith("/result"))
      return { ok: true, json: async () => ({ output: { images: ["https://cdn.test/out.png"] } }) };
    return { ok: true, arrayBuffer: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
  };
  return { fetch, calls };
}

const pricing = buildConfig({}).costLedger?.pricing;

test("a FLUX.3 edit with 2 refs posts the documented payload and writes a priced cost row", async () => {
  const { fetch, calls } = fixtureNet();
  const costs = [];
  const out = await generate(
    {
      backend: "runcomfy",
      model: FLUX3,
      prompt: "image 1 wearing the armour from image 2",
      size: "1024x1536",
      outPath: "art/hero.png",
      apiBase: "https://rc.test/v1",
      apiKey: "tok",
      pricing,
      noTaste: true,
      retryDelayMs: 0,
      refs: [local("QUFB"), { role: "style", url: "https://host.test/armour.png" }],
    },
    {
      fetch,
      writeFile: async () => {},
      appendCost: (row) => costs.push(row),
      appendRun: () => {},
      appendTelemetry: () => {},
      sleep: async () => {},
      tasteFingerprint: "",
    },
  );
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.url, `https://rc.test/v1/models/${FLUX3}`);
  assert.equal(post.headers.Authorization, "Bearer tok");
  const body = JSON.parse(post.body);
  assert.deepEqual(body.images, ["data:image/png;base64,QUFB", "https://host.test/armour.png"]);
  assert.match(body.prompt, /^image 1 wearing the armour from image 2/);
  assert.equal(body.aspect_ratio, "2:3");
  assert.equal(body.resolution, "1k");
  assert.equal(body.output_format, "png");
  assert.equal("image_size" in body, false);
  assert.equal("seed" in body, false);
  assert.ok(
    calls.some((c) => c.url === "https://cdn.test/out.png"),
    "downloads output.images[0]",
  );
  assert.equal(out.success, true);
  assert.equal(costs.length, 1);
  assert.equal(costs[0].model, FLUX3);
  assert.equal(costs[0].provider, "runcomfy");
  assert.equal(costs[0].outcome, "pass");
  assert.equal(costs[0].hadRefs, true);
  assert.equal(costs[0].estCostUsd, 0.055);
  assert.equal(costs[0].costBasis, "table");
});

test("flux-2 dev edit sends image_urls + image_size + seed", () => {
  const s = shapeRequest({
    backend: "runcomfy",
    model: FLUX2_EDIT,
    prompt: "p",
    size: "1536x1024",
    seed: 7,
    refs: [local("QQ=="), local("Qg==")],
  });
  assert.deepEqual(s.body, {
    prompt: "p",
    image_urls: ["data:image/png;base64,QQ==", "data:image/png;base64,Qg=="],
    image_size: "landscape_4_3",
    output_format: "png",
    seed: 7,
  });
});

test("unsupported model with refs, an edit model with none, or too many refs → clear errors", () => {
  assert.throws(
    () =>
      assertRunComfyRefs({ model: "blackforestlabs/flux-2/dev/text-to-image", refs: [local("A")] }),
    /takes no reference images — use an edit model/,
  );
  assert.throws(() => assertRunComfyRefs({ model: FLUX3, refs: [] }), /requires at least one/);
  assert.throws(
    () => assertRunComfyRefs({ model: FLUX2_EDIT, refs: Array(4).fill(local("A")) }),
    /at most 3 reference images/,
  );
  assert.throws(
    () => assertRunComfyRefs({ model: FLUX3, refs: [{ mimeType: "image/gif", base64: "A" }] }),
    /mimeType "image\/gif"/,
  );
  assert.doesNotThrow(() => assertRunComfyRefs({ model: "any/t2i", refs: [] }));
  assert.equal(refUri({ url: "https://x.test/a.png" }), "https://x.test/a.png");
});

test("CLI resolveRefs keeps refs for a runcomfy edit model (URL refs pass through) and drops them for t2i", () => {
  const item = {
    prompt: "p",
    backend: "runcomfy",
    refs: [
      { role: "character", path: "a/ref.png" },
      { role: "style", path: "https://host.test/s.png" },
    ],
  };
  const read = () => Buffer.from("PNG");
  const [kept] = resolveRefs([{ ...item, model: FLUX3 }], "runcomfy", { read, log: () => {} });
  assert.deepEqual(kept.refs[1], { role: "style", url: "https://host.test/s.png" });
  assert.equal(kept.refs[0].base64, Buffer.from("PNG").toString("base64"));
  const said = [];
  const [dropped] = resolveRefs([item], "runcomfy", {
    read,
    log: (m) => said.push(m),
    defaultModels: { runcomfy: "blackforestlabs/flux-2/dev/text-to-image" },
  });
  assert.equal("refs" in dropped, false);
  assert.match(said[0], /ignored for runcomfy blackforestlabs\/flux-2\/dev\/text-to-image/);
});

test("a runcomfy model without its own price stays on the flat rate; flux-2 edit has its own", () => {
  const model = "example/unpriced-model";
  const flat = estimateCostDetailed({ provider: "runcomfy", model, pricing });
  assert.deepEqual(flat, { estCostUsd: 0.03, basis: "flat" });
  const edit = estimateCostDetailed({ provider: "runcomfy", model: FLUX2_EDIT, pricing });
  assert.deepEqual(edit, { estCostUsd: 0.026, basis: "table" });
});
