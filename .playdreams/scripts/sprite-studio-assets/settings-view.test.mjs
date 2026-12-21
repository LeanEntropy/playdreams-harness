// The Settings page loads on the running host from any tab (plan 2026-11-20 Task H1): a tab opened
// before the host restarted still reads the limits and the Video section, and every failure is a
// readable panel (what happened, what to do, Retry), never a raw code or "another generation".
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { BUDGET_ROUTE, createBudgetRoutes } from "../playdreams-mcp/budget-routes.mjs";
import {
  createVideoSettingsRoutes,
  VIDEO_SETTINGS_ROUTE,
} from "../playdreams-mcp/video-settings-routes.mjs";
import { mountVideoSection, renderVideoSection } from "./settings-video.js";
import { describeFailure, failurePanel, READ_ONLY_NOTE, renderSettings } from "./settings-view.js";

const TOKEN = "t".repeat(64);

/** A host whose generation is 8, as after a restart; the tab still carries generation 3. */
async function host() {
  const root = makeTempDir("settings-view-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), '{ "mode": "cli" }\n');
  const ctx = { port: 0, token: TOKEN, pageKey: "k".repeat(64), generation: 8 };
  const budget = createBudgetRoutes({ ctx, repoRoot: root });
  const video = createVideoSettingsRoutes({ ctx, repoRoot: root, cfg: { secretsPresent: {} } });
  const server = createServer(async (req, res) => {
    if (!(await budget.handle(req, res)) && !(await video.handle(req, res)))
      res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const get = async (path) => {
    const r = await fetch(`${origin}${path}`, {
      headers: { "x-sprite-studio-token": TOKEN, "x-pd-generation": "3", Origin: origin },
    });
    return { status: r.status, json: await r.json() };
  };
  return { get, close: () => server.close() };
}

test("a tab from before the host restarted renders the limits table and the Video section", async () => {
  const h = await host();
  try {
    const b = await h.get(BUDGET_ROUTE);
    assert.equal(b.status, 200);
    const page = renderSettings(b.json, false);
    assert.match(page, /<table class="st-limits">/);
    assert.match(page, /data-key="perRunUsd"/);
    assert.match(page, /id="st-video"/);
    assert.ok(page.includes(READ_ONLY_NOTE), "no page key: the read-only note");
    assert.doesNotMatch(page, /id="st-save"/);
    const v = await h.get(VIDEO_SETTINGS_ROUTE);
    assert.equal(v.status, 200);
    const section = renderVideoSection(v.json, false);
    assert.match(section, /<h2>Video<\/h2>/);
    for (const html of [page, section]) assert.doesNotMatch(html, /another generation/);
  } finally {
    h.close();
  }
});

const err = (code, message) => Object.assign(new Error(message), { code });
const CASES = [
  err("NO_SESSION", "this tab has no studio session"),
  err("BAD_TOKEN", "missing or incorrect X-Sprite-Studio-Token"),
  err("BAD_PAGE_KEY", "this route needs the page key"),
  err("STALE_GENERATION", "another generation"),
  err("UNREACHABLE", "the studio did not answer"),
  err("ERROR", "failed"),
  err("BAD_JSON", "the server sent a body that is not JSON (502)"),
  err(undefined, "request failed (500)"),
];

test("every error code renders as a readable panel with Retry, never a bare code", () => {
  for (const e of CASES) {
    const html = failurePanel(e, "load");
    const text = html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    assert.match(html, /role="alert"/, String(e.code));
    assert.match(
      html,
      /<button class="btn" type="button" data-retry="load" data-local="retry">Retry<\/button>/,
    );
    assert.doesNotMatch(html, /another generation/, String(e.code));
    const { what, todo } = describeFailure(e);
    assert.ok(what && todo, `${e.code}: what happened and what to do`);
    assert.notEqual(what, e.code);
    assert.ok(text.length > String(e.code ?? "").length + 20, `${e.code}: more than the code`);
  }
});

test("the session and page-key codes say what to do in the owner's words", () => {
  for (const code of ["NO_SESSION", "BAD_TOKEN"]) {
    const html = failurePanel(err(code, "x"), "load");
    assert.match(html, /This tab is not connected to the Studio\./);
    assert.match(html, /Reopen it from Claude \(studio_open\)/);
  }
  const key = describeFailure(err("BAD_PAGE_KEY", "this route needs the page key"));
  assert.equal(key.readOnly, true, "a refused key turns the controls read-only");
  assert.match(key.todo, /To change limits, open Settings with studio_open \(route: settings\)/);
  assert.match(failurePanel(err("ERROR", "the ledger is locked"), "load"), /the ledger is locked/);
});

test("the Video section shows the readable panel with Retry when its read fails", async () => {
  const hostEl = { innerHTML: "", addEventListener() {} };
  await mountVideoSection(hostEl, async () => Promise.reject(err("BAD_TOKEN", "x")), true);
  assert.match(hostEl.innerHTML, /<h2>Video<\/h2>/);
  assert.match(hostEl.innerHTML, /This tab is not connected to the Studio\./);
  assert.match(hostEl.innerHTML, /data-retry="video"/);
});
