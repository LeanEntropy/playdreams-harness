import assert from "node:assert/strict";
import { test } from "node:test";
import { desloppify } from "./jen-generate.mjs";
import { enterBudgetProject, withHeldItem } from "./lib/generator-spend-testkit.mjs";

// As the child of an approved job holding `usd` for exactly this request.
const heldGenerate = (usd, req, deps) => withHeldItem(usd, req, () => generate(req, deps));
enterBudgetProject(); // generate() holds every run to a real budget

test("desloppify strips slop tokens and appends 64px readability", () => {
  const out = desloppify("a knight, 8K, masterpiece, ultra-detailed, by Greg Rutkowski", {
    palette: ["#2b2b2b", "#c0392b"],
  });
  assert.ok(!/8K|masterpiece|ultra-detailed|Greg Rutkowski/i.test(out));
  assert.match(out, /readable at 64px/i);
  assert.match(out, /#2b2b2b/);
});

test("desloppify is idempotent on clean prompts", () => {
  const clean = "a knight, flat vector, limited palette, readable at 64px";
  assert.equal(desloppify(clean, {}).includes("readable at 64px"), true);
});

// shapePrompt is imported further down (ESM imports hoist, so these run against it fine).
// The end-to-end guard on the regression this pairing creates: openai stopped chroma-keying, so if
// the shaped prompt still asks for a background the author gets an opaque sprite and nothing fixes it.
test("shapePrompt: a NATIVE-alpha request drops the background clause; a flat-key one names it", () => {
  const args = { assetType: "sprite", flatKeyColor: "#00FF00" };
  const native = shapePrompt("a knight", {
    family: "gpt-image-2",
    alphaStrategy: "native",
    ...args,
  });
  assert.doesNotMatch(native, /background/i, "native alpha must ask for NO background");
  assert.match(native, /single subject, centered/); // the rest of the recipe survives
  // Including gpt-image-2: an openai request on a non-native model IS a flat-key request.
  for (const family of ["flux", "nano-banana", "gpt-image-2"]) {
    const p = shapePrompt("a knight", { family, alphaStrategy: "flat-key", ...args });
    assert.match(p, /solid #00FF00 background/, `${family} must keep + name the flat key`);
  }
});

test("shapePrompt: with no alpha strategy every family keeps its background clause", () => {
  for (const family of ["gpt-image-2", "flux", "nano-banana"])
    assert.match(shapePrompt("a knight", { family, assetType: "sprite" }), /plain flat background/);
});

import { shapeRequest } from "./jen-generate.mjs";

test("shapeRequest runcomfy uses image_size enum, not aspect_ratio", () => {
  const r = shapeRequest({ backend: "runcomfy", prompt: "x", size: "1024x1024", model: "m" });
  assert.equal(r.url.endsWith("/models/m"), true);
  assert.equal(r.body.image_size, "square_hd");
  assert.equal("aspect_ratio" in r.body, false);
});

test("shapeRequest openai gpt-image-2 asks for NATIVE transparency when requested", () => {
  const r = shapeRequest({
    backend: "openai",
    prompt: "hero",
    size: "1024x1536",
    quality: "high",
    transparency: true,
  });
  assert.equal(r.url.endsWith("/v1/images/generations"), true);
  assert.equal(r.body.background, "transparent");
  assert.equal(r.body.model, DEFAULT_OPENAI_IMAGE_MODEL);
  // jpeg is REJECTED with a transparent background; png/webp are the only alpha-carrying formats.
  assert.equal(r.body.output_format, "png");
});

test("shapeRequest: with no --model the openai request defaults to gpt-image-2.5-flare", () => {
  const r = shapeRequest({ backend: "openai", prompt: "hero", size: "1024x1024" });
  // Both assertions on purpose: one pins the VALUE the operator gets, the other pins that the
  // shaper reads the shared constant instead of keeping a fifth private copy of it.
  assert.equal(r.body.model, "gpt-image-2.5-flare");
  assert.equal(r.body.model, DEFAULT_OPENAI_IMAGE_MODEL);
});

test("shapeRequest: an explicit --model gpt-image-2 still pins the old model, fully shaped", () => {
  // The migration escape hatch. The default flip is intentional and breaking; this is the one flag
  // that undoes it, so it gets a regression test rather than a sentence in a changelog.
  const r = shapeRequest({
    backend: "openai",
    prompt: "a knight",
    model: "gpt-image-2",
    size: "1024x1536",
    quality: "high",
    assetType: "sprite",
  });
  assert.equal(r.body.model, "gpt-image-2");
  // gpt-image-2 400s on background:"transparent", so a sprite on it is FLAT-KEY: an explicit opaque
  // backdrop to key out afterwards, with the rest of the GPT-image parameters still sent.
  assert.equal(r.body.background, "opaque");
  assert.equal(r.body.output_format, "png");
  assert.equal(r.body.quality, "high");
});

test("shapeRequest openai stays EXPLICITLY opaque without transparency (never 'auto')", () => {
  const r = shapeRequest({ backend: "openai", prompt: "store icon", size: "1024x1024" });
  assert.equal(r.body.background, "opaque");
  assert.equal(r.body.output_format, "png");
});

test("shapeRequest openai edits op is MULTIPART with one image[] part per ref, same values", () => {
  const r = shapeRequest({
    backend: "openai",
    prompt: "hero",
    transparency: true,
    model: "gpt-image-2.5-flare",
    refs: [
      { role: "character", base64: "AAAA", mimeType: "image/png" },
      { role: "pose", base64: "BBBB", mimeType: "image/webp" },
    ],
  });
  assert.equal(r.op, "edits");
  assert.equal(r.url.endsWith("/v1/images/edits"), true);
  // The transport is the whole point: a JSON body would be silently ignored by /images/edits.
  assert.equal(r.body, undefined);
  assert.ok(r.form instanceof FormData);
  assert.equal(r.form.getAll("image[]").length, 2);
  assert.equal(r.form.get("model"), "gpt-image-2.5-flare");
  assert.equal(r.form.get("prompt"), "hero");
  assert.equal(r.form.get("background"), "transparent");
  assert.equal(r.form.get("output_format"), "png");
  assert.equal(r.form.getAll("image[]")[1].type, "image/webp");
  // No Content-Type: undici owns the multipart boundary.
  assert.equal(r.headers["Content-Type"], undefined);
});

test("shapeRequest openai WITHOUT refs still shapes a JSON body (generations, unchanged)", () => {
  const r = shapeRequest({ backend: "openai", prompt: "hero", model: "gpt-image-2" });
  assert.equal(r.op, "generations");
  assert.equal(r.url.endsWith("/v1/images/generations"), true);
  assert.equal(r.form, undefined);
  assert.equal(r.body.prompt, "hero");
  assert.equal(r.body.background, "opaque");
});

import { pollRunComfy } from "./jen-generate.mjs";

test("pollRunComfy resolves on completed", async () => {
  const seq = ["in_queue", "in_progress", "completed"];
  let i = 0;
  const out = await pollRunComfy("r1", {
    fetchStatus: async () => ({ status: seq[i++] }),
    fetchResult: async () => ({ output: { image: "http://x/y.png", seed: 7 } }),
    sleep: async () => {},
    timeoutMs: 1000,
  });
  assert.equal(out.output.image, "http://x/y.png");
});

test("pollRunComfy throws on cancelled (not 'failed')", async () => {
  await assert.rejects(
    pollRunComfy("r1", {
      fetchStatus: async () => ({ status: "cancelled" }),
      fetchResult: async () => ({}),
      sleep: async () => {},
      timeoutMs: 1000,
    }),
    /cancelled/,
  );
});

import { generate } from "./jen-generate.mjs";

test("generate dryRun returns estimate, writes nothing, no ledger", async () => {
  let wrote = 0,
    costLines = 0;
  const res = await generate(
    {
      backend: "openai",
      model: "gpt-image-2.5-flare",
      prompt: "hero, 8K masterpiece",
      size: "1024x1536",
      quality: "high",
      transparency: true,
      dryRun: true,
      pricing: { "gpt-image-2.5-flare": { "1024x1536": { high: 0.165 } } },
      artDirection: { palette: ["#111"] },
    },
    {
      writeFile: async () => {
        wrote++;
      },
      appendCost: () => {
        costLines++;
      },
      appendRun: () => {},
      fetch: async () => {
        throw new Error("no network in dryRun");
      },
      now: () => "T",
      sleep: async () => {},
    },
  );
  assert.equal(res.estCostUsd, 0.165);
  // openai returns REAL alpha now — chroma-keying it afterwards would eat the subject.
  assert.equal(res.needsBgRemoval, false);
  assert.equal(wrote, 0);
  assert.equal(costLines, 0);
});

import { classifyRunComfyResult, correctImagePath, sniffImageFormat } from "./jen-generate.mjs";

const bytesOf = (...b) => Buffer.from([...b, ...new Array(12).fill(0)]);

test("sniffImageFormat reads magic bytes (FLUX returns JPEG even when png requested)", () => {
  assert.equal(sniffImageFormat(bytesOf(0x89, 0x50, 0x4e, 0x47)), "png");
  assert.equal(sniffImageFormat(bytesOf(0xff, 0xd8, 0xff)), "jpeg");
  assert.equal(sniffImageFormat(bytesOf(0x47, 0x49, 0x46, 0x38)), "gif");
  assert.equal(
    sniffImageFormat(Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    "webp",
  );
  assert.equal(sniffImageFormat(bytesOf(0x00, 0x01)), null);
  assert.equal(sniffImageFormat(Buffer.from([1, 2])), null); // too short
});

test("correctImagePath rewrites the extension only when it disagrees with the real bytes", () => {
  assert.equal(correctImagePath("/a/x.png", "jpeg"), "/a/x.jpg"); // the bug: jpeg bytes under .png
  assert.equal(correctImagePath("/a/x.png", "png"), "/a/x.png"); // already correct -> no-op
  assert.equal(correctImagePath("/a/x.jpg", "jpeg"), "/a/x.jpg"); // .jpg already matches jpeg
  assert.equal(correctImagePath("/a/x.jpeg", "jpeg"), "/a/x.jpeg");
  assert.equal(correctImagePath("/a/x", "jpeg"), "/a/x.jpg"); // no extension -> append
  assert.equal(correctImagePath("/a/x.png", null), "/a/x.png"); // unknown fmt -> leave alone
});

test("classifyRunComfyResult: ok / completed-but-empty / failed-with-code are distinguished", () => {
  assert.deepEqual(classifyRunComfyResult({ output: { image: "http://x/y" } }), {
    ok: true,
    state: "ok",
    image: "http://x/y",
    errorCode: null,
    reason: "",
  });
  const empty = classifyRunComfyResult({ output: {} });
  assert.equal(empty.ok, false);
  assert.equal(empty.state, "empty");
  assert.equal(empty.retryable, true);
  const failed = classifyRunComfyResult({
    status: "failed",
    error: { code: 3043, message: "Internal server error" },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.state, "failed");
  assert.equal(failed.errorCode, 3043);
  assert.equal(failed.retryable, true);
});

// ── runcomfy live path via generate(): routed mock fetch ──
function rcFetch({ statuses, results, imageBytes }) {
  let si = 0,
    ri = 0;
  return async (url, opts) => {
    const u = String(url);
    if (opts?.method === "POST" && u.includes("/models/"))
      return { ok: true, json: async () => ({ request_id: "req-1" }) };
    if (u.includes("/status"))
      return {
        ok: true,
        json: async () => ({ status: statuses[Math.min(si++, statuses.length - 1)] }),
      };
    if (u.includes("/result"))
      return { ok: true, json: async () => results[Math.min(ri++, results.length - 1)] };
    return { ok: true, arrayBuffer: async () => imageBytes }; // image download
  };
}
const rcReq = (over = {}) => ({
  backend: "runcomfy",
  model: "blackforestlabs/flux-2/dev/text-to-image",
  size: "1024x1024",
  outPath: "/tmp/x.png",
  apiBase: "http://rc",
  apiKey: "k",
  pricing: {},
  retryDelayMs: 0,
  ...over,
});

test("generate(runcomfy): JPEG bytes are written under a corrected .jpg path", async () => {
  let written = "";
  const res = await generate(rcReq(), {
    fetch: rcFetch({
      statuses: ["completed"],
      results: [{ output: { image: "http://img/p" } }],
      imageBytes: Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0]),
    }),
    writeFile: async (p) => {
      written = p;
    },
    appendCost: () => {},
    appendRun: () => {},
    sleep: async () => {},
    now: () => "T",
  });
  assert.equal(written, "/tmp/x.jpg");
  assert.equal(res.imagePath, "/tmp/x.jpg");
  assert.equal(res.success, true);
});

test("generate(runcomfy): an accepted job that fails 3043 is NOT resubmitted, attempts left or not", async () => {
  let submits = 0;
  const inner = rcFetch({
    statuses: ["completed"],
    results: [{ status: "failed", error: { code: 3043 } }, { output: { image: "http://img/p" } }],
    imageBytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  });
  await assert.rejects(
    generate(rcReq({ maxAttempts: 3 }), {
      fetch: async (url, init = {}) => {
        if (init.method === "POST") submits++;
        return inner(url, init);
      },
      writeFile: async () => {},
      appendCost: () => {},
      appendRun: () => {},
      sleep: async () => {},
      now: () => "T",
    }),
    /RunComfy request \S+ \(primary token\) was accepted and then failed/,
  );
  assert.equal(submits, 1);
});

test("generate(runcomfy): a job that fails after acceptance keeps its estimate, never $0", async () => {
  const costRows = [];
  await assert.rejects(
    generate(rcReq({ maxAttempts: 1, pricing: PRICING }), {
      fetch: rcFetch({
        statuses: ["completed"],
        results: [{ status: "failed", error: { code: 3043 } }],
        imageBytes: Buffer.from([]),
      }),
      writeFile: async () => {},
      appendCost: (r) => costRows.push(r),
      appendRun: () => {},
      sleep: async () => {},
      now: () => "T",
    }),
  );
  assert.equal(costRows.length, 1);
  assert.equal(costRows[0].outcome, "fail");
  assert.equal(costRows[0].actualCostUsd, undefined, "the provider accepted it and may bill");
  assert.ok(costRows[0].estCostUsd > 0, "so the estimate counts against the budget");
});

import { shapePrompt } from "./jen-generate.mjs";

const AD = { palette: ["#2b2b2b", "#c0392b"], artStyle: "flat vector", visualVibe: "cozy" };

test("shapePrompt: generic + sdxl stay byte-for-byte equal to desloppify (bare base)", () => {
  const p = "a knight, 8K masterpiece";
  assert.equal(shapePrompt(p, { family: "generic", artDirection: AD }), desloppify(p, AD));
  assert.equal(shapePrompt(p, { family: "sdxl", artDirection: AD }), desloppify(p, AD));
});

test("shapePrompt: flux is a natural-language family — gains style + recipe, at parity with gpt-image-2", () => {
  assert.match(
    shapePrompt("a knight", { family: "flux", artDirection: AD }),
    /style: flat vector, cozy/,
  );
  const a = shapePrompt("a goblin", { family: "flux", artDirection: AD, assetType: "sprite" });
  const b = shapePrompt("a goblin", {
    family: "gpt-image-2",
    artDirection: AD,
    assetType: "sprite",
  });
  assert.equal(a, b);
});

test("shapePrompt gpt-image-2 appends bounded style after the desloppify base", () => {
  const out = shapePrompt("a knight", { family: "gpt-image-2", artDirection: AD });
  assert.match(out, /readable at 64px/i);
  assert.match(out, /#2b2b2b/);
  assert.match(out, /style: flat vector, cozy/);
});

test("shapePrompt gpt-image-2 with assetType appends recipe clauses", () => {
  const out = shapePrompt("a healing potion", {
    family: "gpt-image-2",
    artDirection: AD,
    assetType: "icon",
  });
  assert.match(out, /single flat icon, centered, bold simple silhouette/);
  assert.match(out, /no text, minimal detail/);
});

test("shapePrompt gpt-image-2 omits style when art-direction has none", () => {
  const out = shapePrompt("a knight", {
    family: "gpt-image-2",
    artDirection: { palette: ["#111"] },
  });
  assert.ok(!/style:/.test(out));
});

test("shapePrompt throws on an unknown asset-type", () => {
  assert.throws(
    () => shapePrompt("x", { family: "gpt-image-2", artDirection: AD, assetType: "spritez" }),
    /unknown --asset-type/,
  );
});

test("generate() threads assetType into the shaped prompt (dryRun, validates before returning)", async () => {
  await assert.rejects(
    generate(
      {
        backend: "openai",
        model: "gpt-image-2",
        prompt: "x",
        size: "1024x1024",
        assetType: "nope",
        dryRun: true,
        pricing: {},
        artDirection: AD,
      },
      {
        fetch: async () => {
          throw new Error("no network in dryRun");
        },
      },
    ),
    /unknown --asset-type/,
  );
});

test("shapePrompt: a recipe-less family (generic) with a valid asset-type is a no-op (== desloppify)", () => {
  const p = "a knight";
  assert.equal(
    shapePrompt(p, { family: "generic", artDirection: AD, assetType: "sprite" }),
    desloppify(p, AD),
  );
});

test("shapeRequest google: generateContent URL + x-goog-api-key + IMAGE modality + refs parts", () => {
  const r = shapeRequest({
    backend: "google",
    model: "gemini-3-pro-image",
    size: "848x1264",
    prompt: "a knight",
    apiKey: "k",
    refs: [{ role: "pose", mimeType: "image/png", base64: "AAAA" }],
  });
  assert.equal(r.url.endsWith("/v1beta/models/gemini-3-pro-image:generateContent"), true);
  assert.equal(r.headers["x-goog-api-key"], "k");
  assert.deepEqual(r.body.generationConfig.responseModalities, ["IMAGE"]);
  assert.equal(r.body.generationConfig.imageConfig.aspectRatio, "2:3");
  assert.equal(r.body.generationConfig.imageConfig.imageSize, "1K");
  assert.equal(r.body.contents[0].parts.length, 2);
  assert.equal(r.body.contents[0].parts[1].inline_data.data, "AAAA");
});

test("generate(google) dryRun: estimate + needsBgRemoval", async () => {
  const res = await generate(
    {
      backend: "google",
      model: "gemini-3-pro-image",
      prompt: "a knight",
      size: "1024x1024",
      transparency: true,
      dryRun: true,
      pricing: { "gemini-3-pro-image": { perImageUsd: 0.139 } },
      artDirection: AD,
      assetType: "sprite",
    },
    {
      fetch: async () => {
        throw new Error("no network in dryRun");
      },
    },
  );
  assert.equal(res.estCostUsd, 0.139);
  assert.equal(res.needsBgRemoval, true);
});

test("generate(google) live: base64 inline_data decoded + written", async () => {
  const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).toString("base64");
  let written = "";
  const res = await generate(
    {
      backend: "google",
      model: "gemini-3-pro-image",
      prompt: "x",
      size: "1024x1024",
      outPath: "/tmp/n.png",
      pricing: {},
    },
    {
      fetch: async () => ({
        ok: true,
        json: async () => ({
          candidates: [
            { content: { parts: [{ inline_data: { mime_type: "image/png", data: pngB64 } }] } },
          ],
        }),
      }),
      writeFile: async (p) => {
        written = p;
      },
      appendCost: () => {},
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  assert.equal(written, "/tmp/n.png");
  assert.equal(res.success, true);
});

test("generate(google) live: text-only (no image) response throws", async () => {
  await assert.rejects(
    generate(
      {
        backend: "google",
        model: "gemini-3-pro-image",
        prompt: "x",
        size: "1024x1024",
        outPath: "/tmp/n.png",
        pricing: {},
      },
      {
        fetch: async () => ({
          ok: true,
          json: async () => ({ candidates: [{ content: { parts: [{ text: "I can't" }] } }] }),
        }),
        writeFile: async () => {},
        appendCost: () => {},
        appendRun: () => {},
        now: () => "T",
        sleep: async () => {},
      },
    ),
    /Gemini returned no image/,
  );
});

test("generate(runcomfy): a stuck job times out once within the budget, never requeued", async () => {
  // A reachable-but-stuck backend: the job never finishes. One submit, one poll window capped by
  // totalBudgetMs, then a clear error — never maxAttempts x timeoutMs of paid resubmits.
  let t = 0;
  const clock = () => {
    const v = t;
    t += 1000;
    return v;
  };
  let attempts = 0;
  let submits = 0;
  const inner = rcFetch({ statuses: ["in_queue"], results: [{}], imageBytes: Buffer.from([]) });
  await assert.rejects(
    generate(rcReq({ maxAttempts: 8, timeoutMs: 5000, totalBudgetMs: 3000 }), {
      fetch: async (url, init = {}) => {
        if (init.method === "POST") submits++;
        return inner(url, init);
      },
      writeFile: async () => {
        attempts++;
      },
      appendCost: () => {},
      appendRun: () => {},
      sleep: async () => {},
      now: () => "T",
      clock,
    }),
    /was accepted and then failed: RunComfy request \S+ timed out after 3000ms/,
  );
  assert.equal(attempts, 0);
  assert.equal(submits, 1);
});

test("generate(runcomfy): a healthy call inside the budget still succeeds", async () => {
  const res = await generate(rcReq({ maxAttempts: 3, totalBudgetMs: 10000 }), {
    fetch: rcFetch({
      statuses: ["completed"],
      results: [{ output: { image: "http://img/p" } }],
      imageBytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    }),
    writeFile: async () => {},
    appendCost: () => {},
    appendRun: () => {},
    sleep: async () => {},
    now: () => "T",
    clock: () => 0,
  });
  assert.equal(res.success, true);
});

test("shapeRequest: the recipe decides the background — sprite transparent, icon opaque", () => {
  const mk = (extra) => shapeRequest({ backend: "openai", prompt: "p", ...extra });
  assert.equal(mk({ assetType: "sprite" }).body.background, "transparent");
  assert.equal(mk({ assetType: "character" }).body.background, "transparent");
  assert.equal(mk({ assetType: "icon" }).body.background, "opaque");
  assert.equal(mk({ assetType: "background" }).body.background, "opaque");
  assert.equal(mk({}).body.background, "opaque"); // unspecified stays conservative
  // Explicit override wins both ways; "auto" is never produced.
  assert.equal(mk({ assetType: "sprite", background: "opaque" }).body.background, "opaque");
  assert.equal(mk({ assetType: "icon", background: "transparent" }).body.background, "transparent");
});

test("shapeRequest: a transparent request accepts png ONLY — jpeg and webp both throw", () => {
  const mk = (extra) => shapeRequest({ backend: "openai", prompt: "p", ...extra });
  assert.throws(() => mk({ assetType: "sprite", outputFormat: "jpeg" }), /cannot carry alpha/);
  // webp carries alpha and is STILL refused: finishNativeAlpha (the only place the fully-opaque
  // check and the Godot-crash margin crop can run) decodes PNG, so a transparent webp silently lost
  // both — the decode threw and the catch handed the untouched bytes straight back.
  assert.throws(
    () => mk({ assetType: "sprite", outputFormat: "webp" }),
    /carries alpha, but the harness cannot verify or crop it/,
  );
  // Nothing changes for an OPAQUE request: no alpha to verify, no dead margin to crop.
  assert.equal(mk({ assetType: "icon", outputFormat: "jpeg" }).body.output_format, "jpeg");
  assert.equal(mk({ assetType: "icon", outputFormat: "webp" }).body.output_format, "webp");
});

test("shapeRequest: a non-GPT-image openai model gets NO background/output_format (would 400)", () => {
  const r = shapeRequest({
    backend: "openai",
    prompt: "p",
    model: "no-such-image-model",
    assetType: "sprite",
  });
  assert.equal("background" in r.body, false);
  assert.equal("output_format" in r.body, false);
  assert.equal(r.body.model, "no-such-image-model");
});

test("generate: needsBgRemoval is true for EVERY backend without native alpha", async () => {
  const run = (extra) =>
    generate(
      { prompt: "a knight", size: "1024x1024", assetType: "sprite", dryRun: true, ...extra },
      {
        fetch: async () => {
          throw new Error("no network in dryRun");
        },
      },
    );
  assert.equal((await run({ backend: "openai" })).needsBgRemoval, false); // native alpha
  assert.equal(
    (await run({ backend: "openai", model: "no-such-image-model" })).needsBgRemoval,
    true,
  );
  // comfyui-local carries a workflow because the dry run now enforces the same preconditions the
  // live call does, and a workflow-less comfyui-local request is one the live call always refuses.
  for (const backend of ["google", "runcomfy", "comfyui-local"])
    assert.equal(
      (await run({ backend, workflow: backend === "comfyui-local" ? { nodes: {} } : undefined }))
        .needsBgRemoval,
      true,
      `${backend} must be told to key`,
    );
  // Opaque asks for no cutout at all, so nothing needs removing.
  assert.equal((await run({ backend: "runcomfy", background: "opaque" })).needsBgRemoval, false);
});

import { buildConfig, DEFAULT_OPENAI_IMAGE_MODEL, PRICING } from "./jen-config.mjs";
// ── The prompt actually SENT: the one place the prompt path and the body path must agree ──
import { encodePng } from "./png-codec.mjs";

// A 2x2 PNG with real alpha, so the native path's finishNativeAlpha has something valid to read.
const alphaPng = () => {
  const data = Buffer.alloc(16, 0);
  data[3] = 255;
  return encodePng({ width: 2, height: 2, data });
};

// Run the LIVE openai path against a mock fetch and return the prompt string that went out.
async function sentPrompt(req) {
  let body = null;
  await heldGenerate(
    0.01,
    { backend: "openai", prompt: "a knight", size: "1024x1024", outPath: "/tmp/x.png", ...req },
    {
      fetch: async (_url, opts) => {
        body = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ data: [{ b64_json: alphaPng().toString("base64") }] }),
        };
      },
      writeFile: async () => {},
      appendCost: () => {},
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  return body.prompt;
}

test("generate(openai): a NON-native model gets a flat-key prompt, not a native one", async () => {
  // The silent failure: prompt shaping asked the FAMILY (openai -> gpt-image-2 -> "native") while
  // the body asked the MODEL. A non-allowlisted id got a prompt with the background clause dropped,
  // a body with no background field, needsBgRemoval:true, and a keyer told to strip a colour the
  // prompt never named — so the keyer removed nothing and the sprite shipped with its background.
  // The id is deliberately fictional: the rule is the allowlist, not any one model.
  const native = await sentPrompt({ model: "gpt-image-2.5-flare", assetType: "sprite" });
  const legacy = await sentPrompt({
    model: "no-such-image-model",
    assetType: "sprite",
    flatKeyColor: "#00FF00",
  });
  assert.doesNotMatch(native, /background/i, "native alpha asks for no background");
  assert.match(legacy, /solid #00FF00 background/, "a non-native model must NAME the key colour");
  assert.notEqual(native, legacy, "two different mechanisms cannot share one prompt");
});

test("generate(openai): the prompt and the body agree on the mechanism, per model", async () => {
  let body = null;
  const run = (over) =>
    heldGenerate(
      0.01,
      {
        backend: "openai",
        prompt: "a knight",
        size: "1024x1024",
        outPath: "/tmp/x.png",
        assetType: "sprite",
        flatKeyColor: "#00FF00",
        ...over,
      },
      {
        fetch: async (_u, o) => {
          body = JSON.parse(o.body);
          return {
            ok: true,
            json: async () => ({ data: [{ b64_json: alphaPng().toString("base64") }] }),
          };
        },
        writeFile: async () => {},
        appendCost: () => {},
        appendRun: () => {},
        now: () => "T",
        sleep: async () => {},
      },
    );
  // Native: the body ASKS for alpha, so the prompt must not describe a background.
  let res = await run({ model: "gpt-image-2.5-flare" });
  assert.equal(body.background, "transparent");
  assert.equal(res.needsBgRemoval, false);
  assert.doesNotMatch(body.prompt, /background/i);
  // Flat key: the body cannot ask for alpha (a non-allowlisted id 400s on the field), so the PROMPT
  // must carry the contract instead — and the caller is told to key exactly that colour back out.
  res = await run({ model: "no-such-image-model" });
  assert.equal("background" in body, false);
  assert.equal(res.needsBgRemoval, true);
  assert.match(body.prompt, /solid #00FF00 background/);
});

test("generate dryRun VALIDATES the request it is standing in for", async () => {
  // A dry run is the pre-spend check; returning before any shaping made it report success on a
  // request the live call rejects outright.
  const dry = (over) =>
    generate(
      {
        backend: "openai",
        model: "gpt-image-2",
        prompt: "a knight",
        size: "1024x1024",
        dryRun: true,
        pricing: {},
        ...over,
      },
      {
        fetch: async () => {
          throw new Error("no network in dryRun");
        },
      },
    );
  await assert.rejects(dry({ assetType: "sprite", outputFormat: "jpeg" }), /cannot carry alpha/);
  await assert.rejects(
    dry({ assetType: "sprite", outputFormat: "webp" }),
    /cannot verify or crop it/,
  );
  await assert.rejects(dry({ backend: "nope" }), /Unknown backend/);
  // Everything the live call accepts still dry-runs clean — the gate rejects, it does not block.
  assert.equal((await dry({ assetType: "sprite" })).success, true);
  assert.equal((await dry({ assetType: "icon", outputFormat: "jpeg" })).success, true);
});

test("generate: an unpriceable spend reaches the ledger as UNKNOWN, not $0", async () => {
  const rows = [];
  const req = {
    backend: "openai",
    model: "no-such-image-model",
    prompt: "a knight",
    size: "1024x1024",
    quality: "high",
    outPath: "/tmp/x.png",
    pricing: { "gpt-image-2": { "1024x1024": { high: 0.211 } } },
  };
  // Only a job a human approved at a declared price can hold a reservation for one.
  const res = await heldGenerate(0.2, req, {
    fetch: async () => ({
      ok: true,
      json: async () => ({ data: [{ b64_json: alphaPng().toString("base64") }] }),
    }),
    writeFile: async () => {},
    appendCost: (r) => rows.push(r),
    appendRun: () => {},
    now: () => "T",
    sleep: async () => {},
  });
  assert.equal(res.estCostUsd, null, "no price means UNKNOWN — 0 is a false claim about money");
  assert.equal(rows[0].estCostUsd, null);
  assert.equal(rows[0].costBasis, "unknown");
  // Declaring the figure makes the same spend representable, and marks it as the operator's number.
  const rows2 = [];
  await heldGenerate(
    0.01,
    {
      backend: "openai",
      model: "no-such-image-model",
      prompt: "a knight",
      size: "1024x1024",
      quality: "high",
      outPath: "/tmp/x.png",
      pricing: {},
      declaredUnitCostUsd: 0.04,
    },
    {
      fetch: async () => ({
        ok: true,
        json: async () => ({ data: [{ b64_json: alphaPng().toString("base64") }] }),
      }),
      writeFile: async () => {},
      appendCost: (r) => rows2.push(r),
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  assert.equal(rows2[0].estCostUsd, 0.04);
  assert.equal(rows2[0].costBasis, "declared");
});

test("shapeRequest: the png-only rule holds for EVERY openai model, not just native-alpha ones", async () => {
  // It used to sit below the capability branch, so a non-allowlisted model returned first and the
  // format was never checked — the caller asked for webp, was told nothing, and got png.
  for (const model of ["gpt-image-2", "no-such-image-model"]) {
    assert.throws(
      () =>
        shapeRequest({
          backend: "openai",
          model,
          prompt: "p",
          assetType: "sprite",
          outputFormat: "webp",
        }),
      /cannot verify or crop it/,
      `${model} must refuse webp on a transparent request`,
    );
    assert.throws(
      () =>
        shapeRequest({
          backend: "openai",
          model,
          prompt: "p",
          assetType: "sprite",
          outputFormat: "jpeg",
        }),
      /cannot carry alpha/,
      `${model} must refuse jpeg on a transparent request`,
    );
  }
  // An opaque request is unaffected on both.
  assert.equal(
    shapeRequest({ backend: "openai", prompt: "p", assetType: "icon", outputFormat: "webp" }).body
      .output_format,
    "webp",
  );
  assert.doesNotThrow(() =>
    shapeRequest({
      backend: "openai",
      model: "no-such-image-model",
      prompt: "p",
      assetType: "icon",
      outputFormat: "webp",
    }),
  );
});

test("generate dryRun enforces the live-only preconditions it can decide without a network", async () => {
  const dry = (over) =>
    generate(
      { prompt: "a knight", size: "1024x1024", dryRun: true, pricing: {}, ...over },
      {
        fetch: async () => {
          throw new Error("no network in dryRun");
        },
      },
    );
  const ref = (over) => ({ role: "pose", base64: "AA", mimeType: "image/png", ...over });
  // Both of these ALWAYS throw on the live call, and both used to dry-run clean.
  await assert.rejects(dry({ backend: "comfyui-local" }), /requires a prebuilt workflow JSON/);
  await assert.rejects(
    dry({ backend: "runcomfy", model: "blackforestlabs/flux-2/dev/text-to-image", refs: [ref()] }),
    /takes no reference images/,
  );
  // openai refs ARE wired now — what a dry run enforces is the edits transport's own limits.
  await assert.rejects(
    dry({ backend: "openai", model: "gpt-image-2", refs: Array.from({ length: 17 }, () => ref()) }),
    /at most 16 reference images/,
  );
  await assert.rejects(
    dry({ backend: "openai", model: "gpt-image-2", refs: [ref({ base64: "" })] }),
    /missing base64/,
  );
  await assert.rejects(
    dry({ backend: "openai", model: "gpt-image-2", refs: [ref({ mimeType: "image/gif" })] }),
    /mimeType "image\/gif" is not one of/,
  );
  // Supplying what the live call needs clears all of them.
  assert.equal((await dry({ backend: "comfyui-local", workflow: { nodes: {} } })).success, true);
  assert.equal((await dry({ backend: "openai", model: "gpt-image-2" })).success, true);
  assert.equal(
    (await dry({ backend: "openai", model: "gpt-image-2", refs: [ref()] })).success,
    true,
  );
});

test("generate(openai): a request WITH refs is sent as multipart, with no Content-Type header", async () => {
  const png = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 255) });
  const seen = [];
  const written = [];
  await generate(
    {
      backend: "openai",
      model: "gpt-image-2",
      prompt: "a knight",
      size: "1024x1024",
      assetType: "sprite",
      outPath: "/tmp/ref.png",
      pricing: {},
      declaredUnitCostUsd: 0,
      refs: [{ role: "character", base64: png.toString("base64"), mimeType: "image/png" }],
    },
    {
      fetch: async (url, init) => {
        seen.push({ url, init });
        return { ok: true, json: async () => ({ data: [{ b64_json: png.toString("base64") }] }) };
      },
      writeFile: async (p, b) => written.push([p, b]),
      appendCost: () => {},
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  const call = seen.find((c) => String(c.url).includes("api.openai.com"));
  assert.ok(call, "the openai endpoint must have been called");
  assert.equal(String(call.url).endsWith("/v1/images/edits"), true);
  assert.ok(call.init.body instanceof FormData);
  assert.equal(call.init.body.getAll("image[]").length, 1);
  assert.equal(call.init.headers["Content-Type"], undefined);
  assert.equal(written.length, 1);
});

test("generate(openai): the native-alpha finish is driven by the RESOLVER, not re-read off the body", async () => {
  // finishNativeAlpha ran on `shaped.body.background === "transparent"` — a third representation of
  // a decision alphaStrategyFor already owns, free to drift the moment body shaping changes.
  const opaquePng = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 255) });
  const errs = [];
  const realErr = console.error;
  console.error = (m) => errs.push(String(m));
  try {
    await generate(
      {
        backend: "openai",
        model: "gpt-image-2.5-flare",
        prompt: "a knight",
        size: "1024x1024",
        assetType: "sprite",
        outPath: "/tmp/x.png",
        pricing: {},
        declaredUnitCostUsd: 0,
      },
      {
        fetch: async () => ({
          ok: true,
          json: async () => ({ data: [{ b64_json: opaquePng.toString("base64") }] }),
        }),
        writeFile: async () => {},
        appendCost: () => {},
        appendRun: () => {},
        now: () => "T",
        sleep: async () => {},
      },
    );
  } finally {
    console.error = realErr;
  }
  // A native request that came back fully opaque is the failure finishNativeAlpha exists to catch.
  assert.ok(
    errs.some((e) => /returned image is fully opaque/.test(e)),
    "the native finish must have run",
  );
});

test("shapeRequest: a gpt-image-2.5 model KEEPS background/output_format/quality (no silent degrade)", () => {
  // The regression this guards: outside NATIVE_ALPHA_MODELS the branch at jen-generate.mjs:197-209
  // builds the `plain` body and DROPS these three fields with only a warning, and the API happily
  // returns an opaque image at its own default quality.
  for (const model of ["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"]) {
    const r = shapeRequest({
      backend: "openai",
      prompt: "a knight",
      model,
      size: "1024x1536",
      quality: "xhigh",
      assetType: "sprite", // a cutout type: the recipe resolves this to transparent
    });
    assert.equal(r.body.model, model);
    assert.equal(r.body.background, "transparent", `${model} must request native alpha`);
    assert.equal(r.body.output_format, "png", `${model} must pin the alpha-capable format`);
    assert.equal(r.body.quality, "xhigh", `${model} must carry the requested quality tier`);
  }
});

test("generate: a 2.5 spend reaches the ledger at its calculator price, basis table", async () => {
  const png = encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) });
  const rows = [];
  const res = await generate(
    {
      backend: "openai",
      model: "gpt-image-2.5-flare",
      prompt: "a knight",
      outPath: "out.png",
      size: "1024x1536",
      quality: "high",
      pricing: buildConfig({}).costLedger.pricing,
    },
    {
      fetch: async () => ({
        ok: true,
        json: async () => ({ data: [{ b64_json: png.toString("base64") }] }),
      }),
      writeFile: async () => {},
      appendCost: (e) => rows.push(e),
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  assert.equal(res.success, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, "gpt-image-2.5-flare");
  assert.equal(rows[0].costBasis, "table");
  assert.ok(rows[0].estCostUsd > 0);
});

test("generate: a declared unpriced spend is ledgered at the declared cost and basis", async () => {
  const png = encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) });
  const rows = [];
  await generate(
    {
      backend: "openai",
      model: "gpt-image-2.5-flare",
      prompt: "a knight",
      outPath: "out.png",
      size: "1024x1024",
      quality: "auto", // cost depends on the generated image: unpriced
      declaredUnitCostUsd: 0.4,
      n: 2,
      pricing: buildConfig({}).costLedger.pricing,
    },
    {
      fetch: async () => ({
        ok: true,
        json: async () => ({ data: [{ b64_json: png.toString("base64") }] }),
      }),
      writeFile: async () => {},
      appendCost: (e) => rows.push(e),
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quality, "auto");
  assert.equal(rows[0].estCostUsd, 0.8); // the declared unit cost times n, not a guess and not 0
  assert.equal(rows[0].costBasis, "declared");
  assert.equal(rows[0].outcome, "pass");
});

