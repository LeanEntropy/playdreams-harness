// @policy-test
// The destructive boundary (plan "Studio host lock" → Secrets): no studio route acts on the link
// token alone where the artist must decide. Every registry entry marked `destructive` that has a
// page route is gated there like the paid routes: the page key runs it as the artist's own click,
// the link token alone answers 428 and pushes a $0 confirm card (never auto-approved), an approved
// retry runs once, and a studio with no approvals answers 403. Static: who calls the destructive
// domain functions. Every operation is a spy — nothing is cancelled or written to a game dir. $0.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { makeRepo, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { ACTIONS } from "./playdreams-mcp/action-registry.mjs";
import { APPROVAL_HEADER, PAGE_KEY_HEADER } from "./playdreams-mcp/approvals.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { apiFetch } from "./sprite-studio-assets/ss-common.js";
import { createCharacter } from "./sprite-studio-store-core.mjs";

const PLAYDREAMS = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_SUPPORT = /\.test\.(mjs|js|ts)$|(^|\/)lib\/[^/]*(fixture|testkit)[^/]*\.mjs$/;
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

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
    .map((p) => ({
      rel: relative(PLAYDREAMS, p).replaceAll("\\", "/"),
      text: code(readFileSync(p, "utf8")),
    }))
    .filter((f) => !TEST_SUPPORT.test(f.rel));
}

// The destructive domain functions: the module that defines each, matched by import + name.
const DOMAIN = [
  { fn: "cancelTake", module: "sprite-studio-take-cancel" },
  { fn: "runExport", module: "sprite-studio-api-export" },
  { fn: "exportGodot", module: "sprite-studio-export-godot" },
  { fn: "exportUnity", module: "sprite-studio-export-unity" },
  { fn: "exportPhaser", module: "sprite-studio-export-phaser" },
];
/** Every module allowed to call one, with its reason. A `route` must run the confirm gate first. */
const CALLERS = new Map([
  [
    "scripts/sprite-studio-api-generate.mjs",
    { route: true, why: "POST job/<c>/<a>/<t>/cancel: confirmDestructive runs before cancelTake" },
  ],
  [
    "scripts/sprite-studio-api-export.mjs",
    {
      route: true,
      why: "POST export/<c>/<a>: confirmDestructive runs before runExport (which calls the adapters)",
    },
  ],
  [
    "scripts/playdreams-mcp/actions-art-takes.mjs",
    { why: "art_cancel: destructive entry, invoke runs approvals.confirm first" },
  ],
  [
    "scripts/playdreams-mcp/actions-art-records.mjs",
    { why: "art_export: destructive entry, invoke runs approvals.confirm first" },
  ],
  [
    "scripts/playdreams-mcp/actions-studio-sprite-record.mjs",
    { why: "studio_sprite_export: destructive entry, invoke runs approvals.confirm first" },
  ],
  [
    "scripts/sprite-studio-reconcile.mjs",
    { why: "the reconcile CLI's --cancel: a terminal command, outside the server boundary" },
  ],
  [
    "scripts/sprite-studio-export.mjs",
    { why: "the export CLI: a terminal command, outside the server boundary" },
  ],
]);

test("destructive-boundary static: only listed modules call the destructive domain functions", () => {
  const found = new Set();
  for (const f of sources())
    for (const { fn, module } of DOMAIN) {
      const imports = new RegExp(`from\\s+["'][^"']*${module}(\\.mjs)?["']`).test(f.text);
      // The defining module counts only for runExport (its own export route calls it).
      const own = fn === "runExport" && f.rel.endsWith(`/${module}.mjs`);
      const calls = new RegExp(`\\b${fn}\\b[\\s)]*\\(`).test(f.text);
      if ((imports || own) && calls) found.add(f.rel);
    }
  const unlisted = [...found].filter((r) => !CALLERS.has(r));
  assert.deepEqual(unlisted, [], "list each new caller in CALLERS with its reason");
  for (const [rel, { route }] of CALLERS) {
    assert.ok(
      found.has(rel),
      `${rel} no longer calls a destructive function: drop it from CALLERS`,
    );
    if (route) {
      const t = sources().find((f) => f.rel === rel).text;
      assert.match(t, /\bconfirmDestructive\s*\(/, `${rel} must run confirmDestructive`);
    }
  }
});

// The page route behind each destructive entry's button, and the ctx.deps spy that stands in for it.
const ROUTES = {
  art_cancel: {
    path: "job/goblin/walk/t-001/cancel",
    body: {},
    spy: "cancelTake",
    out: { ok: true },
  },
  art_export: {
    path: "export/goblin/walk",
    body: { engine: "godot" },
    ifMatch: "2",
    spy: "runExport",
    out: { files: [] },
  },
  // The Sprites page's Export (sprite-view.js) posts the same keyed export route, so its card is
  // that route's art_export confirm.
  studio_sprite_export: {
    path: "export/goblin/walk",
    body: { engine: "godot" },
    ifMatch: "2",
    spy: "runExport",
    out: { files: [] },
    card: "art_export",
  },
};

test("destructive-boundary: every destructive registry entry has its page route listed", () => {
  const destructive = ACTIONS.filter((a) => a.destructive && a.button !== false).map((a) => a.name);
  assert.ok(destructive.length >= 2);
  assert.deepEqual(destructive.sort(), Object.keys(ROUTES).sort());
});

const MODEL = "veo-3.1-fast-generate-preview";
const provider = {
  info: {
    providerId: "google",
    models: [
      { id: MODEL, modes: [{ durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: 0.8 }] },
    ],
  },
  estimateCost: () => ({ currency: "USD", upperBoundUsd: 0.8, basis: "stub" }),
  submit: async () => ({
    providerJobId: "prov-1",
    submittedAt: "2026-11-15T10:00:00.000Z",
    providerState: "processing",
  }),
  poll: async () => ({
    state: "running",
    progress: null,
    billing: { status: "unknown", usd: null },
    error: null,
    raw: {},
  }),
  cancel: async () => ({ ok: true }),
};

async function call(ctx, method, path, body, headers = {}, { linkOnly = false } = {}) {
  const r = res();
  const req = request(method, `/api/art-studio/${path}`, body, headers);
  if (linkOnly) delete req.headers[PAGE_KEY_HEADER];
  await handlePickerApi(req, r, ctx);
  return { status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}

/** A store with goblin/walk and one in-flight take (t-001), plus a spy for `route.spy`. */
async function setup(prefix, route, over = {}) {
  const { repo, root } = makeRepo(prefix);
  const now = () => "2026-11-15T10:00:00.000Z";
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now });
  const calls = [];
  const spy = async (...args) => {
    calls.push(args);
    return route.out;
  };
  const deps = { provider, providerCtx: { apiKey: "k" }, autoDrive: false, [route.spy]: spy };
  const ctx = { ...pickerCtx(root, repo), deps, ...over };
  if (ctx.approvals) {
    const take = {
      characterId: "goblin",
      actionId: "walk",
      prompt: "walks",
      model: MODEL,
      durationSec: 8,
      count: 1,
    };
    const gen = await call(ctx, "POST", "generate", take, { "idempotency-key": "sk_d" });
    assert.equal(gen.status, 202, JSON.stringify(gen.json));
  }
  return { ctx, calls };
}
const hdr = (route, extra = {}) => ({
  ...(route.ifMatch ? { "if-match": route.ifMatch } : {}),
  ...extra,
});

