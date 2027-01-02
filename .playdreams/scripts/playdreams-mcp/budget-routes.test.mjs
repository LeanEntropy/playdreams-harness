// The Settings routes: the read needs the link token; a write needs the page key (the approval
// card's bar), writes only costLedger, refuses bad input, and asks a second "yes" for a big raise.
// A budget request is an approval card: the human's Approve applies it once and audits it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequest, readAudit } from "../budget-requests.mjs";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { BUDGET_ROUTE, createBudgetRoutes } from "./budget-routes.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CONFIG = '{\n  "mode": "cli",\n  "gameDir": "."\n}\n';
const configOf = (root) => readFileSync(join(root, ".playdreams", "config.json"), "utf8");

async function harness() {
  const root = makeTempDir("budget-routes-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), CONFIG);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY, generation: 3 };
  const pushed = [];
  const routes = createBudgetRoutes({
    ctx,
    repoRoot: root,
    login: "octo-cat",
    broadcast: (e, d) => pushed.push([e, d]),
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (method, body, { key = PAGE_KEY, token = TOKEN, gen = "3" } = {}) => {
    const headers = { "x-sprite-studio-token": token, Origin: origin };
    if (gen !== null) headers["x-pd-generation"] = gen;
    if (key) headers["x-pd-page-key"] = key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${origin}${BUDGET_ROUTE}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json() };
  };
  return { root, routes, pushed, call, close: () => server.close() };
}

test("GET shows the limits, their sources, spend and the viewer; the token alone is enough", async () => {
  const h = await harness();
  try {
    const { status, json } = await h.call("GET", undefined, { key: null });
    assert.equal(status, 200);
    assert.deepEqual(
      json.limits.map((l) => [l.key, l.source]),
      [
        ["requireApprovalAboveUsd", "default"],
        ["perRunUsd", "default"],
        ["perDayUsd", "default"],
        ["monthlyBudgetUsd", "default"],
      ],
    );
    assert.deepEqual(json.spend, { dayUsd: 0, monthUsd: 0 });
    assert.deepEqual(json.viewer, { label: "octo-cat", actor: "github:octo-cat" });
    assert.equal((await h.call("GET", undefined, { token: "x" })).status, 403);
  } finally {
    h.close();
  }
});

test("POST without the page key (a session holding only the link token) is refused", async () => {
  const h = await harness();
  try {
    const body = { changes: { perRunUsd: 1 } };
    for (const key of [null, "wrong"]) {
      const r = await h.call("POST", body, { key });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, "BAD_PAGE_KEY");
    }
    // A tab still holding an earlier host's page key cannot write.
    const stale = await h.call("POST", body, { key: "o".repeat(64), gen: "2" });
    assert.equal(stale.status, 403);
    assert.equal(stale.json.code, "BAD_PAGE_KEY");
    assert.equal(configOf(h.root), CONFIG, "nothing written");
  } finally {
    h.close();
  }
});

test("GET answers 200 whatever generation the tab sends: stale, absent or current", async () => {
  const h = await harness();
  try {
    for (const gen of ["2", null, "3"]) {
      const r = await h.call("GET", undefined, { key: null, gen });
      assert.equal(r.status, 200, `generation "${gen}"`);
      assert.equal(r.json.limits.length, 4);
      assert.doesNotMatch(JSON.stringify(r.json), /another generation/);
    }
    const write = await h.call("POST", { changes: { perRunUsd: 2 } }, { gen: "9" });
    assert.equal(write.status, 200, "the page key, not the generation, guards a write");
  } finally {
    h.close();
  }
});

test("POST writes only costLedger, audits as github:<login>, refuses bad input", async () => {
  const h = await harness();
  try {
    const ok = await h.call("POST", { changes: { perRunUsd: 2, monthlyBudgetUsd: 8 } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const cfg = JSON.parse(configOf(h.root));
    assert.deepEqual(cfg, {
      mode: "cli",
      gameDir: ".",
      costLedger: { perRunUsd: 2, monthlyBudgetUsd: 8 },
    });
    const audit = readAudit(h.root);
    assert.deepEqual(
      audit.map((a) => [a.key, a.to, a.actor, a.route]),
      [
        ["perRunUsd", 2, "github:octo-cat", "settings-page"],
        ["monthlyBudgetUsd", 8, "github:octo-cat", "settings-page"],
      ],
    );
    for (const changes of [
      { perRunUsd: -1 },
      { perDayUsd: null },
      { nope: 1 },
      { perRunUsd: 9999 },
    ]) {
      const r = await h.call("POST", { changes });
      assert.equal(r.status, 400, JSON.stringify(changes));
    }
  } finally {
    h.close();
  }
});

test("per-model budgets: GET lists every catalogue model at $3; a Settings edit persists", async () => {
  const h = await harness();
  const key = "perModelMonthlyUsd.gpt-image-2.5-flare";
  try {
    const before = (await h.call("GET", undefined, { key: null })).json.modelBudgets;
    const flare = before.find((m) => m.key === key);
    assert.deepEqual(
      [flare.configured, flare.effective, flare.source, flare.spentUsd],
      [3, 3, "default", 0],
    );
    assert.ok(before.some((m) => m.kind === "video") && before.every((m) => m.configured === 3));
    const ok = await h.call("POST", { changes: { [key]: 5 }, expect: { [key]: flare.config } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.deepEqual(JSON.parse(configOf(h.root)).costLedger, {
      perModelMonthlyUsd: { "gpt-image-2.5-flare": 5 },
    });
    assert.equal(ok.json.modelBudgets.find((m) => m.key === key).source, "config");
    const [a] = readAudit(h.root);
    assert.deepEqual([a.key, a.from, a.fromDefault, a.to], [key, null, true, 5]);
    assert.equal((await h.call("POST", { changes: { [key]: null } })).status, 400, "never off");
  } finally {
    h.close();
  }
});

test("a big raise needs confirm: true", async () => {
  const h = await harness();
  try {
    const r = await h.call("POST", { changes: { monthlyBudgetUsd: null } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, "CONFIRM_REQUIRED");
    assert.deepEqual(r.json.keys, ["monthlyBudgetUsd"]);
    assert.equal(configOf(h.root), CONFIG);
    const yes = await h.call("POST", { changes: { monthlyBudgetUsd: null }, confirm: true });
    assert.equal(yes.status, 200);
    assert.equal(JSON.parse(configOf(h.root)).costLedger.monthlyBudgetUsd, null);
  } finally {
    h.close();
  }
});

test("budget request -> card -> Approve: applied once and audited", async () => {
  const h = await harness();
  try {
    h.routes.tick(); // the first tick only learns what is already there
    const r = createRequest(h.root, {
      changes: { perDayUsd: 40 },
      reason: "batch",
      requester: "agent:jen",
    });
    h.routes.tick();
    const [event, card] = h.pushed.at(-1);
    assert.equal(event, "approval");
    assert.deepEqual(
      { id: card.requestId, kind: card.kind, state: card.state },
      { id: r.id, kind: "budget", state: "pending" },
    );
    assert.match(card.budget.change, /Daily budget \$25\.00 \(default\) → \$40\.00/);
    assert.match(card.budget.requester, /asked by Jen \(own initiative\); filed by Jen/);
    assert.deepEqual(
      h.routes.cards().map((c) => c.requestId),
      [r.id],
    );
    assert.throws(() => h.routes.decide(r.id, { decision: "maybe" }), /approve, reject or delete/);
    assert.deepEqual(h.routes.decide(r.id, { decision: "approve" }).state, "approved");
    assert.equal(JSON.parse(configOf(h.root)).costLedger.perDayUsd, 40);
    const [a] = readAudit(h.root);
    assert.deepEqual([a.actor, a.route, a.requestId], ["github:octo-cat", "studio-card", r.id]);
    assert.throws(
      () => h.routes.decide(r.id, { decision: "approve" }),
      (e) => e.code === "ALREADY_DECIDED",
    );
    assert.equal(readAudit(h.root).length, 1);
    assert.deepEqual(h.routes.cards(), []);
  } finally {
    h.close();
  }
});

// Another process (the chat prompt hook applying a request) mid read-modify-write: it holds the
// shared lock, reads the ledger, waits, then writes from what it read. A Settings save in that window
// must wait for the lock; without it, one of the two changes is silently lost.
const RMW_CHILD = (lib, root) => `
const { withBudgetLock } = await import(${JSON.stringify(lib)});
const { readFileSync, writeFileSync } = await import("node:fs");
const file = ${JSON.stringify(join(root, ".playdreams", "config.json"))};
withBudgetLock(${JSON.stringify(root)}, () => {
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  console.log("locked");
  const t = Date.now() + 700; while (Date.now() < t) {}
  cfg.costLedger = { ...(cfg.costLedger ?? {}), monthlyBudgetUsd: 20 };
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\\n");
});
console.log("applied");`;

test("cross-process race: a Settings save never erases a change another process applies", async () => {
  const h = await harness();
  try {
    const lib = pathToFileURL(join(HERE, "..", "budget-settings.mjs")).href;
    const child = spawn(process.execPath, ["--input-type=module", "-e", RMW_CHILD(lib, h.root)], {
      windowsHide: true,
      env: spawnEnvForTests(),
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    const exited = new Promise((res) => child.on("exit", res));
    while (!out.includes("locked")) await new Promise((res) => setTimeout(res, 10));
    const save = await h.call("POST", { changes: { perRunUsd: 2 } });
    await exited;
    assert.match(out, /applied/);
    assert.equal(save.status, 200, JSON.stringify(save.json));
    assert.deepEqual(JSON.parse(configOf(h.root)).costLedger, {
      monthlyBudgetUsd: 20,
      perRunUsd: 2,
    });
  } finally {
    h.close();
  }
});

test("CAS: a save whose snapshot of a changed key is stale answers STALE and writes nothing", async () => {
  const h = await harness();
  try {
    const stale = { perRunUsd: { present: true, value: 9 } };
    const r = await h.call("POST", { changes: { perRunUsd: 2 }, expect: stale });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, "STALE");
    assert.equal(configOf(h.root), CONFIG);
  } finally {
    h.close();
  }
});