import { assertPromptCoverage } from "./jen-generate.mjs";
import { promptFamily, RECIPES } from "./prompt-recipes.mjs";
import { NATIVE_ALPHA_MODELS } from "./transparency.mjs";

test("assertPromptCoverage: every shipped native-alpha model is covered", () => {
  for (const model of NATIVE_ALPHA_MODELS)
    assert.doesNotThrow(() => assertPromptCoverage(model), model);
});

test("assertPromptCoverage: a family outside NL_FAMILIES throws, naming model and family", () => {
  // Without the style descriptor and the recipe clauses the request still succeeds — it just stops
  // carrying the art direction. That is the silence this refuses.
  assert.throws(
    () => assertPromptCoverage("gpt-image-2.5-flare", { families: new Set(["flux"]) }),
    /model "gpt-image-2\.5-flare".*prompt family "gpt-image-2".*not in NL_FAMILIES/s,
  );
});

test("assertPromptCoverage: an NL family with NO recipes throws too — style is not coverage", () => {
  // The subtler half. A family added to NL_FAMILIES but never given a RECIPES entry passes a
  // membership-only check, gets its style descriptor appended, and loses every asset-type clause
  // (framing, background, lighting, constraints) with nothing failing.
  assert.throws(
    () => assertPromptCoverage("gpt-image-2.5-flare", { recipes: {} }),
    /prompt family "gpt-image-2" has no asset-type recipes/,
  );
  assert.throws(
    () => assertPromptCoverage("gpt-image-2.5-flare", { recipes: { "gpt-image-2": {} } }),
    /has no asset-type recipes/,
  );
  // And the shipped recipe map really is non-empty, so the assertions above are not vacuous.
  assert.ok(Object.keys(RECIPES["gpt-image-2"]).length > 0);
});

