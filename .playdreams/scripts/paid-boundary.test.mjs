// @policy-test
// The paid boundary (plan contract "Paid approval"): no path through the server reaches reserve()
// without an approval. Static: who calls the budget's reserve(), and who imports the two generators.
// Dynamic: the two existing paid routes and every paid action answer needs_confirmation to the link
// token alone, reserve once after Approve, and fail closed with no approvals. The generator spies
// stand in for reserve(): the static half proves reserve() is reachable only through them. $0.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gemPng } from "./lib/perception-testkit.mjs";
import { CFG, GEN, ctxFor as imageCtx } from "./lib/sprite-studio-api-image-testkit.mjs";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ACTIONS, invoke } from "./playdreams-mcp/action-registry.mjs";
import { APPROVAL_HEADER, createApprovals, PAGE_KEY_HEADER } from "./playdreams-mcp/approvals.mjs";
import { httpRequest, pageHeaders, serveRoutes } from "./playdreams-mcp/studio-testkit.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { handleImageApi } from "./sprite-studio-api-images.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { allocateImageIds, putImage } from "./sprite-studio-collection.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";

const PLAYDREAMS = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_SUPPORT = /\.test\.(mjs|js|ts)$|(^|\/)lib\/[^/]*(fixture|testkit)[^/]*\.mjs$/;

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "var" || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(mjs|js|ts)$/.test(e.name)) out.push(p);
    }
  };
  for (const d of ["scripts", "hooks", "mcp-servers"]) {
    try {
      walk(join(PLAYDREAMS, d));
    } catch {}
  }
  return out
    .map((p) => ({ rel: relative(PLAYDREAMS, p).replaceAll("\\", "/"), path: p }))
    .filter((f) => !TEST_SUPPORT.test(f.rel));
}
// Comments only: a `//` preceded by start or whitespace (never `http://`), and block comments.
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** The modules allowed to reach the generators, each with its reason. A new caller fails until listed. */
const GENERATOR_CALLERS = new Map([
  [
    "scripts/sprite-studio-api-images.mjs",
    "the image route: ctx.approvals runs before generateImage",
  ],
  [
    "scripts/sprite-studio-api-generate.mjs",
    "the picker route: ctx.approvals runs before generateTakes",
  ],
  [
    "scripts/playdreams-mcp/actions-art.mjs",
    "paid action entries: invoke runs approvals.check first",
  ],
  [
    "scripts/playdreams-mcp/actions-art-run.mjs",
    "the take runner split out of actions-art.mjs: only its paid entries call runTakes, after approvals.check",
  ],
  [
    "scripts/sprite-studio-image.mjs",
    "the CLI: outside the server boundary, keeps budget + ledger",
  ],
]);
const DEFINERS = new Map([
  ["scripts/sprite-studio-images.mjs", "generateImage"],
  ["scripts/sprite-studio-generate.mjs", "generateTakes"],
  // art-gen's job (one image, a batch, a layered scene) under art_generate_image's approvals.check.
  ["scripts/art-gen-job.mjs", "generateJob"],
]);

