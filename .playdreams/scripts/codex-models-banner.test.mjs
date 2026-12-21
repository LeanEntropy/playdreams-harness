// The [models] lines: one offer for a changed recommendation (and nothing about what runs), a new
// model once, the missing-model critical line only on a fresh same-identity catalog, dismiss and
// snooze through tool-currency.mjs, and the banner-path proof: no network, no spawn.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { modelItems, modelsBanner } from "./codex-models-banner.mjs";
import { DIGEST_FILE } from "./lib/codex-catalog.mjs";
import { SELECTION_FILE } from "./lib/codex-models.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { main as toolCurrency } from "./tool-currency.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const policy = (recommended, extra = {}) => ({
  serial: 1,
  tools: {},
  models: {
    codex: {
      recommended: { "reviewer-strong": recommended },
      priorDefault: "m-strong",
      families: { strong: { tier: "opus" }, peer: { tier: "fable" } },
      ...extra,
    },
  },
});
const digest = (slugs, o = {}) => ({
  state: "fresh",
  fetchedAt: new Date(NOW - 3600_000).toISOString(),
  identityHash: "h1",
  models: slugs.map((slug) => ({
    slug,
    hidden: slug.startsWith("hid"),
    description: `${slug} model.`,
  })),
  baseline: { identityHash: "h1", slugs },
  notices: {},
  ...o,
});
function project({ rec = "m-strong", slugs = ["m-strong", "m-peer"], d = {}, extra } = {}) {
  const root = makeTempDir("codex-banner-");
  put(root, ".playdreams/config.json", { engine: "web" });
  put(root, ".playdreams/tool-compat.json", policy(rec, extra));
  put(root, SELECTION_FILE, {
    accepted: { "reviewer-strong": { model: "m-strong", from: "migration" } },
  });
  put(root, DIGEST_FILE, digest(slugs, d));
  return root;
}
const banner = (root, now = NOW) => modelsBanner(root, { now });

test("a remote policy changing `recommended` gives exactly one offer and changes nothing that runs", () => {
  const root = project({ rec: "m-peer" });
  const sel = readFileSync(join(root, SELECTION_FILE), "utf8");
  const b = banner(root);
  assert.equal(b.critical, null);
  assert.deepEqual(b.offer.split("\n"), [
    "[models] the harness recommends m-peer for strong reviews (family peer -> fable, not evaluated); this project uses m-strong. Ask me to switch.",
  ]);
  assert.equal(readFileSync(join(root, SELECTION_FILE), "utf8"), sel);
  assert.equal(banner(root, NOW + 86_400_000).offer, null, "at most once per 7 days");
  assert.match(banner(root, NOW + 8 * 86_400_000).offer, /recommends m-peer/);
});

test("same recommendation: silent; a new listed model is announced once; hidden ones never", () => {
  const root = project({
    d: { notices: { "m-new": { description: "M-new model." }, "hid-x": {} } },
    slugs: ["m-strong", "m-new", "hid-x"],
  });
  assert.equal(
    banner(root).offer,
    '[models] new Codex model on your account: m-new ("M-new model."), not evaluated. Ask me to compare it with your reviewer.',
  );
  assert.equal(banner(root, NOW + 1000).offer, null);
});

test("the accepted model missing from a FRESH catalog is critical; stale / identity-changed / partial are not", () => {
  const root = project({ slugs: ["m-peer"] });
  assert.match(
    banner(root).critical,
    /^\[models\] ! your strong reviewer m-strong is not in your current Codex catalog/,
  );
  assert.match(banner(root, NOW + 1).critical, /m-strong/, "every startup");
  for (const state of ["identity-changed", "partial", "empty", "unreadable"])
    assert.equal(banner(project({ slugs: ["m-peer"], d: { state } })).critical, null, state);
  assert.equal(
    banner(project({ slugs: ["m-peer"] }), NOW + 3 * 86_400_000).critical,
    null,
    "stale",
  );
});

