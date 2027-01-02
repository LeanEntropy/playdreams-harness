// The Owner controls (owner request 2026-12-17): the fix budget (PLAYDREAMS_FIX_BUDGET in the owner's
// .env wins over the Studio default; a feature's own budget wins over both), the template-scan skip
// and clearing a review rejection. The page's route writes them with the page key, recorded as the
// owner's; without the key nothing is written; the agent's studio_settings_set only LOWERS a fix
// budget and refuses the rest OWNER_ONLY.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { fixBudgetOf, projectFixBudget } from "../fix-budget.mjs";
import { openRejection, REVIEW_REJECTIONS_DIR } from "../lib/review-findings.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { SCOPE_STATE } from "../paths.mjs";
import { GateError, setFeatureStatus } from "../scope-state.mjs";
import { renderOwnerSection } from "../sprite-studio-assets/settings-owner.js";
import { invoke } from "./action-registry.mjs";
import { OWNER_SETTINGS_ROUTE } from "./owner-settings-routes.mjs";
import { createVideoSettingsRoutes } from "./video-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);

function home({
  env = "",
  feature = { id: "F1", status: "reviewed", fixAttempts: 3, fixBudget: null },
} = {}) {
  const root = makeTempDir("owner-settings-");
  mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), '{\n  "mode": "cli"\n}\n');
  const s = { engine: { engine: "godot" }, templateScan: { status: "pending" }, feature };
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify(s));
  if (env) writeFileSync(join(root, ".env"), env);
  return root;
}
const ledger = (root) => JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
const reject = (root, id) => {
  mkdirSync(join(root, REVIEW_REJECTIONS_DIR), { recursive: true });
  writeFileSync(
    join(root, REVIEW_REJECTIONS_DIR, `${id}.json`),
    JSON.stringify({ verdict: "fail", at: "2026-12-17T00:00:00Z" }),
  );
};

async function serve(root) {
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY, generation: 1 };
  const routes = createVideoSettingsRoutes({ ctx, repoRoot: root, cfg: {} });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (body, key = PAGE_KEY) => {
    const headers = { "x-sprite-studio-token": TOKEN, Origin: origin };
    if (key) headers["x-pd-page-key"] = key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${origin}${OWNER_SETTINGS_ROUTE}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json() };
  };
  return { call, close: () => server.close() };
}

const tool = (name, args, root) =>
  invoke(
    name,
    args,
    { via: "mcp" },
    { deps: { studio: { repoRoot: root, cfg: {} }, env: {}, envSnapshot: {} } },
  ).catch((e) => ({ code: e.code, message: e.message }));

test("fix budget precedence: feature override > .env > Studio default > 3", () => {
  const s = { fixBudgetDefault: { n: 5 }, feature: { id: "F1", fixBudget: null } };
  assert.equal(fixBudgetOf({ feature: {} }, { env: {} }), 3);
  assert.equal(fixBudgetOf(s, { env: {} }), 5);
  assert.equal(fixBudgetOf(s, { env: { PLAYDREAMS_FIX_BUDGET: "2" } }), 2, "env lower wins");
  assert.equal(fixBudgetOf(s, { env: { PLAYDREAMS_FIX_BUDGET: "9" } }), 9, "env raise wins");
  const bad = projectFixBudget(s, { env: { PLAYDREAMS_FIX_BUDGET: "lots" } });
  assert.equal(bad.n, 5);
  assert.match(bad.warning, /PLAYDREAMS_FIX_BUDGET/);
  const own = { ...s, feature: { id: "F1", fixBudget: 7 } };
  assert.equal(fixBudgetOf(own, { env: { PLAYDREAMS_FIX_BUDGET: "2" } }), 7);
});

