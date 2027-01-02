import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig, FLAT_KEY_COLOR } from "./jen-config.mjs";
import {
  buildGenerateReq,
  chooseBackend,
  LIVE_PROBE_BUDGET_MS,
  LIVE_PROBE_SIZE,
  mimeForExt,
  parseGenerateArgs,
  probeBackend,
  resolveRefs,
  runBatch,
} from "./jen-generate-cli.mjs";

const fakeCfg = () => ({
  generation: {
    backend: "runcomfy",
    runcomfy: { apiBase: "http://rc/v1", defaultModel: "flux/dev" },
    comfyuiLocal: { url: "http://local:8000" },
    gptImage2: { model: "gpt-image-2.5-flare", characterDefaults: { quality: "high" } },
  },
  costLedger: { pricing: { runcomfy: { perImageUsd: 0.03 } } },
  secretsPresent: { runcomfy: true, openai: false },
  _resolved: { runcomfyKey: "RC", openaiKey: "" },
});

test("parseGenerateArgs: single asset", () => {
  const p = parseGenerateArgs([
    "--prompt",
    "a knight",
    "--out",
    "art/k.png",
    "--size",
    "1024x1536",
    "--dry-run",
  ]);
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].prompt, "a knight");
  assert.equal(p.items[0].outPath, "art/k.png");
  assert.equal(p.items[0].size, "1024x1536");
  assert.equal(p.dryRun, true);
});

test("parseGenerateArgs: batch mode defers items to the file", () => {
  const p = parseGenerateArgs(["--batch", "roster.json", "--probe"]);
  assert.equal(p.batchPath, "roster.json");
  assert.equal(p.items.length, 0);
  assert.equal(p.probe, true);
});

test("parseGenerateArgs: a single asset missing --out is a usage error", () => {
  assert.throws(() => parseGenerateArgs(["--prompt", "x"]), /out/);
});

test("buildGenerateReq merges item + config (runcomfy: apiBase/model/key from cfg)", () => {
  const req = buildGenerateReq(
    { prompt: "a knight", outPath: "art/k.png", size: "1024x1536" },
    fakeCfg(),
  );
  assert.equal(req.backend, "runcomfy");
  assert.equal(req.apiBase, "http://rc/v1");
  assert.equal(req.model, "flux/dev");
  assert.equal(req.apiKey, "RC");
  assert.equal(req.size, "1024x1536");
  assert.deepEqual(req.pricing, { runcomfy: { perImageUsd: 0.03 } });
});

test("buildGenerateReq honors a per-item backend override (openai key + default quality)", () => {
  const req = buildGenerateReq(
    { prompt: "hero", outPath: "art/h.png", backend: "openai" },
    fakeCfg(),
  );
  assert.equal(req.backend, "openai");
  assert.equal(req.model, "gpt-image-2.5-flare");
  assert.equal(req.quality, "high");
  assert.equal(req.apiKey, ""); // openai key absent in fakeCfg
});

test("chooseBackend ANNOUNCES a fallback, naming the backend asked for and the one used", () => {
  const said = [];
  chooseBackend({
    preferred: "google",
    probeOk: false,
    secretsPresent: { openai: true },
    log: (m) => said.push(m),
  });
  assert.equal(said.length, 1);
  assert.match(said[0], /asked for google/);
  assert.match(said[0], /using openai/);
  // A healthy preferred backend says nothing.
  const quiet = [];
  chooseBackend({ preferred: "google", probeOk: true, log: (m) => quiet.push(m) });
  assert.deepEqual(quiet, []);
});

test("chooseBackend: healthy -> preferred; down+openai key -> fallback; down+no key -> degrade", () => {
  assert.deepEqual(chooseBackend({ preferred: "runcomfy", probeOk: true }), {
    backend: "runcomfy",
    degraded: false,
    reason: "",
  });
  const fb = chooseBackend({
    preferred: "runcomfy",
    probeOk: false,
    secretsPresent: { openai: true },
    log: () => {},
  });
  assert.equal(fb.backend, "openai");
  assert.equal(fb.degraded, false);
  const deg = chooseBackend({
    preferred: "runcomfy",
    probeOk: false,
    secretsPresent: { openai: false },
  });
  assert.equal(deg.backend, null);
  assert.equal(deg.degraded, true);
});