test("paid-boundary static: only the three generators and the cap itself call the budget's reserve()", () => {
  const callers = sources()
    .filter((f) => {
      const t = code(readFileSync(f.path, "utf8"));
      return /sprite-studio-budget(\.mjs)?["']/.test(t) && /\breserve\s*\(/.test(t);
    })
    .map((f) => f.rel)
    .sort();
  assert.deepEqual(callers, [
    "scripts/art-gen-job.mjs",
    // The cap inside generate(): a run with no reservation of its own makes one, never as approved.
    "scripts/generator-spend.mjs",
    "scripts/sprite-studio-generate.mjs",
    "scripts/sprite-studio-images.mjs",
  ]);
});

test("paid-boundary static: only listed modules reach the three generators", () => {
  const found = [];
  for (const f of sources()) {
    const t = code(readFileSync(f.path, "utf8"));
    for (const name of ["generateImage", "generateTakes", "generateJob"])
      if (DEFINERS.get(f.rel) !== name && new RegExp(`\\b${name}\\b`).test(t)) found.push(f.rel);
  }
  const unlisted = [...new Set(found)].filter((r) => !GENERATOR_CALLERS.has(r));
  assert.deepEqual(unlisted, [], "list each new caller in GENERATOR_CALLERS with its reason");
  assert.ok(found.includes("scripts/sprite-studio-api-images.mjs"));
  assert.ok(found.includes("scripts/sprite-studio-api-generate.mjs"));
});

const PAGE_KEY = "q".repeat(64);
const tokenOnly = (req) => {
  delete req.headers[PAGE_KEY_HEADER];
  return req;
};
const spy = (out) => {
  const calls = [];
  const fn = async (...args) => {
    calls.push(args);
    return out;
  };
  return { fn, calls };
};

async function imageCall(ctx, headers = {}) {
  const r = res();
  const req = tokenOnly(
    request("POST", "/api/art-studio/images/generate", GEN, {
      "idempotency-key": "sk_a",
      ...headers,
    }),
  );
  await handleImageApi(req, r, ctx);
  return { status: r.statusCode, json: JSON.parse(r.body) };
}

test("paid-boundary dynamic: POST /images/generate with the link token alone reserves nothing", async () => {
  const gen = spy({ operationId: "op_1", imageIds: ["i-001"], reservedUsd: 0.1, results: [] });
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const ctx = imageCtx("pb-img-", { approvals, deps: { generateImage: gen.fn } });
  const first = await imageCall(ctx);
  assert.equal(first.json.status, "needs_confirmation", JSON.stringify(first.json));
  assert.equal(gen.calls.length, 0);
  approvals.decide(first.json.requestId, { decision: "approve" });
  const retry = await imageCall(ctx, { [APPROVAL_HEADER]: first.json.requestId });
  assert.equal(retry.status, 202, JSON.stringify(retry.json));
  assert.equal(gen.calls.length, 1);
  assert.equal(gen.calls[0][1].idempotencyKey, first.json.requestId, "requestId is the idem key");
  const own = res();
  await handleImageApi(
    request("POST", "/api/art-studio/images/generate", GEN, {
      "idempotency-key": "sk_b",
      [PAGE_KEY_HEADER]: PAGE_KEY,
    }),
    own,
    ctx,
  );
  assert.equal(own.statusCode, 202, "the page key is its own approval");
  assert.equal(gen.calls.length, 2);
});

const MODEL = "gemini-omni-1.2-flash";
const provider = {
  info: {
    providerId: "google",
    models: [
      { id: MODEL, modes: [{ durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: 0.8 }] },
    ],
  },
  estimateCost: () => ({ currency: "USD", upperBoundUsd: 0.8, basis: "stub" }),
};
const TAKE = {
  characterId: "goblin",
  actionId: "walk",
  prompt: "walks",
  model: MODEL,
  durationSec: 8,
  count: 2,
};

function pickerRepo() {
  const repo = makeTempDir("pb-pick-");
  const root = join(repo, STORE_REL);
  const now = () => "2026-11-15T10:00:00.000Z";
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now });
  return { repo, root };
}
async function pickerCall(ctx, headers = {}) {
  const r = res();
  const req = tokenOnly(
    request("POST", "/api/art-studio/generate", TAKE, { "idempotency-key": "sk_t", ...headers }),
  );
  await handlePickerApi(req, r, ctx);
  return { status: r.statusCode, json: JSON.parse(r.body) };
}

test("paid-boundary dynamic: the picker's POST generate with the link token alone reserves nothing", async () => {
  const takes = spy({ results: [], submittedTakeIds: [] });
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const { repo, root } = pickerRepo();
  const deps = {
    provider,
    providerCtx: { apiKey: "k" },
    autoDrive: false,
    generateTakes: takes.fn,
  };
  const ctx = { ...pickerCtx(root, repo), approvals, deps };
  const first = await pickerCall(ctx);
  assert.equal(first.json.status, "needs_confirmation", JSON.stringify(first.json));
  assert.deepEqual(first.json.quote, { usd: 1.6, model: MODEL, count: 2 });
  assert.equal(takes.calls.length, 0);
  approvals.decide(first.json.requestId, { decision: "approve" });
  const retry = await pickerCall(ctx, { [APPROVAL_HEADER]: first.json.requestId });
  assert.equal(retry.status, 202, JSON.stringify(retry.json));
  assert.equal(takes.calls.length, 1);
  assert.equal(takes.calls[0][1].idempotencyKey, first.json.requestId);
});

test("a paid route with no ctx.approvals answers 403 APPROVAL_UNAVAILABLE", async () => {
  const gen = spy({});
  const img = await imageCall(
    imageCtx("pb-none-", { approvals: undefined, deps: { generateImage: gen.fn } }),
    {
      [PAGE_KEY_HEADER]: PAGE_KEY,
    },
  );
  assert.equal(img.status, 403);
  assert.equal(img.json.code, "APPROVAL_UNAVAILABLE");
  const takes = spy({});
  const { repo, root } = pickerRepo();
  const deps = {
    provider,
    providerCtx: { apiKey: "k" },
    autoDrive: false,
    generateTakes: takes.fn,
  };
  const pick = await pickerCall({ ...pickerCtx(root, repo), approvals: undefined, deps });
  assert.equal(pick.status, 403);
  assert.equal(pick.json.code, "APPROVAL_UNAVAILABLE");
  assert.equal(gen.calls.length + takes.calls.length, 0);
});