test("shapePrompt: a gpt-image-2.5 model still gets the style descriptor and the recipe clauses", () => {
  // The behaviour the guard protects. Resolved through promptFamily rather than a hardcoded family
  // string, so this breaks if the backend-keyed mapping ever moves.
  const p = shapePrompt("a knight", {
    family: promptFamily({ backend: "openai", model: "gpt-image-2.5-flare" }),
    artDirection: { artStyle: "flat vector", visualVibe: "cozy" },
    assetType: "sprite",
    alphaStrategy: "native",
  });
  assert.match(p, /style: flat vector, cozy/, "the style descriptor must reach the prompt");
  assert.match(p, /single subject, centered/, "the asset-type recipe must reach the prompt");
  assert.match(p, /readable at 64px/, "the base pass must still run");
  // Native alpha: no background clause, because the prompt OUTRANKS background:"transparent".
  assert.doesNotMatch(p, /background/i);
});

test("the RunComfy live path reads RUNCOMFY_TOKEN (RUNCOMFY_API_KEY resolves to it via the alias)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./jen-generate.mjs", import.meta.url), "utf8");
  const chain = readFileSync(new URL("./lib/runcomfy-tokens.mjs", import.meta.url), "utf8");
  assert.match(src, /requestChain\(req\)/); // the token chain: RUNCOMFY_TOKEN, then its spares
  assert.match(chain, /env: "RUNCOMFY_TOKEN"/);
  assert.doesNotMatch(src + chain, /process\.env\.RUNCOMFY_API_KEY/);
});

