// Which backend art-gen spends on: the flag, then the model, then JEN_DEFAULT_ART_TOOL, then openai;
// always named in the quote. gpt-image-2 on RunComfy is an opt-in; local ComfyUI is refused early.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./art-gen.mjs";
import { buildConfig, PRICING, resolveConfig } from "./jen-config.mjs";
import { shapeRequest } from "./jen-generate.mjs";
import { buildGenerateReq } from "./jen-generate-cli.mjs";
import { inferModelBackend } from "./jen-generate-guards.mjs";
import { JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import { ACTIONS } from "./playdreams-mcp/action-registry.mjs";
import { promptFamily } from "./prompt-recipes.mjs";

const KEYS = { OPENAI_API_KEY: "o", RUNCOMFY_TOKEN: "r", GEMINI_API_KEY: "g" };
const RC_GPT = "openai/gpt-image-2/text-to-image";
const FLUX = "blackforestlabs/flux-2/dev/text-to-image";

async function quote(tool, flags = [], cmd = "quote") {
  const r = jobRig();
  const env = { ...KEYS, ...(tool ? { JEN_DEFAULT_ART_TOOL: tool } : {}) };
  r.studio.cfg = resolveConfig(buildConfig(env), env);
  r.file("ref.png", "x");
  const { out } = await run([cmd, "--prompt", "a hero", ...flags], { env: JEN, ...r.deps() });
  return { ...out, spawned: r.seen };
}

test("JEN_DEFAULT_ART_TOOL picks the backend, and the quote names backend and model", async () => {
  const picked = async (tool, flags) => {
    const q = await quote(tool, flags);
    return [q.backend, q.model];
  };
  assert.deepEqual(await picked(undefined), ["openai", "gpt-image-2.5-flare"]);
  assert.deepEqual(await picked("openai"), ["openai", "gpt-image-2.5-flare"]);
  assert.deepEqual(await picked("runcomfy"), ["runcomfy", FLUX]);
  assert.equal((await picked("google"))[0], "google");
  // A named model or backend outranks the setting.
  assert.deepEqual(await picked("runcomfy", ["--model", "gpt-image-2.5-flare"]), [
    "openai",
    "gpt-image-2.5-flare",
  ]);
  assert.equal((await picked("runcomfy", ["--backend", "openai"]))[0], "openai");
});

test("the run spawns the generator on the backend the setting chose", async () => {
  const r = await quote("runcomfy", [], "generate");
  const argv = r.spawned[0].argv;
  assert.equal(argv[argv.indexOf("--backend") + 1], "runcomfy");
  assert.equal(argv[argv.indexOf("--model") + 1], FLUX);
});

test("the studio's own quote and generate actions follow the setting too", () => {
  const cfg = resolveConfig(buildConfig({ ...KEYS, JEN_DEFAULT_ART_TOOL: "runcomfy" }), KEYS);
  const deps = { studio: { cfg } };
  const action = (name) => ACTIONS.find((a) => a.name === name);
  const q = action("art_quote").handler({ kind: "image" }, deps);
  assert.deepEqual([q.backend, q.model], ["runcomfy", FLUX]);
  const g = action("art_generate_image").quote({ subject: "hero", prompt: "x" }, deps);
  assert.deepEqual([g.backend, g.model], ["runcomfy", FLUX]);
});

test("an unknown setting is refused, naming the setting and the choices", async () => {
  const q = await quote("runcomfyy");
  assert.equal(q.status, "refused");
  assert.match(q.error, /JEN_DEFAULT_ART_TOOL is "runcomfyy".*openai \| google \| runcomfy/);
});

test("gpt-image-2 on RunComfy is opt-in, priced per quality, and refuses references", async () => {
  const flags = ["--backend", "runcomfy", "--model", "gpt-image-2"];
  for (const [quality, usd] of [
    ["low", 0.02],
    ["medium", 0.059],
    ["high", 0.27],
  ]) {
    const q = await quote(undefined, [...flags, "--quality", quality]);
    assert.deepEqual([q.backend, q.model, q.usd], ["runcomfy", RC_GPT, usd]);
  }
  assert.equal((await quote(undefined, [...flags, "--quality", "max"])).code, "BAD_FIELD");
  const refs = await quote(undefined, [...flags, "--ref", "style:ref.png"]);
  assert.equal(refs.code, "BAD_FIELD");
  assert.match(refs.error, /on runcomfy takes no reference images/);
  assert.throws(
    () => inferModelBackend([{ model: "gpt-image-2", backend: "runcomfy", refs: [{}] }]),
    /takes no reference images here.*Use an OpenAI model, such as gpt-image-2\.5-flare/,
  );
});

test("a retired OpenAI model is refused before any price, naming what to use instead", async () => {
  const says =
    /can't be used any more.*10 February 2027.*gpt-image-2\.5-flare \(the default\), gpt-image-2\.6-flare or gpt-image-2\.6-sunburst/;
  for (const [tool, flags] of [
    [undefined, []],
    ["runcomfy", []],
    [undefined, ["--backend", "openai"]],
  ])
    for (const id of ["gpt-image-2", "gpt-image-2-2026-04-21"])
      for (const verb of ["quote", "generate"]) {
        const q = await quote(tool, [...flags, "--model", id], verb);
        assert.equal(q.code, "BAD_FIELD", JSON.stringify(q));
        assert.match(q.error, says);
        assert.equal(q.usd, undefined);
        assert.deepEqual(q.spawned ?? [], []);
      }
  assert.throws(() => inferModelBackend([{ model: "gpt-image-2" }]), says);
  assert.throws(() => inferModelBackend([{ model: "gpt-image-2", backend: "openai" }]), says);
});

test("the RunComfy request for gpt-image-2 matches its documented body", () => {
  const cfg = resolveConfig(buildConfig(KEYS), KEYS);
  const [item] = inferModelBackend([{ backend: "runcomfy", model: "gpt-image-2", seed: 4 }]);
  const req = buildGenerateReq({ ...item, prompt: "x", outPath: "a.png", size: "1024x1536" }, cfg);
  const { url, body } = shapeRequest(req);
  assert.equal(url, `https://model-api.runcomfy.net/v1/models/${RC_GPT}`);
  assert.deepEqual(body, {
    prompt: "x",
    aspect_ratio: "2:3",
    resolution: "1k",
    quality: "high",
    output_format: "png",
  });
  assert.equal(promptFamily(req), "gpt-image-2");
  assert.equal(PRICING[RC_GPT].perQualityUsd.high, 0.27);
});

test("local ComfyUI is refused before a quote, by flag, model or setting", async () => {
  for (const [tool, flags] of [
    [undefined, ["--backend", "comfyui-local"]],
    [undefined, ["--model", "local"]],
    ["comfyui-local", []],
  ]) {
    const q = await quote(tool, flags);
    assert.equal(q.code, "NO_BACKEND", JSON.stringify(q));
    assert.match(q.error, /local ComfyUI cannot generate here yet.*prebuilt ComfyUI workflow/);
    assert.equal(q.usd, undefined);
  }
  const named = await quote("comfyui-local", ["--model", "gpt-image-2.5-flare"]);
  assert.equal(named.backend, "openai", "a named model still works under that setting");
});