test("dismiss and snooze through tool-currency.mjs take models:* ids", () => {
  const root = project({ slugs: ["m-peer"] });
  const run = (args) => toolCurrency(args, { root, print: () => {}, now: NOW });
  assert.equal(run(["dismiss", "models:missing:reviewer-strong"]), 0);
  assert.equal(banner(root).critical, null);
  assert.equal(run(["dismiss", "models:missing:reviewer-nope"]), 3);
  const other = project({ rec: "m-peer" });
  toolCurrency(["snooze", "models:recommend:reviewer-strong", "--days", "3"], {
    root: other,
    print: () => {},
    now: NOW,
  });
  assert.equal(banner(other).offer, null);
});

test("a CLI below the accepted model's minCli is critical, read from the cli-versions cache", () => {
  const root = project({ extra: { minCli: { "m-strong": "0.170.0" } } });
  put(root, ".playdreams/var/state/tool-cli-versions.json", {
    tools: { codex: { found: true, version: "0.200.0" } },
    resolved: { "/x/codex.exe": { version: "0.164.0", checkedAt: new Date(NOW).toISOString() } },
  });
  assert.match(banner(root).critical, /needs codex 0\.170\.0 or later; this machine has 0\.164\.0/);
});

test("silent with no digest (codex not installed) or toolCurrency.enabled=false", () => {
  const root = project({ rec: "m-peer" });
  put(root, ".playdreams/config.json", { engine: "web", toolCurrency: { enabled: false } });
  assert.deepEqual(modelItems(root, { now: NOW }), []);
  const bare = makeTempDir("codex-banner-");
  put(bare, ".playdreams/config.json", { engine: "web" });
  assert.deepEqual(banner(bare), { critical: null, offer: null });
});

const BANNER = pathToFileURL(
  fileURLToPath(new URL("./codex-models-banner.mjs", import.meta.url)),
).href;
const SPY = `
import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
const log = { spawn: [], fetch: [] };
for (const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"])
  cp[k] = (...a) => { log.spawn.push([k, String(a[0])]); return { unref() {}, on() {}, pid: 1, status: 0, stdout: "", stderr: "" }; };
globalThis.fetch = async (u) => { log.fetch.push(String(u)); throw new Error("no network"); };
syncBuiltinESMExports();
const { modelsBanner } = await import(process.env.BANNER);
const out = modelsBanner(process.env.ROOT, {});
process.stdout.write(JSON.stringify({ log, out }));
`;

test("banner path: no network and no spawn, even with every line live", () => {
  const root = project({
    rec: "m-peer",
    slugs: ["m-peer", "m-new"],
    d: { notices: { "m-new": {} }, fetchedAt: new Date().toISOString() },
  });
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", SPY], {
    windowsHide: true,
    env: { ...spawnEnvForTests(), BANNER, ROOT: root, HARNESS_TELEMETRY_AUTOSEND: "false" },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const { log, out } = JSON.parse(r.stdout);
  assert.deepEqual(log.fetch, []);
  assert.deepEqual(log.spawn, []);
  assert.match(out.critical, /m-strong is not in your current Codex catalog/);
  assert.match(out.offer, /recommends m-peer/);
  assert.match(out.offer, /new Codex model on your account: m-new/);
});

test('codex-models-banner: no "not attested" text; an unknown family prints the notice once', () => {
  const root = project({ rec: "m-odd", slugs: ["m-strong", "m-peer", "m-odd"] });
  const first = banner(root);
  assert.doesNotMatch(first.offer, /not attested/);
  assert.match(
    first.offer,
    /recommends m-odd for strong reviews \(no known family -> sonnet, not evaluated\)/,
  );
  const notices = first.offer.split("\n").filter((l) => /no known family \("odd"\)/.test(l));
  assert.equal(notices.length, 1, first.offer);
  assert.doesNotMatch(banner(root, NOW + 1000).offer ?? "", /no known family \("odd"\)/, "once");
});