// ── Art registry: every successful live generation registers exactly one `created` record ──
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync as readFs, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { readEvents, registryPaths } from "./art-registry.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const regPng = () => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 200) });
const WORKFLOW = {
  4: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sdxl-base.safetensors" } },
  6: { class_type: "CLIPTextEncode", inputs: { text: "a knight" } },
};

// Per-backend wire fixtures: capture what went out, answer with one PNG.
function regFetch(backend, seen) {
  const png = regPng();
  const b64 = png.toString("base64");
  return async (url, init) => {
    const u = String(url);
    if (init?.body) seen.body = init.body;
    if (backend === "openai")
      return { ok: true, json: async () => ({ data: [{ b64_json: b64 }] }) };
    if (backend === "google")
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ inline_data: { data: b64 } }] } }],
        }),
      };
    if (backend === "runcomfy") {
      if (init?.method === "POST") return { ok: true, json: async () => ({ request_id: "rq-1" }) };
      if (u.includes("/status")) return { ok: true, json: async () => ({ status: "completed" }) };
      if (u.includes("/result"))
        return { ok: true, json: async () => ({ output: { image: "http://img/p" } }) };
      return { ok: true, arrayBuffer: async () => png };
    }
    if (init?.method === "POST") return { ok: true, json: async () => ({ prompt_id: "p1" }) };
    if (u.includes("/history/"))
      return {
        ok: true,
        json: async () => ({ p1: { outputs: { 9: { images: [{ filename: "o.png" }] } } } }),
      };
    return { ok: true, arrayBuffer: async () => png };
  };
}