// A minimal valid body for a closed schema (an entry may carry its own `sampleArgs`).
function sampleArgs(schema) {
  const out = {};
  for (const k of schema.required ?? []) {
    const s = schema.properties[k];
    if (s.enum) out[k] = s.enum[0];
    else if (s.type === "string") out[k] = "x".repeat(Math.max(1, s.minLength ?? 1));
    else if (s.type === "integer" || s.type === "number") out[k] = s.minimum ?? 1;
    else if (s.type === "boolean") out[k] = false;
    else if (s.type === "array") out[k] = Array.from({ length: s.minItems ?? 0 }, () => "x");
    else if (s.type === "object") out[k] = sampleArgs(s);
  }
  return out;
}
const FIXTURE = {
  name: "art_boundary_fixture",
  kind: "domain",
  paid: true,
  destructive: false,
  description: "a paid fixture",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["prompt"],
    properties: { prompt: { type: "string" } },
  },
  quote: () => ({ usd: 0.04, model: "m", count: 1 }),
  handler: () => ({}),
};

// The store reads a paid entry's quote needs beyond its arguments (no store is mounted here).
const extractStore = () => {
  const base = imageCtx("pb-extract-");
  allocateImageIds(base.root, 1);
  putImage(base.root, {
    imageId: "i-001",
    pngBytes: gemPng(),
    slug: "gem",
    displayName: "Gem",
    source: "uploaded",
    billing: {},
    w: 48,
    h: 40,
  });
  return { ...base, cfg: CFG };
};
const SAMPLE_DEPS = {
  art_generate_image: { studio: { cfg: CFG } },
  get art_extract() {
    return { studio: extractStore() };
  },
  art_retake: {
    readTakeJob: () => ({
      request: { modelId: MODEL, prompt: "walks", durationSec: 8, aspectRatio: "16:9" },
    }),
  },
};

// art_extract reads its source: a stored image in SAMPLE_DEPS' store, not a repo file.
const SAMPLE_ARGS = { art_extract: { mode: "mask", fromImageId: "i-001", target: "the gem" } };

test("paid-boundary dynamic: a paid tool without a page button answers needs_confirmation to a bare tool call", async () => {
  const paid = ACTIONS.filter((a) => a.paid && a.button === false);
  assert.ok(paid.length > 0, "the test must cover the button-less paid entries");
  for (const entry of paid) {
    let reserved = 0;
    const actions = [{ ...entry, handler: () => ({ reserved: ++reserved }) }];
    const approvals = createApprovals({ pageKey: PAGE_KEY });
    const deps = SAMPLE_DEPS[entry.name] ?? {};
    const call = (args) => invoke(entry.name, args, { via: "mcp" }, { actions, deps, approvals });
    const body = SAMPLE_ARGS[entry.name] ?? entry.sampleArgs ?? sampleArgs(entry.schema);
    const first = await call(body);
    assert.equal(first.status, "needs_confirmation", `${entry.name}: ${JSON.stringify(first)}`);
    assert.equal(reserved, 0, entry.name);
    approvals.decide(first.requestId, { decision: "approve" });
    assert.deepEqual(await call({ ...body, approval_request: first.requestId }), { reserved: 1 });
  }
});

test("paid-boundary dynamic: every paid /api/action/<name> answers needs_confirmation to the link token alone", async () => {
  const paid = [...ACTIONS.filter((a) => a.paid && a.button !== false), FIXTURE];
  for (const entry of paid) {
    let reserved = 0;
    const actions = [{ ...entry, handler: () => ({ reserved: ++reserved }) }];
    const approvals = createApprovals({ pageKey: PAGE_KEY });
    const deps = SAMPLE_DEPS[entry.name] ?? {};
    const s = await serveRoutes({
      invoke: (n, a, m) => invoke(n, a, m, { actions, deps, approvals }),
    });
    try {
      const body = entry.sampleArgs ?? sampleArgs(entry.schema);
      const path = `/api/action/${entry.name}`;
      const first = await httpRequest(s.port, {
        method: "POST",
        path,
        headers: pageHeaders(s),
        body,
      });
      assert.equal(first.json.result?.status, "needs_confirmation", `${entry.name}: ${first.text}`);
      assert.equal(reserved, 0, entry.name);
      approvals.decide(first.json.result.requestId, { decision: "approve" });
      const retry = await httpRequest(s.port, {
        method: "POST",
        path,
        headers: pageHeaders(s, { [APPROVAL_HEADER]: first.json.result.requestId }),
        body,
      });
      assert.deepEqual(retry.json.result, { reserved: 1 }, `${entry.name}: ${retry.text}`);
      assert.equal(reserved, 1, entry.name);
    } finally {
      await s.close();
    }
  }
  const none = await serveRoutes({ invoke: (n, a, m) => invoke(n, a, m, { actions: [FIXTURE] }) });
  try {
    const r = await httpRequest(none.port, {
      method: "POST",
      path: `/api/action/${FIXTURE.name}`,
      headers: pageHeaders(none),
      body: { prompt: "x" },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "APPROVAL_UNAVAILABLE");
  } finally {
    await none.close();
  }
});
