// The budget history and the Settings page's Approve / Decline / Delete, through the real studio
// host: every decision needs the page key (a keyless request, a foreign origin and a capture tab's
// no-key are refused and change nothing); Approve applies, Decline and Delete leave the config
// alone; and every outcome (plus direct Settings edits and chat decisions) lands in one history.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { budgetApproval } from "../../hooks/prompt-record.mjs";
import { createRequest, expireStale, REQUEST_TTL_MS, readHistory } from "../budget-requests.mjs";
import { renderSettings } from "../sprite-studio-assets/settings-view.js";
import { BUDGET_ROUTE } from "./approvals.mjs";
import { createStudioApp } from "./studio-app.mjs";
import { httpRequest, ignoredStoreDeps, makeProject } from "./studio-testkit.mjs";

const configOf = (root) => readFileSync(join(root, ".playdreams", "config.json"), "utf8");
const ask = (root, changes, reason = "batch of tiles") =>
  createRequest(root, { changes, reason, requester: "agent:jen" });

async function host() {
  const root = makeProject();
  writeFileSync(join(root, ".gitignore"), ".env\n");
  const app = await createStudioApp({
    root,
    generation: 1,
    hostLinkId: "lnk_h1",
    storeDeps: ignoredStoreDeps,
    isAlive: () => true,
    opener: () => {},
    login: "octo-cat",
    osEnvSnapshot: {},
  });
  const headers = ({ key, origin } = {}) => ({
    "x-sprite-studio-token": app.ctx.token,
    origin: origin ?? `http://127.0.0.1:${app.port}`,
    "content-type": "application/json",
    "x-pd-generation": String(app.ctx.generation),
    ...(key ? { "x-pd-page-key": key } : {}),
  });
  const decide = (id, decision, o = {}) =>
    httpRequest(app.port, {
      method: "POST",
      path: `/api/approve/${id}`,
      headers: headers(o),
      body: { decision, via: "settings" },
    });
  const get = (q = "") =>
    httpRequest(app.port, { path: `${BUDGET_ROUTE}${q}`, headers: headers() });
  return { root, app, decide, get, key: app.ctx.pageKey, headers };
}

test("Settings lists pending requests; Approve applies, Decline and Delete leave the config", async () => {
  const h = await host();
  try {
    const a = ask(h.root, { monthlyBudgetUsd: 25 });
    const d = ask(h.root, { perDayUsd: 40 });
    const x = ask(h.root, { "perModelMonthlyUsd.gpt-image-2.5-flare": 9 });
    const first = (await h.get()).json;
    const page = renderSettings(first, true);
    for (const attr of ["data-approve", "data-decline", "data-delete"])
      assert.ok(page.includes(`${attr}="${a.id}"`), attr);
    assert.match(page, /gpt-image-2\.5-flare monthly budget \$3\.00 \(default\) → \$9\.00/);
    assert.doesNotMatch(renderSettings(first, false), /data-approve=/, "no page key: no buttons");
    const pending = first.pending;
    assert.deepEqual(
      pending.map((r) => [r.id, r.requester, r.reason]),
      [a, d, x].map((r) => [r.id, "agent:jen", "batch of tiles"]),
    );
    assert.deepEqual(pending[0].from, { monthlyBudgetUsd: { present: false, value: null } });
    const before = configOf(h.root);
    for (const [r, dec] of [
      [d, "reject"],
      [x, "delete"],
    ]) {
      const res = await h.decide(r.id, dec, { key: h.key });
      assert.equal(res.status, 200, res.text);
    }
    assert.equal(configOf(h.root), before, "Decline and Delete never touch the config");
    const ok = await h.decide(a.id, "approve", { key: h.key });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(JSON.parse(configOf(h.root)).costLedger.monthlyBudgetUsd, 25);
    const view = (await h.get()).json;
    assert.deepEqual(view.pending, []);
    assert.deepEqual(
      view.history.map((e) => [e.event, e.requestId, e.route]),
      [
        ["approved", a.id, "settings-page"],
        ["deleted", x.id, "settings-page"],
        ["declined", d.id, "settings-page"],
        ["requested", x.id, "request"],
        ["requested", d.id, "request"],
        ["requested", a.id, "request"],
      ],
    );
    assert.equal(view.history[0].actor, "github:octo-cat");
    assert.match(
      renderSettings(view, true),
      /<b>Declined<\/b> · Daily budget \$25\.00 \(default\) → \$40\.00/,
    );
    assert.deepEqual([view.history[0].key, view.history[0].to], ["monthlyBudgetUsd", 25]);
    const again = await h.decide(d.id, "approve", { key: h.key });
    assert.equal(again.json.code, "ALREADY_DECIDED", "a declined request never applies later");
  } finally {
    await h.app.close();
  }
});