async function regRun(req, { fetch: f, root = makeTempDir("jen-reg-"), deps = {} } = {}) {
  mkdirSync(joinPath(root, "art"), { recursive: true });
  const seen = {};
  const rows = [];
  const res = await generate(
    {
      size: "1024x1024",
      prompt: "a knight",
      outPath: joinPath(root, "art", "out.png"),
      pricing: {},
      declaredUnitCostUsd: 0.04,
      noTaste: true,
      retryDelayMs: 0,
      repoRoot: root,
      ...req,
    },
    {
      fetch: f ?? regFetch(req.backend, seen),
      appendCost: (row) => {
        rows.push(row);
        return { ...row, eventId: `ev-${req.backend}` };
      },
      appendRun: () => {},
      appendTelemetry: () => {},
      tasteFingerprint: "fp-1",
      now: () => "T",
      sleep: async () => {},
      ...deps,
    },
  );
  return { res, root, seen, rows, events: readEvents(root).events };
}

function assertOneCreated({ res, events }, backend, req) {
  assert.equal(events.length, 1, `${backend}: exactly one registry event`);
  const ev = events[0];
  assert.equal(ev.type, "created");
  assert.equal(ev.artId, res.artId);
  assert.equal(ev.generator.tool, "jen-generate");
  assert.equal(ev.generator.provider, backend);
  assert.equal(ev.prompt.user, req.prompt ?? "a knight");
  assert.equal(ev.cost.costEventId, `ev-${backend}`);
  assert.equal(ev.file.path, "art/out.png");
  assert.equal(ev.artDirectionFingerprint, "fp-1");
  return ev;
}