test("the owner's .env default reaches the ledger transition (no per-feature override)", () => {
  const root = home({ env: "PLAYDREAMS_FIX_BUDGET=5\n" });
  const s = ledger(root);
  const prev = process.env.HARNESS_PROJECT_DIR;
  process.env.HARNESS_PROJECT_DIR = root;
  try {
    assert.equal(setFeatureStatus(s, "fixed").feature.fixAttempts, 4, "3 of 5 used: a 4th runs");
  } finally {
    if (prev === undefined) delete process.env.HARNESS_PROJECT_DIR;
    else process.env.HARNESS_PROJECT_DIR = prev;
  }
  assert.throws(() => setFeatureStatus(s, "fixed"), GateError, "elsewhere the default 3 is spent");
});

test("page key: fix budget default and feature override apply at once, recorded as the owner's", async () => {
  const root = home();
  const h = await serve(root);
  try {
    const get = await h.call();
    assert.equal(get.status, 200);
    assert.equal(get.json.fixBudget.default.n, 3);
    assert.equal(get.json.fixBudget.feature.budget, 3);
    const d = await h.call({ action: "fix-budget-default", n: 6 });
    assert.equal(d.status, 200);
    assert.equal(d.json.fixBudget.default.source, "studio");
    assert.equal(ledger(root).fixBudgetDefault.n, 6);
    const f = await h.call({ action: "fix-budget", feature: "F1", n: 8 });
    assert.equal(f.json.fixBudget.feature.budget, 8);
    assert.equal(ledger(root).feature.fixBudget, 8);
    const acts = ledger(root).ownerActions.map((a) => [a.action, a.by, a.via]);
    assert.deepEqual(acts, [
      ["fix-budget-default", "owner", "studio-settings"],
      ["fix-budget", "owner", "studio-settings"],
    ]);
    const cleared = await h.call({ action: "fix-budget", feature: "F1", n: null });
    assert.equal(cleared.json.fixBudget.feature.override, null);
    assert.equal((await h.call({ action: "fix-budget", feature: "F2", n: 4 })).status, 409);
    assert.equal((await h.call({ action: "fix-budget-default", n: 0 })).status, 400);
  } finally {
    h.close();
  }
});

test("page key: template scan skip and rejection clear land in the ledger as the owner's", async () => {
  const root = home();
  reject(root, "F1");
  const h = await serve(root);
  try {
    assert.deepEqual(
      (await h.call()).json.rejections.map((r) => r.feature),
      ["F1"],
    );
    const skip = await h.call({ action: "template-scan-skip" });
    assert.equal(skip.status, 200);
    const scan = ledger(root).templateScan;
    assert.equal(scan.status, "skipped-by-user");
    assert.match(scan.notes, /owner in Studio Settings/);
    assert.equal((await h.call({ action: "template-scan-skip" })).status, 409, "decided once");
    const clr = await h.call({ action: "rejection-clear", feature: "F1" });
    assert.equal(clr.status, 200);
    assert.equal(openRejection(root, "F1").open, false);
    assert.deepEqual(clr.json.rejections, []);
    const last = ledger(root).ownerActions.at(-1);
    assert.deepEqual(
      [last.action, last.feature, last.verdict, last.by],
      ["rejection-clear", "F1", "fail", "owner"],
    );
    assert.equal((await h.call({ action: "rejection-clear", feature: "F1" })).status, 404);
  } finally {
    h.close();
  }
});

test("without the page key every owner write is refused and nothing is written", async () => {
  const root = home();
  reject(root, "F1");
  const before = readFileSync(join(root, SCOPE_STATE), "utf8");
  const h = await serve(root);
  try {
    for (const key of [null, "o".repeat(64)])
      for (const body of [
        { action: "fix-budget-default", n: 9 },
        { action: "fix-budget", feature: "F1", n: 9 },
        { action: "template-scan-skip" },
        { action: "rejection-clear", feature: "F1" },
      ]) {
        const r = await h.call(body, key);
        assert.equal(r.status, 403, JSON.stringify(body));
        assert.equal(r.json.code, "BAD_PAGE_KEY");
      }
    assert.equal(readFileSync(join(root, SCOPE_STATE), "utf8"), before);
    assert.equal(openRejection(root, "F1").open, true);
  } finally {
    h.close();
  }
});