test("runBatch maps generate over items and summarizes pass/fail (one asset down)", async () => {
  let calls = 0;
  const summary = await runBatch(
    [
      { prompt: "a", outPath: "art/a.png", label: "a" },
      { prompt: "b", outPath: "art/b.png", label: "b" },
    ],
    fakeCfg(),
    {
      generate: async (req) => {
        calls++;
        if (req.prompt === "b") throw new Error("backend down");
        return { imagePath: req.outPath, success: true, estCostUsd: 0.03 };
      },
    },
  );
  assert.equal(summary.total, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 1);
  assert.equal(calls, 2);
  assert.equal(summary.results[0].ok, true);
  assert.equal(summary.results[1].ok, false);
});

test("parseGenerateArgs: --allow-unpriced-spend REQUIRES the expected per-image cost", () => {
  const base = ["--prompt", "a", "--out", "art/a.png"];
  assert.equal(
    parseGenerateArgs([...base, "--allow-unpriced-spend", "0.04"]).declaredUnitCostUsd,
    0.04,
  );
  assert.equal(parseGenerateArgs([...base, "--allow-unpriced-spend", "0"]).declaredUnitCostUsd, 0);
  // A bare flag let the spend through while the ledger still booked $0 — the corruption the figure
  // exists to prevent. It must not parse.
  assert.throws(
    () => parseGenerateArgs([...base, "--allow-unpriced-spend"]),
    /requires the expected per-image cost in USD/,
  );
  assert.throws(
    () => parseGenerateArgs([...base, "--allow-unpriced-spend", "cheap"]),
    /got "cheap"/,
  );
  assert.throws(() => parseGenerateArgs([...base, "--allow-unpriced-spend", "-1"]), /got "-1"/);
});

test("runBatch refuses an unpriced OpenAI model WITHOUT calling generate() (budget gate can't be bypassed by an unknown model id)", async () => {
  let calls = 0;
  const cfg = {
    ...fakeCfg(),
    generation: { ...fakeCfg().generation, backend: "openai" },
    costLedger: { pricing: {} }, // dall-e-3 has no entry
  };
  const summary = await runBatch(
    [
      {
        prompt: "a",
        outPath: "art/a.png",
        label: "a",
        model: "dall-e-3",
        size: "1024x1024",
        quality: "high",
      },
    ],
    cfg,
    {
      generate: async () => {
        calls++;
        return { imagePath: "art/a.png", success: true };
      },
    },
  );
  assert.equal(calls, 0); // never spent
  assert.equal(summary.passed, 0);
  assert.equal(summary.failed, 1);
  assert.match(summary.results[0].error, /no pricing for dall-e-3\/1024x1024\/high/);
});

test("runBatch: --allow-unpriced-spend carries the declared cost into generate()", async () => {
  let calls = 0;
  let seen = null;
  const cfg = {
    ...fakeCfg(),
    generation: { ...fakeCfg().generation, backend: "openai" },
    costLedger: { pricing: {} },
  };
  const summary = await runBatch(
    [
      {
        prompt: "a",
        outPath: "art/a.png",
        label: "a",
        model: "dall-e-3",
        size: "1024x1024",
        quality: "high",
      },
    ],
    cfg,
    {
      declaredUnitCostUsd: 0.04,
      generate: async (req) => {
        calls++;
        seen = req;
        return { imagePath: "art/a.png", success: true, estCostUsd: 0.04 };
      },
    },
  );
  assert.equal(calls, 1);
  assert.equal(summary.passed, 1);
  // The figure must REACH generate(), or the ledger would still book the spend as unknown.
  assert.equal(seen.declaredUnitCostUsd, 0.04);
});

test("probeBackend: a non-5xx HTTP response means reachable; network error means down", async () => {
  const up = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: async () => ({ ok: true, status: 200 }),
  });
  assert.equal(up.ok, true);
  const auth = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: async () => ({ ok: false, status: 401 }),
  });
  assert.equal(auth.ok, true); // reachable infra (job-level transients handled by generate retry)
  const down = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(down.ok, false);
  const server = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: async () => ({ ok: false, status: 503 }),
  });
  assert.equal(server.ok, false);
});