test('registry: backend === "openai" records default model, shaped prompt and ref sha', async () => {
  const ref = regPng();
  const req = {
    backend: "openai",
    refs: [{ role: "character", base64: ref.toString("base64"), mimeType: "image/png" }],
  };
  const run = await regRun(req);
  const ev = assertOneCreated(run, "openai", req);
  assert.equal(ev.generator.model, DEFAULT_OPENAI_IMAGE_MODEL);
  assert.equal(ev.generator.op, "edit");
  assert.equal(ev.prompt.sent, run.seen.body.get("prompt"));
  assert.notEqual(ev.prompt.sent, "a knight", "sent is the SHAPED prompt");
  assert.equal(ev.refs[0].sha256, sha256(ref));
  assert.equal(ev.refs[0].exact, true);
  assert.equal(run.res.success, true);
});

test('registry: backend === "google" records the exact sent text, preamble included', async () => {
  const req = {
    backend: "google",
    model: "gemini-3-pro-image",
    refs: [{ role: "pose", base64: regPng().toString("base64"), mimeType: "image/png" }],
  };
  const run = await regRun(req);
  const ev = assertOneCreated(run, "google", req);
  const wire = JSON.parse(run.seen.body).contents[0].parts[0].text;
  assert.equal(ev.prompt.sent, wire);
  assert.match(ev.prompt.sent, /^Using the reference images/);
  assert.equal(ev.generator.model, "gemini-3-pro-image");
});