for (const [name, route] of Object.entries(ROUTES)) {
  test(`destructive-boundary: POST ${route.path} (${name}) needs the page key or a confirmed card`, async () => {
    const { ctx, calls } = await setup(`db-${name}-`, route);
    ctx.approvals.setCap({ linkId: "lnk_a", usd: 100 }); // the auto-approve cap never covers a destructive confirm
    const first = await call(ctx, "POST", route.path, route.body, hdr(route), { linkOnly: true });
    assert.equal(first.status, 428, JSON.stringify(first.json));
    assert.equal(first.json.code, "NEEDS_CONFIRMATION");
    assert.equal(first.json.status, "needs_confirmation");
    assert.equal(first.json.quote.usd, 0);
    assert.equal(calls.length, 0, "the link token alone does nothing");
    const pending = ctx.approvals.pending().find((c) => c.requestId === first.json.requestId);
    assert.deepEqual([pending?.name, pending?.kind], [route.card ?? name, "destructive"]);
    const unapproved = await call(
      ctx,
      "POST",
      route.path,
      route.body,
      hdr(route, { [APPROVAL_HEADER]: first.json.requestId }),
      { linkOnly: true },
    );
    assert.equal(unapproved.status, 403);
    assert.equal(calls.length, 0);
    ctx.approvals.decide(first.json.requestId, { decision: "approve" });
    const retry = await call(
      ctx,
      "POST",
      route.path,
      route.body,
      hdr(route, { [APPROVAL_HEADER]: first.json.requestId }),
      { linkOnly: true },
    );
    assert.equal(retry.status, 200, JSON.stringify(retry.json));
    assert.equal(calls.length, 1, "an approved retry runs once");
    const replay = await call(
      ctx,
      "POST",
      route.path,
      route.body,
      hdr(route, { [APPROVAL_HEADER]: first.json.requestId }),
      { linkOnly: true },
    );
    assert.equal(replay.json.code, "APPROVAL_USED", JSON.stringify(replay.json));
    assert.equal(calls.length, 1, "a used confirm never runs the route twice");
    const own = await call(ctx, "POST", route.path, route.body, hdr(route));
    assert.equal(own.status, 200, JSON.stringify(own.json));
    assert.equal(calls.length, 2, "the page key is the artist's own click");
  });

  test(`destructive-boundary: POST ${route.path} (${name}) with no ctx.approvals answers 403`, async () => {
    const { ctx, calls } = await setup(`db-${name}-none-`, route, { approvals: undefined });
    const r = await call(ctx, "POST", route.path, route.body, hdr(route));
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.code, "APPROVAL_UNAVAILABLE");
    assert.equal(calls.length, 0);
  });
}

test("destructive-boundary page: apiFetch sends the page key only when asked (keyed)", async () => {
  const seen = [];
  const fetch = async (_url, init) => {
    seen.push(init.headers);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  globalThis.SS_PAGE = { pageKey: "p".repeat(64) };
  try {
    await apiFetch("x", { method: "POST", body: {}, keyed: true }, { fetch, token: "t" });
    await apiFetch("x", { method: "POST", body: {} }, { fetch, token: "t" });
  } finally {
    delete globalThis.SS_PAGE;
  }
  assert.equal(seen[0][PAGE_KEY_HEADER], "p".repeat(64));
  assert.equal(seen[1][PAGE_KEY_HEADER], undefined);
});

test("destructive-boundary page: the Cancel and Export buttons post with the page key", () => {
  const assets = join(PLAYDREAMS, "scripts", "sprite-studio-assets");
  const gen = readFileSync(join(assets, "picker-generate.js"), "utf8");
  const act = readFileSync(join(assets, "picker-actions.js"), "utf8");
  assert.match(gen, /\/cancel`, \{.*\bkeyed: true\b/);
  assert.match(act, /`export\/\$\{characterId\}\/\$\{actionId\}`, \{.*\bkeyed: true\b/);
});