test("parseGenerateArgs reads --asset-type onto the single item", () => {
  const opts = parseGenerateArgs(["--prompt", "p", "--out", "art/x.png", "--asset-type", "icon"]);
  assert.equal(opts.items[0].assetType, "icon");
});

test("buildGenerateReq threads assetType into the request", () => {
  const cfg = {
    generation: { backend: "openai", gptImage2: { model: "gpt-image-2.5-flare" } },
    costLedger: {},
    _resolved: {},
  };
  const req = buildGenerateReq({ prompt: "p", outPath: "art/x.png", assetType: "sprite" }, cfg);
  assert.equal(req.assetType, "sprite");
});

test("parseGenerateArgs reads --ref <role>:<path> into refs; rejects bad roles", () => {
  const opts = parseGenerateArgs([
    "--prompt",
    "p",
    "--out",
    "o.png",
    "--backend",
    "google",
    "--ref",
    "pose:a.png",
    "--ref",
    "style:b.png",
  ]);
  assert.deepEqual(opts.items[0].refs, [
    { role: "pose", path: "a.png" },
    { role: "style", path: "b.png" },
  ]);
  assert.throws(
    () => parseGenerateArgs(["--prompt", "p", "--out", "o.png", "--ref", "bogus:a.png"]),
    /--ref must be/,
  );
});

test("resolveRefs KEEPS refs for openai and google, and strips them (loudly) for runcomfy", () => {
  const deps = { read: () => Buffer.from("PNGBYTES") };
  const item = { prompt: "p", refs: [{ role: "pose", path: "a/ref.png" }] };
  for (const backend of ["openai", "google"]) {
    const said = [];
    const [out] = resolveRefs([{ ...item, backend }], "runcomfy", {
      ...deps,
      log: (m) => said.push(m),
    });
    assert.equal(out.refs.length, 1, `${backend} must keep its refs`);
    assert.equal(out.refs[0].mimeType, "image/png");
    assert.equal(out.refs[0].base64, Buffer.from("PNGBYTES").toString("base64"));
    assert.deepEqual(said, [], `${backend} must not warn`);
  }
  const said = [];
  const [stripped] = resolveRefs([{ ...item, backend: "runcomfy" }], "google", {
    ...deps,
    log: (m) => said.push(m),
  });
  assert.equal("refs" in stripped, false);
  assert.equal(said.length, 1);
  assert.match(said[0], /ignored for runcomfy/);
});

test("resolveRefs falls back to the CONFIG backend when the item names none", () => {
  const deps = { read: () => Buffer.from("X"), log: () => {} };
  const item = { prompt: "p", refs: [{ role: "pose", path: "a/ref.webp" }] };
  assert.equal(resolveRefs([item], "openai", deps)[0].refs[0].mimeType, "image/webp");
  assert.equal("refs" in resolveRefs([item], "comfyui-local", deps)[0], false);
});

test("buildGenerateReq openai branch keeps refs (the edits transport sends them)", () => {
  const cfg = {
    generation: { backend: "openai", gptImage2: { model: "gpt-image-2.5-flare" } },
    costLedger: {},
    _resolved: { openaiKey: "k" },
  };
  const req = buildGenerateReq(
    {
      prompt: "p",
      outPath: "o.png",
      backend: "openai",
      refs: [{ role: "pose", mimeType: "image/png", base64: "AA" }],
    },
    cfg,
  );
  assert.equal(req.backend, "openai");
  assert.deepEqual(req.refs, [{ role: "pose", mimeType: "image/png", base64: "AA" }]);
});

test("buildGenerateReq google branch sets model/apiKey/apiBase/refs", () => {
  const cfg = {
    generation: {
      backend: "google",
      gemini: { model: "gemini-3-pro-image", apiBase: "https://x/v1beta" },
    },
    costLedger: {},
    _resolved: { geminiKey: "k" },
  };
  const req = buildGenerateReq(
    {
      prompt: "p",
      outPath: "o.png",
      refs: [{ role: "pose", mimeType: "image/png", base64: "AA" }],
    },
    cfg,
  );
  assert.equal(req.model, "gemini-3-pro-image");
  assert.equal(req.apiKey, "k");
  assert.equal(req.apiBase, "https://x/v1beta");
  assert.deepEqual(req.refs, [{ role: "pose", mimeType: "image/png", base64: "AA" }]);
});

