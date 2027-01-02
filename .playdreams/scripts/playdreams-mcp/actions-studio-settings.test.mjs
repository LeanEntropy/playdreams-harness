// X0 (plan 2026-11-20 §10): the chat's Settings. studio_settings_get returns what the Settings page
// shows; studio_settings_set lowers a limit at once, turns a raise into a budget request (the
// existing approval flow) and changes the video host only after the owner's page Yes.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { applyRequest, pendingRequests, readAudit } from "../budget-requests.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { spendCaps } from "../spend-limits.mjs";
import { invoke } from "./action-registry.mjs";
import { settingKind } from "./actions-studio-settings.mjs";
import { BUDGET_ROUTE, createBudgetRoutes } from "./budget-routes.mjs";
import { createChatStore } from "./chat-store.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { createConfirmBindings } from "./trash-confirm.mjs";
import { createVideoSettingsRoutes, VIDEO_SETTINGS_ROUTE } from "./video-settings-routes.mjs";

const secretsPresent = { runcomfy: true, dashscope: true };

function scene(costLedger = { perDayUsd: 10 }) {
  const root = makeTempDir("x0-settings-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const config = JSON.stringify({ mode: "cli", costLedger }, null, 2);
  writeFileSync(join(root, ".playdreams", "config.json"), `${config}\n`);
  const clock = { t: 9_000_000 };
  const now = () => clock.t;
  let store = null;
  const hub = createLinkHub({ now, onChange: () => store?.linksChanged() });
  store = createChatStore({ hub, hostLinkId: "lnk_host", now, files: null, isAlive: () => true });
  hub.register({ linkId: "lnk_a", pid: 100, client: "claude-code", channel: false });
  const deps = {
    studio: { repoRoot: root, cfg: { secretsPresent } },
    chat: store,
    settingsConfirm: createConfirmBindings(),
    env: {},
    now,
    login: () => null,
  };
  const call = (name, args, chatId) =>
    invoke(name, args, { via: "mcp", linkId: "lnk_a", chatId }, { deps }).catch((e) => ({
      ok: false,
      code: e.code,
      error: e.message,
    }));
  const ask = () => store.accept({ tabId: "t", text: "switch the video host" }).chatId;
  const ledger = () =>
    JSON.parse(readFileSync(join(root, ".playdreams", "config.json"))).costLedger;
  return { root, clock, store, deps, call, ask, ledger };
}

/** The page's own GET bodies, through the real routes. */
async function pageView(root) {
  const ctx = { port: 0, token: "t".repeat(64), pageKey: "k".repeat(64) };
  const budget = createBudgetRoutes({ ctx, repoRoot: root, env: {} });
  const video = createVideoSettingsRoutes({ ctx, repoRoot: root, cfg: { secretsPresent } });
  const server = createServer(async (req, res) => {
    if (!(await budget.handle(req, res)) && !(await video.handle(req, res)))
      res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const get = (p) =>
    fetch(`http://127.0.0.1:${ctx.port}${p}`, {
      headers: { "x-sprite-studio-token": ctx.token },
    }).then((r) => r.json());
  try {
    return { budget: await get(BUDGET_ROUTE), video: await get(VIDEO_SETTINGS_ROUTE) };
  } finally {
    server.close();
  }
}

test("studio_settings_get returns what the Settings page shows", async () => {
  const s = scene();
  const got = await s.call("studio_settings_get", {});
  const page = await pageView(s.root);
  assert.deepEqual(got.limits, page.budget.limits);
  assert.deepEqual(got.modelBudgets, page.budget.modelBudgets);
  assert.deepEqual(got.spend, page.budget.spend);
  assert.deepEqual(got.pending, page.budget.pending);
  const { ok: _ok, ...video } = page.video;
  assert.deepEqual(got.video, video);
});

test("a first $1 run cap waits for the owner's Studio approval", async () => {
  const s = scene({});
  const r = await s.call("studio_settings_set", {
    changes: [{ key: "perRunUsd", usd: 1 }],
    reason: "x",
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.applied, {});
  assert.match(r.requested.id, /^bgt_/);
  assert.deepEqual(s.ledger(), {});
  assert.equal(spendCaps(s.root, {}).configCode, "BUDGET_NOT_SET");
  applyRequest(s.root, r.requested.id, {
    actor: "human",
    route: "studio-card",
    now: new Date(s.clock.t),
  });
  assert.equal(spendCaps(s.root, {}).configCode, undefined);
  assert.deepEqual(s.ledger(), { perRunUsd: 1 });
});

test("a first budget keeps every key together in one request", async () => {
  const s = scene({});
  const limits = { monthlyBudgetUsd: 5, requireApprovalAboveUsd: 0.1, "perModelMonthlyUsd.x": 2 };
  const r = await s.call("studio_settings_set", {
    changes: Object.entries(limits).map(([key, usd]) => ({ key, usd })),
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.applied, {});
  assert.deepEqual(r.requested.changes, limits);
  assert.equal(spendCaps(s.root, {}).configCode, "BUDGET_NOT_SET");
});

test("a mixed edit lowers an existing limit but requests daily pre-approval", async () => {
  const s = scene({ perRunUsd: 5 });
  const r = await s.call("studio_settings_set", {
    changes: [
      { key: "perRunUsd", usd: 2 },
      { key: "perDayUsd", usd: 4 },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.applied, { perRunUsd: 2 });
  assert.deepEqual(s.ledger(), { perRunUsd: 2 });
  assert.deepEqual(r.requested.changes, { perDayUsd: 4 });
});

test("a lower applies at once and is audited from the chat", async () => {
  const s = scene();
  const r = await s.call("studio_settings_set", { changes: [{ key: "perDayUsd", usd: 4 }] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.applied, { perDayUsd: 4 });
  assert.equal(r.requested, null);
  assert.equal(s.ledger().perDayUsd, 4);
  assert.equal(readAudit(s.root, 5).at(-1).route, "studio-chat");
});

test("a raise becomes a budget request and changes nothing yet", async () => {
  const s = scene();
  const r = await s.call("studio_settings_set", {
    changes: [{ key: "perDayUsd", usd: 25 }],
    reason: "a long video batch",
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.applied, {});
  assert.match(r.requested.id, /^bgt_/);
  assert.equal(s.ledger().perDayUsd, 10);
  assert.deepEqual(
    pendingRequests(s.root, new Date(s.clock.t)).map((p) => p.changes),
    [{ perDayUsd: 25 }],
  );
});

test("a video host change waits for the owner's page Yes, bound to the setting shown", async () => {
  const s = scene();
  const change = { changes: [{ key: "video.wanProvider", value: "dashscope" }] };
  const first = await s.call("studio_settings_set", change, s.ask());
  assert.equal(first.code, "CONFIRM_REQUIRED");
  assert.match(first.question, /dashscope/);
  const cfg = () => JSON.parse(readFileSync(join(s.root, ".playdreams", "config.json"))).video;
  assert.equal(cfg(), undefined);
  const retry = { ...change, confirm_ask_id: first.ask_id };
  assert.equal((await s.call("studio_settings_set", retry)).code, "NOT_CONFIRMED");
  s.store.accept({ tabId: "t", text: "Yes", askId: first.ask_id });
  const ok = await s.call("studio_settings_set", retry);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(cfg().wanProvider, "dashscope");
  assert.equal((await s.call("studio_settings_set", retry)).code, "CONFIRM_USED");
});

test("a No, an expired ask or a changed setting changes nothing", async () => {
  const s = scene();
  const change = { changes: [{ key: "video.wanProvider", value: "runcomfy" }] };
  const no = await s.call("studio_settings_set", change, s.ask());
  s.store.accept({ tabId: "t", text: "No", askId: no.ask_id });
  const r1 = await s.call("studio_settings_set", { ...change, confirm_ask_id: no.ask_id });
  assert.equal(r1.code, "NOT_CONFIRMED");
  const late = await s.call("studio_settings_set", change, s.ask());
  s.store.accept({ tabId: "t", text: "Yes", askId: late.ask_id });
  s.clock.t += 600_001;
  const r2 = await s.call("studio_settings_set", { ...change, confirm_ask_id: late.ask_id });
  assert.equal(r2.code, "CONFIRM_EXPIRED");
  const moved = await s.call("studio_settings_set", change, s.ask());
  s.store.accept({ tabId: "t", text: "Yes", askId: moved.ask_id });
  const cfgPath = join(s.root, ".playdreams", "config.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, video: { wanProvider: "dashscope" } }));
  const r3 = await s.call("studio_settings_set", { ...change, confirm_ask_id: moved.ask_id });
  assert.equal(r3.code, "SETTING_CHANGED");
  assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).video.wanProvider, "dashscope");
});

test("every key the Settings page can change has a kind", async () => {
  const s = scene();
  const view = await s.call("studio_settings_get", {});
  for (const k of [...view.limits, ...view.modelBudgets].map((l) => l.key))
    assert.equal(settingKind(k), "spend", k);
  assert.equal(settingKind("video.wanProvider"), "ownerAsk");
  assert.equal(settingKind("nonsense"), null);
});