test('registry: backend === "runcomfy" records req.model and an inexact URL ref', async () => {
  const req = {
    backend: "runcomfy",
    model: "blackforestlabs/flux-3/image-edit",
    apiBase: "http://rc",
    refs: [{ role: "character", url: "https://example.test/hero.png" }],
  };
  const run = await regRun(req);
  const ev = assertOneCreated(run, "runcomfy", req);
  assert.equal(ev.generator.model, "blackforestlabs/flux-3/image-edit");
  assert.equal(ev.generator.requestId, "rq-1");
  assert.equal(ev.refs[0].exact, false);
  assert.equal(ev.refs[0].url, "https://example.test/hero.png");
  assert.equal(ev.confidence, "partial");
});

test('registry: backend === "comfyui-local" stores the workflow, sent null, model from ckpt', async () => {
  const req = { backend: "comfyui-local", host: "http://local", workflow: WORKFLOW };
  const run = await regRun(req);
  const ev = assertOneCreated(run, "comfyui-local", req);
  assert.equal(ev.prompt.sent, null);
  assert.match(ev.generator.params.workflowSha256, /^[0-9a-f]{64}$/);
  const blob = joinPath(
    registryPaths(run.root).blobs,
    `${ev.generator.params.workflowSha256}.json`,
  );
  assert.ok(existsSync(blob), "workflow blob exists");
  assert.deepEqual(JSON.parse(readFs(blob, "utf8")), WORKFLOW);
  assert.equal(ev.generator.model, "sdxl-base.safetensors");
});