test("buildGenerateReq resolves flatKeyColor from the PER-BACKEND entry, not the bare constant", () => {
  const cfg = {
    generation: {
      backend: "google",
      gemini: { model: "gemini-3-pro-image", flatKeyColor: "#00FF00" },
      gptImage2: { model: "gpt-image-2.5-flare", flatKeyColor: "#0000FF" },
    },
    costLedger: {},
    _resolved: {},
  };
  // google -> nano-banana -> generation.gemini.flatKeyColor
  assert.equal(buildGenerateReq({ prompt: "p", outPath: "o.png" }, cfg).flatKeyColor, "#00FF00");
  // openai -> gpt-image-2 -> generation.gptImage2.flatKeyColor (a DIFFERENT value, so a shared
  // constant or a cross-wired entry would fail this)
  assert.equal(
    buildGenerateReq({ prompt: "p", outPath: "o.png", backend: "openai" }, cfg).flatKeyColor,
    "#0000FF",
  );
  // runcomfy/flux has no per-backend entry — falls back to the shared constant.
  assert.equal(
    buildGenerateReq({ prompt: "p", outPath: "o.png", backend: "runcomfy" }, cfg).flatKeyColor,
    FLAT_KEY_COLOR,
  );
});

test("mimeForExt maps extensions and defaults to image/png", () => {
  assert.equal(mimeForExt("a.png"), "image/png");
  assert.equal(mimeForExt("a.JPG"), "image/jpeg");
  assert.equal(mimeForExt("a.webp"), "image/webp");
  assert.equal(mimeForExt("a.heic"), "image/heic");
  assert.equal(mimeForExt("noext"), "image/png");
});

test("probeBackend live: reachable-but-dead fails on the generation, not the reachability", async () => {
  const reachable = async () => ({ ok: true, status: 200 });
  // The exact I036 case: /models answers 200 while every job hangs.
  const dead = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: reachable,
    live: true,
    generate: async () => {
      throw new Error("RunComfy budget exhausted after 60000ms (limit 60000ms)");
    },
  });
  assert.equal(dead.ok, false);
  assert.equal(dead.live, true);
  assert.match(dead.reason, /live probe failed/);

  let gen = 0;
  const alive = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: reachable,
    live: true,
    generate: async (req) => {
      gen++;
      assert.equal(req.maxAttempts, 1);
      assert.equal(req.totalBudgetMs, LIVE_PROBE_BUDGET_MS);
      assert.equal(req.size, LIVE_PROBE_SIZE);
      return { imagePath: req.outPath, estCostUsd: 0.01 };
    },
  });
  assert.equal(alive.ok, true);
  assert.equal(alive.live, true);
  assert.equal(gen, 1);

  // Default (reachability only) must never spend.
  let spent = 0;
  const cheap = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: reachable,
    generate: async () => {
      spent++;
      return { imagePath: "x" };
    },
  });
  assert.equal(cheap.ok, true);
  assert.equal(cheap.live, false);
  assert.equal(spent, 0);
});