test("Approve, Decline and Delete are refused without the page key, from a foreign page, from a capture tab", async () => {
  const h = await host();
  try {
    const r = ask(h.root, { monthlyBudgetUsd: 50 });
    const before = configOf(h.root);
    for (const dec of ["approve", "reject", "delete"]) {
      for (const [why, o] of [
        ["keyless", {}],
        ["capture tab (no page key)", { key: null }],
        ["wrong key", { key: "f".repeat(64) }],
        ["foreign origin", { key: h.key, origin: "http://evil.example" }],
      ]) {
        const res = await h.decide(r.id, dec, o);
        assert.equal(res.status, 403, `${dec} ${why}: ${res.text}`);
      }
    }
    assert.equal(configOf(h.root), before);
    assert.deepEqual(
      (await h.get()).json.pending.map((p) => p.id),
      [r.id],
      "still pending",
    );
    assert.deepEqual(
      readHistory(h.root).entries.map((e) => e.event),
      ["requested"],
    );
  } finally {
    await h.app.close();
  }
});

test("history records direct Settings edits and chat approvals and declines, newest first", async () => {
  const h = await host();
  try {
    const edit = await httpRequest(h.app.port, {
      method: "POST",
      path: `${BUDGET_ROUTE}?history=5`,
      headers: h.headers({ key: h.key }),
      body: { changes: { perRunUsd: 1 } },
    });
    assert.equal(edit.status, 200, edit.text);
    assert.deepEqual(
      edit.json.history.map((e) => [e.event, e.key, e.route]),
      [["edited", "perRunUsd", "settings-page"]],
    );
    const env = { CLAUDE_PROJECT_DIR: h.root };
    const yes = ask(h.root, { monthlyBudgetUsd: 30 });
    const no = ask(h.root, { perDayUsd: 50 });
    const prompt = (p) =>
      budgetApproval(
        { prompt: p, hook_event_name: "UserPromptSubmit" },
        { env, login: "octo-cat", session: () => null },
      );
    // The terminal decides with the code only the page-key Settings route hands out.
    const codeFor = async (id, o = { key: h.key }) =>
      httpRequest(h.app.port, {
        method: "POST",
        path: BUDGET_ROUTE,
        headers: h.headers(o),
        body: { terminalCode: id },
      });
    assert.equal((await codeFor(yes.id, {})).status, 403, "no page key, no code");
    assert.equal((await prompt(`approve budget ${yes.id}`)).ok, false, "the id alone is refused");
    assert.equal((await prompt(`approve ${(await codeFor(yes.id)).json.code}`)).ok, true);
    const declined = await prompt(`decline ${(await codeFor(no.id)).json.code}`);
    assert.match(declined.message, /declined/);
    assert.equal(JSON.parse(configOf(h.root)).costLedger.perDayUsd, undefined);
    assert.equal(JSON.parse(configOf(h.root)).costLedger.monthlyBudgetUsd, 30);
    const { entries, total } = readHistory(h.root, { limit: 2 });
    assert.equal(total, 5);
    assert.deepEqual(
      entries.map((e) => [e.event, e.requestId, e.route]),
      [
        ["declined", no.id, "claude-chat"],
        ["approved", yes.id, "claude-chat"],
      ],
    );
    assert.equal(readHistory(h.root, { limit: 2, offset: 4 }).entries[0].event, "edited");
  } finally {
    await h.app.close();
  }
});

// The card decision route answers 409 STALE_GENERATION without x-pd-generation: Settings' keyed
// calls must send it (they once did not, so Approve on the Settings page always failed).
test("Settings' keyed calls send the tab's host generation", () => {
  const src = readFileSync(new URL("../sprite-studio-assets/settings.js", import.meta.url), "utf8");
  assert.match(src, /if \(keyed && gen\) headers\["x-pd-generation"\]/);
});

test("an expired request is recorded once and leaves the pending list", () => {
  const root = makeProject();
  const t0 = new Date("2026-12-01T00:00:00Z");
  const r = createRequest(root, {
    changes: { monthlyBudgetUsd: 50 },
    reason: "x",
    requester: "agent:jen",
    now: t0,
  });
  const later = new Date(t0.getTime() + REQUEST_TTL_MS + 1000);
  assert.equal(expireStale(root, later), 1);
  assert.equal(expireStale(root, later), 0, "recorded once");
  const [e] = readHistory(root).entries;
  assert.deepEqual([e.event, e.requestId, e.route], ["expired", r.id, "expiry"]);
});