test("registry: a failed generation writes no record", async () => {
  const fail = async () => ({ ok: false, status: 500, text: async () => "boom" });
  const root = makeTempDir("jen-reg-");
  await assert.rejects(regRun({ backend: "openai" }, { fetch: fail, root }));
  assert.deepEqual(readEvents(root).events, []);
});

test("registry: a dry run writes no record", async () => {
  const run = await regRun({ backend: "openai", dryRun: true });
  assert.equal(run.res.success, true);
  assert.deepEqual(run.events, []);
});

test("registry: a registry failure still returns success with the image written", async () => {
  const root = makeTempDir("jen-reg-");
  const dir = registryPaths(root).dir;
  mkdirSync(joinPath(dir, ".."), { recursive: true });
  writeFileSync(dir, "not a dir");
  const run = await regRun({ backend: "openai" }, { root });
  assert.equal(run.res.success, true);
  assert.ok(existsSync(run.res.imagePath));
  assert.ok(run.res.provenanceError, "provenanceError names the failure");
  assert.equal(run.res.artId, null);
});

test("desloppify: every palette shape the art direction allows reaches the prompt as colours", () => {
  const clause = (palette) =>
    /palette: (.*?), readable/.exec(desloppify("a knight", { palette }))?.[1];
  assert.equal(
    clause({ primary: { hex: "#59C778", role: "grass" }, accent: { hex: "#F2BF26" } }),
    "#59C778, #F2BF26",
  );
  assert.equal(
    clause({ ui: { panel: "#262438", note: "for menus" }, sky: "#388CD1" }),
    "#262438, #388CD1",
  );
  assert.equal(clause([{ hex: "#111" }, "warm teal"]), "#111, warm teal");
  assert.equal(clause({ note: { role: "none yet" } }), undefined);
});

test("desloppify: artist credits go, ordinary 'by ...' text stays", () => {
  for (const p of [
    "a cabin by Lake Tahoe at dusk",
    "a cabin, by Lake Tahoe",
    "a tower by Big Ben",
    "a stall by Old Town Square",
    "a knight standing by Castle Rock",
  ])
    assert.ok(desloppify(p).startsWith(p), desloppify(p));
  for (const p of [
    "a knight, by Jane Painter",
    "a knight, by Jane Painter, side view",
    "a knight, art by Jane Painter",
    "a knight by Greg Rutkowski",
    "a knight in the style of a poster painted by Alphonse Mucha",
  ])
    assert.doesNotMatch(desloppify(p), /\bby\b/, p);
});