test("probeBackend live: an unreachable backend never reaches the paid stage", async () => {
  let spent = 0;
  const r = await probeBackend("runcomfy", {
    cfg: fakeCfg(),
    fetch: async () => {
      throw new Error("ECONNREFUSED");
    },
    live: true,
    generate: async () => {
      spent++;
      return { imagePath: "x" };
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.live, false);
  assert.equal(spent, 0);
});

test("parseGenerateArgs: --probe-live implies --probe", () => {
  const a = parseGenerateArgs(["--prompt", "p", "--out", "o.png", "--probe-live"]);
  assert.equal(a.probe, true);
  assert.equal(a.probeLive, true);
  const b = parseGenerateArgs(["--prompt", "p", "--out", "o.png", "--probe"]);
  assert.equal(b.probe, true);
  assert.equal(b.probeLive, false);
});

test("parseGenerateArgs: --background is three-state and validated before any spend", () => {
  const at = (v) =>
    parseGenerateArgs(["--prompt", "p", "--out", "o.png", "--background", v]).items[0];
  assert.equal(at("transparent").background, "transparent");
  assert.equal(at("opaque").background, "opaque");
  // "auto" is rejected on purpose, as is any typo — at parse time, not at the API.
  for (const bad of ["auto", "clear", ""])
    assert.throws(
      () => parseGenerateArgs(["--prompt", "p", "--out", "o.png", "--background", bad]),
      /must be "transparent" or "opaque"/,
    );
  // Absent flag leaves it undefined so the asset-type recipe decides.
  assert.equal(
    parseGenerateArgs(["--prompt", "p", "--out", "o.png"]).items[0].background,
    undefined,
  );
});

test("parseGenerateArgs: --transparency still works as an alias for --background transparent", () => {
  const it = parseGenerateArgs(["--prompt", "p", "--out", "o.png", "--transparency"]).items[0];
  assert.equal(it.background, "transparent");
  assert.equal(it.transparency, true); // legacy field kept for callers that read it
});

test("parseGenerateArgs --output-format: validated at parse time, like --background", () => {
  const base = ["--prompt", "p", "--out", "o.png"];
  assert.equal(
    parseGenerateArgs([...base, "--output-format", "webp"]).items[0].outputFormat,
    "webp",
  );
  assert.equal(
    parseGenerateArgs([...base, "--output-format", "jpeg"]).items[0].outputFormat,
    "jpeg",
  );
  // A typo must fail HERE, before any spend — not silently fall back to png at the API.
  assert.throws(
    () => parseGenerateArgs([...base, "--output-format", "jpg"]),
    /--output-format must be one of png\|jpeg\|webp; got "jpg"/,
  );
  assert.throws(() => parseGenerateArgs([...base, "--output-format"]), /got ""/);
  // Unset stays unset; jen-generate's own default (png) decides.
  assert.equal("outputFormat" in parseGenerateArgs(base).items[0], false);
});

test("buildGenerateReq carries outputFormat through to the request", () => {
  // Without this the jpeg/webp + transparent guard was unreachable from the tool that spends:
  // req.outputFormat was always undefined on the CLI path, so it always resolved to png.
  const cfg = fakeCfg();
  assert.equal(
    buildGenerateReq({ prompt: "p", outPath: "o.png", outputFormat: "webp" }, cfg).outputFormat,
    "webp",
  );
  assert.equal(buildGenerateReq({ prompt: "p", outPath: "o.png" }, cfg).outputFormat, undefined);
});

test("parseGenerateArgs: per-item flags under --batch are REPORTED ignored, not silently dropped", () => {
  // Items come from the file, so these are inert — always were, for every per-item flag. Silence
  // was the bug: the caller had no way to learn the setting never applied.
  const p = parseGenerateArgs([
    "--batch",
    "roster.json",
    "--output-format",
    "webp",
    "--background",
    "opaque",
    "--asset-type",
    "sprite",
  ]);
  assert.equal(p.batchPath, "roster.json");
  assert.deepEqual(p.ignoredWithBatch.sort(), ["assetType", "background", "outputFormat"]);
  // Nothing to report when no per-item flag was passed alongside --batch.
  assert.equal("ignoredWithBatch" in parseGenerateArgs(["--batch", "roster.json"]), false);
});

test("buildGenerateReq: a batch item carries outputFormat itself — the supported way to set it", () => {
  const req = buildGenerateReq({ prompt: "p", outPath: "o.png", outputFormat: "webp" }, fakeCfg());
  assert.equal(req.outputFormat, "webp");
});

test("chooseBackend: the fallback announcement names the model the run will ACTUALLY use", () => {
  const said = [];
  const r = chooseBackend({
    preferred: "google",
    probeOk: false,
    secretsPresent: { openai: true },
    log: (m) => said.push(m),
  });
  assert.equal(r.backend, "openai");
  // The operator is told one model and given another otherwise — the same class of silent
  // substitution this whole change exists to remove, just in the diagnostics.
  assert.match(said[0], /gpt-image-2\.5-flare/);
  assert.match(r.reason, /gpt-image-2\.5-flare/);
});

test("parseGenerateArgs --quality: the union of tiers passes, a typo fails before any spend", () => {
  const base = ["--prompt", "p", "--out", "o.png"];
  for (const q of ["low", "medium", "high", "xhigh", "max", "auto"])
    assert.equal(parseGenerateArgs([...base, "--quality", q]).items[0].quality, q, q);
  // Exit-code 2 territory: a usage error, caught before the config is even loaded.
  assert.throws(
    () => parseGenerateArgs([...base, "--quality", "maxx"]),
    /--quality must be one of low\|medium\|high\|xhigh\|max\|auto; got "maxx"/,
  );
  assert.throws(() => parseGenerateArgs([...base, "--quality"]), /got ""/);
  // Unset stays unset; the config's characterDefaults decide.
  assert.equal("quality" in parseGenerateArgs(base).items[0], false);
});

test("buildGenerateReq: the MODEL decides the tier — the batch path's only line of defence", () => {
  // parseGenerateArgs never sees a batch item (main() reads the JSON straight off disk), so this
  // is where a roster.json item is judged. It is also where the per-model rule can be applied,
  // because the backend and model are finally settled here.
  const cfg = buildConfig({});
  assert.doesNotThrow(() =>
    buildGenerateReq({ prompt: "p", outPath: "o.png", backend: "openai", quality: "max" }, cfg),
  );
  assert.throws(
    () =>
      buildGenerateReq(
        {
          prompt: "p",
          outPath: "o.png",
          backend: "openai",
          model: "gpt-image-2.5-flare",
          quality: "ultra",
        },
        cfg,
      ),
    /quality "ultra" is not accepted by model "gpt-image-2\.5-flare"/,
  );
  assert.throws(
    () =>
      buildGenerateReq({ prompt: "p", outPath: "o.png", backend: "openai", quality: "maxx" }, cfg),
    /quality "maxx" is not accepted/,
  );
});

test("runBatch: a malformed item fails THAT item, and never reaches generate()", async () => {
  const cfg = buildConfig({});
  let called = 0;
  const summary = await runBatch(
    [
      { prompt: "p", outPath: "bad.png", backend: "openai", quality: "maxx", label: "bad" },
      { prompt: "p", outPath: "ok.png", backend: "openai", quality: "high", label: "ok" },
    ],
    cfg,
    {
      generate: async () => {
        called++;
        return { imagePath: "ok.png", estCostUsd: 0.211, success: true };
      },
    },
  );
  assert.equal(called, 1, "the good item still runs; the bad one never reaches the API");
  assert.equal(summary.failed, 1);
  assert.equal(summary.passed, 1);
  assert.match(summary.results[0].error, /quality "maxx" is not accepted/);
});

test("runBatch: an accepted-but-unpriced tier is REFUSED, not generated", async () => {
  // Two separate gates on purpose. The CLI accepts auto as a real tier for this model; the price
  // gate then refuses to spend on it, because its cost depends on the generated image.
  const cfg = buildConfig({});
  let called = 0;
  const summary = await runBatch(
    [{ prompt: "p", outPath: "o.png", backend: "openai", size: "1024x1024", quality: "auto" }],
    cfg,
    {
      generate: async () => {
        called++;
        return { imagePath: "o.png", estCostUsd: 0, success: true };
      },
    },
  );
  assert.equal(called, 0, "generate() must never be reached for an unpriced item");
  assert.equal(summary.failed, 1);
  assert.match(summary.results[0].error, /no pricing for gpt-image-2\.5-flare\/1024x1024\/auto/);
  assert.match(summary.results[0].error, /--allow-unpriced-spend/);
});

test("parseGenerateArgs: --character is carried on the item", () => {
  const opts = parseGenerateArgs([
    "--prompt",
    "hero waving",
    "--out",
    "a.png",
    "--character",
    "hero",
  ]);
  assert.equal(opts.items[0].character, "hero");
});

test("parseGenerateArgs: --character with --batch is reported as ignored", () => {
  const opts = parseGenerateArgs(["--batch", "b.json", "--character", "hero"]);
  assert.deepEqual(opts.ignoredWithBatch, ["character"]);
});