test("studio_settings_set: the agent may LOWER a fix budget; a raise, skip or clear is OWNER_ONLY", async () => {
  const root = home({ feature: { id: "F1", status: "built", fixAttempts: 0, fixBudget: 4 } });
  reject(root, "F1");
  const low = await tool(
    "studio_settings_set",
    { changes: [{ key: "fixBudget.feature.F1", value: "2" }] },
    root,
  );
  assert.equal(low.ok, true);
  assert.equal(low.applied["fixBudget.feature.F1"], 2);
  assert.equal(ledger(root).ownerActions.at(-1).by, "agent");
  for (const change of [
    { key: "fixBudget.feature.F1", value: "5" },
    { key: "fixBudget.default", value: "3" },
    { key: "fixBudget.default", value: "" },
    { key: "templateScan.skip", value: "true" },
    { key: "reviewRejection.F1", value: "clear" },
  ]) {
    const r = await tool("studio_settings_set", { changes: [change] }, root);
    assert.equal(r.code, "OWNER_ONLY", JSON.stringify(change));
    assert.match(r.message, /Studio Settings > Owner controls/);
  }
  assert.equal(ledger(root).feature.fixBudget, 2);
  assert.equal(ledger(root).templateScan.status, "pending");
  assert.equal(openRejection(root, "F1").open, true);
  const get = await tool("studio_settings_get", {}, root);
  assert.equal(get.owner.fixBudget.feature.budget, 2);
  assert.equal(get.owner.rejections[0].feature, "F1");
});

test("studio_settings_set: an agent's spend RAISE still files a request; the .env-set row is reported", async () => {
  const root = home({ env: "SPRITE_STUDIO_MAX_USD_PER_RUN=7\n" });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ mode: "cli", costLedger: { perDayUsd: 5 } }),
  );
  const r = await tool(
    "studio_settings_set",
    { changes: [{ key: "perDayUsd", usd: 50 }], reason: "more" },
    root,
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.applied, {});
  assert.ok(r.requested?.id, "a budget request, never applied");
  assert.equal(
    JSON.parse(readFileSync(join(root, ".playdreams", "config.json"), "utf8")).costLedger.perDayUsd,
    5,
  );
  const run = r.settings.limits.find((l) => l.key === "perRunUsd");
  assert.deepEqual([run.source, run.envOverride, run.effective], ["env", true, 7]);
});

test("the section shows the .env default read-only and hides owner buttons without the page key", () => {
  const view = {
    ledger: true,
    fixBudget: {
      default: {
        n: 5,
        source: "env",
        envVar: "PLAYDREAMS_FIX_BUDGET",
        envOverride: true,
        studio: null,
        builtIn: 3,
      },
      feature: { id: "F1", attempts: 1, budget: 5, override: null },
      max: 99,
    },
    templateScan: {
      status: "pending",
      gated: true,
      envVar: "PLAYDREAMS_TEMPLATE_SCAN",
      envSkip: false,
    },
    rejections: [{ feature: "F1", verdict: "fail" }],
  };
  const edit = renderOwnerSection(view, true);
  assert.match(edit, /Set in .env: <code>PLAYDREAMS_FIX_BUDGET=5<\/code>/);
  assert.match(edit, /id="st-fix-default"[^>]*disabled/);
  assert.doesNotMatch(edit, /st-fix-default-save/);
  assert.match(edit, /data-action="owner_template_skip"/);
  assert.match(edit, /data-action="owner_rejection_clear"/);
  const ro = renderOwnerSection(view, false);
  assert.doesNotMatch(ro, /owner_template_skip|owner_rejection_clear|st-fix-feature-save/);
});
