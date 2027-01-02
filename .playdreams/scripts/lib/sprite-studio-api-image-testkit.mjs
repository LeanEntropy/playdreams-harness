// Shared fixtures for the image HTTP route suites, split across two files:
// sprite-studio-api-images.test.mjs (the contract and the money paths) and
// sprite-studio-api-images-guards.test.mjs (the structural refusals, routing and leaks).
//
// A plain module, NOT a *.test.mjs: importing one test file from another would re-register and
// re-run its tests inside the importer's process.
import { buildConfig, resolveConfig } from "../jen-config.mjs";
import { handleImageApi } from "../sprite-studio-api-images.mjs";
import { ctxFor as baseCtx, request, res } from "./sprite-studio-api-testkit.mjs";
import { okCli } from "./sprite-studio-image-fixtures.mjs";

export { NOW, PORT, request, res, TOKEN } from "./sprite-studio-api-testkit.mjs";
export { okCli };

const WITH_KEY = { OPENAI_API_KEY: "sk-x" };
export const CFG = resolveConfig(buildConfig(WITH_KEY), WITH_KEY);
/** A box with no provider key in .env at all — the NO_BACKEND case. */
export const NO_KEYS = resolveConfig(buildConfig({}), {});

/** Succeeds on the first call, then reports a provider refusal — a PARTIAL batch. */
export function flakyCli() {
  const ok = okCli();
  let n = 0;
  return async (args) => {
    n += 1;
    if (n === 1) return ok(args);
    return { code: 1, results: [{ ok: false, error: "the provider refused the prompt" }] };
  };
}

export function ctxFor(prefix, over = {}) {
  return {
    ...baseCtx(prefix),
    cfg: CFG,
    runStartedAt: "2026-09-09T00:00:00.000Z",
    runCli: okCli(),
    ...over,
  };
}

export const GEN = {
  characterId: "goblin",
  prompt: "a squat green goblin",
  label: "front, neutral",
  model: "gpt-image-2.5-flare",
  size: "1024x1024",
  quality: "high",
  count: 1,
};

export const IDEM = { "idempotency-key": "sk_a" };

export const gen = (body = GEN, headers = IDEM) =>
  request("POST", "/api/art-studio/images/generate", body, headers);

/** POST one generate request and return the response recorder. */
export async function post(ctx, body = GEN, headers = IDEM) {
  const r = res();
  await handleImageApi(gen(body, headers), r, ctx);
  return r;
}

/** GET (or HEAD) one path and return the response recorder. */
export async function get(ctx, path, method = "GET") {
  const r = res();
  await handleImageApi(request(method, path), r, ctx);
  return r;
}
