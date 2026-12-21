// Screenshot retention on the Settings page and from the chat (owner request 2026-12-16): the same
// config value (`screenshots.retention`) through the page's route and studio_settings_set, shown by
// studio_settings_get with its source; a value in the env wins and the page says which key to remove.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { RETENTION_ENV } from "../lib/screenshot-retention.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  renderScreenshotsSection,
  SCREENSHOTS_ROUTE,
} from "../sprite-studio-assets/settings-screenshots.js";
import { renderSettings } from "../sprite-studio-assets/settings-view.js";
import { invoke } from "./action-registry.mjs";
import { PAGE_ACTIONS } from "./studio-parity.mjs";
import { createVideoSettingsRoutes, SCREENSHOTS_SETTINGS_ROUTE } from "./video-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);

function home(env = "") {
  const root = makeTempDir("shot-settings-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), '{\n  "mode": "cli"\n}\n');
  if (env) writeFileSync(join(root, ".env"), env);
  return root;
}
const config = (root) => JSON.parse(readFileSync(join(root, ".playdreams", "config.json"), "utf8"));
const deps = (root) => ({ studio: { repoRoot: root, cfg: {} }, env: {}, envSnapshot: {} });
const tool = (name, args, root) =>
  invoke(name, args, { via: "mcp" }, { deps: deps(root) }).catch((e) => ({
    code: e.code,
    message: e.message,
  }));

test("studio_settings_get shows the retention, its source and the env key", async () => {
  const r = await tool("studio_settings_get", {}, home());
  assert.equal(r.screenshots.effective, 200);
  assert.equal(r.screenshots.source, "default");
  assert.equal(r.screenshots.envVar, RETENTION_ENV);
  assert.equal(r.screenshots.key, "screenshots.retention");
});

test("studio_settings_set changes screenshots.retention; a bad value is refused, nothing written", async () => {
  const root = home();
  const ok = await tool(
    "studio_settings_set",
    { changes: [{ key: "screenshots.retention", value: "150" }] },
    root,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.applied["screenshots.retention"], 150);
  assert.equal(config(root).screenshots.retention, 150);
  assert.equal(ok.settings.screenshots.effective, 150);
  const off = await tool(
    "studio_settings_set",
    { changes: [{ key: "screenshots.retention", value: "off" }] },
    root,
  );
  assert.equal(off.applied["screenshots.retention"], 0);
  for (const value of ["3", "lots"]) {
    const bad = await tool(
      "studio_settings_set",
      { changes: [{ key: "screenshots.retention", value }] },
      root,
    );
    assert.equal(bad.code, "BAD_VALUE", value);
  }
  assert.equal(config(root).screenshots.retention, 0, "the refused values wrote nothing");
  const mixed = await tool(
    "studio_settings_set",
    {
      changes: [
        { key: "screenshots.retention", value: "50" },
        { key: "video.wanProvider", value: "" },
      ],
    },
    root,
  );
  assert.equal(mixed.code, "BAD_ARGS");
});

test("an env value wins: the tool and the page say so and name the key", async () => {
  const root = home(`${RETENTION_ENV}=40\n`);
  const r = await tool("studio_settings_get", {}, root);
  assert.deepEqual(
    [r.screenshots.effective, r.screenshots.source, r.screenshots.envOverride],
    [40, "env", true],
  );
  const html = renderScreenshotsSection(r.screenshots, true);
  assert.match(html, /PLAYDREAMS_SCREENSHOT_RETENTION/);
  assert.match(html, /\.env/);
  assert.match(html, /40/);
});

test("the page section: number input, keep-everything box, read-only without the page key", () => {
  const v = {
    key: "screenshots.retention",
    effective: 200,
    configured: null,
    source: "default",
    envVar: RETENTION_ENV,
    envOverride: false,
    default: 200,
    min: 10,
    warning: null,
  };
  const edit = renderScreenshotsSection(v, true);
  assert.match(edit, /<h2>Screenshots<\/h2>/);
  assert.match(edit, /id="st-shots-keep"[^>]*type="number"[^>]*min="10"/);
  assert.match(edit, /id="st-shots-all"/);
  assert.match(edit, /id="st-shots-save"/);
  assert.match(edit, /Screenshots<\/strong> chip/);
  const ro = renderScreenshotsSection(v, false);
  assert.doesNotMatch(ro, /id="st-shots-save"/);
  const warned = renderScreenshotsSection({ ...v, warning: "[screenshots] x: <b>bad</b>" }, true);
  assert.match(warned, /&lt;b&gt;bad/, "server text is escaped");
  assert.match(
    renderSettings(
      { limits: [], modelBudgets: [], pending: [], budgetHistory: [], spend: {} },
      true,
    ),
    /id="st-screenshots"/,
  );
});

test("the page's route reads with the token and writes with the page key", async () => {
  assert.equal(SCREENSHOTS_ROUTE, SCREENSHOTS_SETTINGS_ROUTE);
  assert.ok(
    PAGE_ACTIONS.some((r) => r.id === `POST ${SCREENSHOTS_SETTINGS_ROUTE}`),
    "studio-parity lists the route",
  );
  const root = home();
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY, generation: 1 };
  const routes = createVideoSettingsRoutes({ ctx, repoRoot: root, cfg: {} });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (method, body, key = PAGE_KEY) => {
    const headers = { "x-sprite-studio-token": TOKEN, Origin: origin, "x-pd-generation": "1" };
    if (key) headers["x-pd-page-key"] = key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${origin}${SCREENSHOTS_SETTINGS_ROUTE}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json() };
  };
  try {
    const g = await call("GET", undefined, null);
    assert.equal(g.status, 200);
    assert.equal(g.json.effective, 200);
    assert.equal((await call("POST", { retention: 90 }, null)).status, 403);
    const w = await call("POST", { retention: 90 });
    assert.equal(w.status, 200);
    assert.equal(w.json.effective, 90);
    assert.equal(config(root).screenshots.retention, 90);
    const bad = await call("POST", { retention: "2" });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.code, "BAD_VALUE");
    const cleared = await call("POST", { retention: null });
    assert.equal(cleared.json.effective, 200, "null goes back to the default");
  } finally {
    server.close();
  }
});
