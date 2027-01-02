// The Settings page's video route: a read needs the link token only (any generation the tab sends);
// a write needs the page key the running host holds, so a tab from an earlier host cannot write.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createVideoSettingsRoutes, VIDEO_SETTINGS_ROUTE } from "./video-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CONFIG = '{\n  "mode": "cli"\n}\n';

async function harness() {
  const root = makeTempDir("video-settings-routes-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), CONFIG);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY, generation: 7 };
  const cfg = { secretsPresent: { runcomfy: true, dashscope: true } };
  const routes = createVideoSettingsRoutes({ ctx, repoRoot: root, cfg });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (method, body, { key = PAGE_KEY, gen = "7" } = {}) => {
    const headers = { "x-sprite-studio-token": TOKEN, Origin: origin };
    if (gen !== null) headers["x-pd-generation"] = gen;
    if (key) headers["x-pd-page-key"] = key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${origin}${VIDEO_SETTINGS_ROUTE}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json() };
  };
  const config = () => readFileSync(join(root, ".playdreams", "config.json"), "utf8");
  return { call, config, close: () => server.close() };
}

test("GET with a valid token answers 200 for a stale or absent generation", async () => {
  const h = await harness();
  try {
    for (const gen of ["3", null, "7"]) {
      const r = await h.call("GET", undefined, { key: null, gen });
      assert.equal(r.status, 200, `generation ${gen}`);
      assert.equal(r.json.ok, true);
      assert.ok(Array.isArray(r.json.providers) && r.json.providers.length > 0);
      assert.doesNotMatch(JSON.stringify(r.json), /another generation/);
    }
  } finally {
    h.close();
  }
});

test("a write with a stale or missing page key answers 403 BAD_PAGE_KEY and writes nothing", async () => {
  const h = await harness();
  try {
    for (const key of ["o".repeat(64), null]) {
      const r = await h.call("POST", { wanProvider: "dashscope" }, { key, gen: "3" });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, "BAD_PAGE_KEY");
    }
    assert.equal(h.config(), CONFIG, "nothing written");
    const ok = await h.call("POST", { wanProvider: "dashscope" }, { gen: "3" });
    assert.equal(ok.status, 200, "the running host's page key writes, whatever the generation");
    assert.equal(JSON.parse(h.config()).video.wanProvider, "dashscope");
  } finally {
    h.close();
  }
});
