// tool-plan: `plan` pins ONE exact version (policy + release age re-applied to a fresh registry
// document), its dist.integrity and publish date, and saves it for 24 h; the paired unity-mcp-cli
// stays in the plugin's major; an unreachable registry saves nothing. Fetch is stubbed (no network).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { loadPlan, pinFromPackument, resolvePlan, savePlan } from "./tool-plan.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const day = (d) => new Date(NOW - d * 86_400_000).toISOString();
const doc = (versions) => ({
  versions: Object.fromEntries(
    versions.map(([v]) => [v, { dist: { integrity: `sha512-${v}`, shasum: `s${v}` } }]),
  ),
  time: Object.fromEntries(versions.map(([v, d]) => [v, day(d)])),
});
const fetchFrom = (docs) => async (url) => {
  const hit = Object.entries(docs).find(([k]) => url.endsWith(k));
  return hit ? { ok: true, status: 200, json: async () => hit[1] } : { ok: false, status: 404 };
};
const item = (id, installed, extra = {}) => ({ id, key: id, installed, ...extra });

test("pins the newest version past the release age with its integrity and publish date", async () => {
  const root = makeTempDir("tool-plan-");
  const fetchFn = fetchFrom({
    "@upstash%2fcontext7-mcp": doc([
      ["4.6.0", 2],
      ["4.5.0", 30],
      ["3.2.3", 300],
    ]),
  });
  const r = await resolvePlan(root, item("context7", "3.2.3"), {
    fetchFn,
    now: NOW,
    os: "windows",
  });
  assert.equal(r.plan.version, "4.5.0", "a 2-day-old release is never pinned");
  assert.equal(r.plan.integrity, "sha512-4.5.0");
  assert.equal(r.plan.publishedAt, day(30));
  assert.equal(r.plan.from, "3.2.3");
  assert.equal(r.plan.class, "npm-mcp");
});

test("current → no plan; unreachable registry → error, nothing pinned", async () => {
  const root = makeTempDir("tool-plan-");
  const fetchFn = fetchFrom({ "@upstash%2fcontext7-mcp": doc([["4.5.0", 30]]) });
  assert.equal(
    (await resolvePlan(root, item("context7", "4.5.0"), { fetchFn, now: NOW })).current,
    true,
  );
  const down = async () => {
    throw new Error("ECONNREFUSED");
  };
  assert.match(
    (await resolvePlan(root, item("context7", "3.2.3"), { fetchFn: down, now: NOW })).error,
    /registry unreachable/,
  );
});

test("min and knownBad never filter a plan, and a plan is never a downgrade", async () => {
  const root = makeTempDir("tool-plan-info-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/tool-compat.json"),
    JSON.stringify({
      serial: 1,
      tools: {
        context7: {
          min: "9.0.0",
          knownBad: [{ range: ">=4.5.0 <4.6.0", os: "*", capability: "c", reason: "r" }],
        },
      },
    }),
  );
  const fetchFn = fetchFrom({
    "@upstash%2fcontext7-mcp": doc([
      ["4.4.0", 60],
      ["4.5.0", 30],
    ]),
  });
  const r = await resolvePlan(root, item("context7", "4.5.0"), { fetchFn, now: NOW });
  assert.equal(r.plan, undefined, "installed 4.5.0 in a knownBad range: no plan to 4.4.0");
  assert.equal(r.current, true);
  const up = await resolvePlan(root, item("context7", "4.4.0"), { fetchFn, now: NOW });
  assert.equal(up.plan.version, "4.5.0", "a knownBad / below-min target is still offered (info)");
});

test("unity-plugin pins the paired unity-mcp-cli in the same major", async () => {
  const root = makeTempDir("tool-plan-");
  const fetchFn = fetchFrom({
    "com.ivanmurzak.unity.mcp": doc([
      ["1.7.0", 20],
      ["0.77.0", 200],
    ]),
    "/unity-mcp-cli": doc([
      ["2.0.0", 20],
      ["1.7.1", 15],
      ["1.7.0", 20],
      ["0.72.1", 200],
    ]),
  });
  const r = await resolvePlan(root, item("unity-plugin", "0.77.0"), { fetchFn, now: NOW });
  assert.equal(r.plan.version, "1.7.0");
  assert.equal(r.plan.cli.version, "1.7.1");
  assert.equal(r.plan.cli.integrity, "sha512-1.7.1");
});

test("saved plans expire after 24 h; a malformed id is refused", () => {
  const root = makeTempDir("tool-plan-");
  const p = savePlan(root, { tool: "context7", class: "npm-mcp", version: "4.5.0" }, { now: NOW });
  assert.equal(loadPlan(root, p.id, { now: NOW + 3_600_000 }).plan.version, "4.5.0");
  const late = loadPlan(root, p.id, { now: NOW + 25 * 3_600_000 });
  assert.equal(late.expired, true);
  assert.match(loadPlan(root, "../../etc", { now: NOW }).error, /not a plan id/);
  assert.equal(pinFromPackument(doc([["1.0.0", 1]]), "9.9.9"), null);
});
