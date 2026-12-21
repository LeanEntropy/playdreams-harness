// The advisory catalog: tolerant parse (identity only ever hashed), the six states, the digest's
// notice rules (cold start / identity change = baseline, hidden skipped, a notice survives updates,
// an empty read is never a removal), the one-spawn refresh, and the resolved-executable version.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  DIGEST_FILE,
  digestView,
  hashIdentity,
  parseCatalog,
  readCatalog,
  resolvedCliVersion,
  syncDigest,
  updateDigest,
} from "./codex-catalog.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const SECRET = "a".repeat(64);
const put = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const model = (slug, visibility = "list", extra = {}) => ({
  slug,
  display_name: slug.toUpperCase(),
  description: `${slug} model.`,
  priority: 1,
  visibility,
  supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
  ...extra,
});
const doc = (models, o = {}) => ({
  fetched_at: new Date(NOW - 3600_000).toISOString(),
  client_version: "0.164.0",
  identity: SECRET,
  etag: "W/x",
  models,
  ...o,
});
const home = (d) => {
  const h = makeTempDir("codex-home-");
  if (d !== undefined) put(join(h, "models_cache.json"), d);
  return { CODEX_HOME: h };
};

test("parse keeps only the listed fields and never the raw identity", () => {
  const c = parseCatalog(doc([model("m-a", "list", { comp_hash: "x" }), { slug: "BAD ID" }]));
  assert.equal(c.models.length, 1);
  assert.equal(c.skipped, 1);
  assert.deepEqual(c.models[0].reasoningLevels, ["low", "high"]);
  assert.equal(c.identityHash, hashIdentity(SECRET));
  assert.ok(!JSON.stringify(c).includes(SECRET));
  assert.equal(c.models[0].comp_hash, undefined);
});

test("states: unreadable, empty, partial, stale, identity-changed, fresh", () => {
  const at = (env, prior = null) => readCatalog({ env, now: NOW, priorIdentityHash: prior }).state;
  assert.equal(at(home()), "unreadable");
  assert.equal(at(home("{not json")), "unreadable");
  assert.equal(at(home(doc([]))), "empty");
  assert.equal(at(home(doc([model("m-a"), 7]))), "partial");
  assert.equal(at(home(doc([model("m-a")], { fetched_at: "2026-11-01T00:00:00Z" }))), "stale");
  assert.equal(at(home(doc([model("m-a")])), "0000"), "identity-changed");
  assert.equal(at(home(doc([model("m-a")])), hashIdentity(SECRET)), "fresh");
});

const read = (models, o) =>
  readCatalog({ env: home(doc(models, o)), now: NOW, priorIdentityHash: null });

test("digest: cold start is a baseline; a new listed model gets ONE notice; hidden skipped", () => {
  let d = updateDigest(null, read([model("m-a"), model("m-h", "hide")]), NOW);
  assert.deepEqual(d.notices, {});
  assert.deepEqual(d.baseline.slugs, ["m-a"]);
  d = updateDigest(d, read([model("m-a"), model("m-b"), model("m-h2", "hide")]), NOW + 1);
  assert.deepEqual(Object.keys(d.notices), ["m-b"]);
  const again = updateDigest(d, read([model("m-a"), model("m-b")]), NOW + 2);
  assert.deepEqual(again.notices, d.notices, "a notice survives a digest update");
});

test("digest: an identity change re-baselines with no flood; an empty read removes nothing", () => {
  const d = updateDigest(null, read([model("m-a")]), NOW);
  const other = updateDigest(
    d,
    read([model("m-a"), model("m-z")], { identity: "b".repeat(64) }),
    NOW + 1,
  );
  assert.deepEqual(other.notices, {});
  assert.deepEqual(other.baseline.slugs, ["m-a", "m-z"]);
  const empty = updateDigest(d, read([]), NOW + 2);
  assert.equal(empty.state, "empty");
  assert.deepEqual(
    empty.models.map((m) => m.slug),
    ["m-a"],
  );
  assert.equal(digestView({ ...d, state: "fresh" }, NOW + 3 * 86_400_000).state, "stale");
});

test("syncDigest refreshes a stale cache with ONE `codex debug models` spawn", () => {
  const root = makeTempDir("codex-sync-");
  const env = home(doc([model("m-a")], { fetched_at: "2026-11-01T00:00:00Z" }));
  const calls = [];
  const run = (bin, args) => {
    calls.push([bin, ...args]);
    put(join(env.CODEX_HOME, "models_cache.json"), doc([model("m-a")]));
  };
  const r = syncDigest(root, { env, now: NOW, run, bin: "/opt/codex" });
  assert.deepEqual(calls, [["/opt/codex", "debug", "models"]]);
  assert.equal(r.state, "fresh");
  assert.ok(!readFileSync(join(root, DIGEST_FILE), "utf8").includes(SECRET));
  syncDigest(root, { env, now: NOW, run, bin: "/opt/codex" });
  assert.equal(calls.length, 1, "a fresh cache is not refreshed");
});

test("syncDigest: a failed refresh writes the digest, then throws; a project-local binary never runs", () => {
  const root = makeTempDir("codex-sync-");
  const env = home(doc([model("m-a")], { fetched_at: "2026-11-01T00:00:00Z" }));
  const boom = () => {
    throw Object.assign(new Error(`token ${SECRET}`), { status: 1 });
  };
  assert.throws(
    () => syncDigest(root, { env, now: NOW, run: boom, bin: "/x" }),
    (e) => {
      assert.ok(!e.message.includes(SECRET));
      return /codex debug models failed/.test(e.message);
    },
  );
  assert.equal(JSON.parse(readFileSync(join(root, DIGEST_FILE), "utf8")).state, "stale");
  let ran = 0;
  syncDigest(root, { env, now: NOW, run: () => ran++, bin: "/x", insideRoot: () => true });
  assert.equal(ran, 0);
});

test("resolvedCliVersion: one --version per installation identity, cached in the cli-versions cache", () => {
  const root = makeTempDir("codex-ver-");
  const bin = put(join(makeTempDir("codex-bin-"), "codex.exe"), "x");
  let n = 0;
  const run = () => {
    n++;
    return "codex-cli 0.167.0\n";
  };
  assert.equal(resolvedCliVersion(bin, { root, run }), "0.167.0");
  assert.equal(resolvedCliVersion(bin, { root, run }), "0.167.0");
  assert.equal(n, 1);
  utimesSync(bin, new Date(NOW), new Date(NOW));
  resolvedCliVersion(bin, { root, run });
  assert.equal(n, 2, "a changed installation is re-read");
  assert.equal(resolvedCliVersion("codex-not-a-path", { root, run: () => "0.1.2" }), "0.1.2");
});

test("the cli-versions job keeps the resolved readings it does not own", async () => {
  const { cliVersionsJob } = await import("../tool-refresh-jobs.mjs");
  const root = makeTempDir("codex-ver-");
  put(join(root, ".playdreams/config.json"), { engine: "web" });
  const cache = join(root, ".playdreams/var/state/tool-cli-versions.json");
  put(cache, { tools: {}, resolved: { "/x/codex.exe": { identity: "i", version: "0.167.0" } } });
  cliVersionsJob(root, { env: { PATH: "" }, run: () => "" });
  assert.equal(JSON.parse(readFileSync(cache, "utf8")).resolved["/x/codex.exe"].version, "0.167.0");
});

test("the codex-catalog scheduler job is due only when codex is installed, and writes the digest", async () => {
  const { dueJobs, runScheduler } = await import("../refresh-scheduler.mjs");
  const root = makeTempDir("codex-job-");
  put(join(root, ".playdreams/config.json"), { engine: "web" });
  assert.ok(!dueJobs(root, { now: NOW }).includes("codex-catalog"), "not installed: never due");
  const cli = join(root, ".playdreams/var/state/tool-cli-versions.json");
  put(cli, { tools: { codex: { found: true, version: "0.164.0" } } });
  assert.ok(dueJobs(root, { now: NOW }).includes("codex-catalog"));
  const env = home(doc([model("m-a")]));
  const only = (await import("../refresh-scheduler.mjs")).JOBS.filter(
    (j) => j.id === "codex-catalog",
  );
  const r = await runScheduler(root, {
    now: NOW,
    jobs: only,
    deps: { codexCatalog: { env, now: NOW } },
  });
  assert.deepEqual(r.ran, ["codex-catalog"]);
  assert.equal(JSON.parse(readFileSync(join(root, DIGEST_FILE), "utf8")).baseline.slugs[0], "m-a");
  put(join(root, ".playdreams/config.json"), { engine: "web", toolCurrency: { enabled: false } });
  assert.ok(!dueJobs(root, { now: NOW + 2 * 86_400_000 }).includes("codex-catalog"), "off-switch");
});
