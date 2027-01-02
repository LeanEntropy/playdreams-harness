// Plan 1.6: jen-generate emits one `art-iter` event per live attempt (assetKey, attempt, outcome),
// and telemetry enums coerce unknown outcome/verdict values to `other` + a capped note.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { generate } from "./jen-generate.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { coerceEnum, NOTE_CAP, normalizeEnums } from "./lib/telemetry-enums.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { TELEMETRY_LOG } from "./paths.mjs";
import { appendEvent } from "./telemetry.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const LIVE = { role: "a".repeat(12), base: "b".repeat(12), deps: "c".repeat(12) };
const fetchOk = async (url, opts) => {
  const u = String(url);
  if (opts?.method === "POST") return { ok: true, json: async () => ({ request_id: "r" }) };
  if (u.includes("/status")) return { ok: true, json: async () => ({ status: "completed" }) };
  if (u.includes("/result"))
    return { ok: true, json: async () => ({ output: { image: "http://img/p" } }) };
  return { ok: true, arrayBuffer: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
};
const req = (over = {}) => ({
  backend: "runcomfy",
  model: "blackforestlabs/flux-3/image-edit",
  size: "1024x1024",
  outPath: "/tmp/x.png",
  apiBase: "http://rc",
  apiKey: "k",
  pricing: {},
  retryDelayMs: 0,
  assetKey: "hero",
  refs: [{ role: "character", url: "https://example.test/hero.png" }],
  ...over,
});
const deps = (events, over = {}) => ({
  fetch: fetchOk,
  writeFile: async () => {},
  appendCost: () => {},
  appendRun: () => {},
  appendTelemetry: (kind, data) => events.push({ kind, ...data }),
  liveAttribution: () => ({ revSource: "live", revs: LIVE }),
  sleep: async () => {},
  now: () => "T",
  ...over,
});

test("a jen-generate retry writes art-iter attempt 2", async () => {
  const events = [];
  await generate(req({ attempt: 2 }), deps(events));
  assert.equal(events.length, 1);
  assert.deepEqual(
    { ...events[0] },
    {
      kind: "art-iter",
      assetKey: "hero",
      attempt: 2,
      outcome: "pass",
      provider: "runcomfy",
      model: "blackforestlabs/flux-3/image-edit",
      // Task 6.1: the working agent's revision, read live from Jen's projected marker.
      revSource: "live",
      roleRev: LIVE.role,
      baseRev: LIVE.base,
      depsRev: LIVE.deps,
    },
  );
});

test("a failed attempt writes art-iter fail with the coded reason; attempt defaults to 1", async () => {
  const events = [];
  const boom = async () => {
    throw new Error("request timed out after 180000ms");
  };
  await assert.rejects(generate(req({ maxAttempts: 1 }), deps(events, { fetch: boom })));
  assert.equal(events[0].outcome, "fail");
  assert.equal(events[0].attempt, 1);
  assert.ok(events[0].failReason);
});

test('outcome:"ok" -> other + note; a known value and an absent one are untouched', () => {
  assert.deepEqual(normalizeEnums("agent", { outcome: "ok" }), {
    outcome: "other",
    note: "outcome: ok",
  });
  assert.deepEqual(normalizeEnums("agent", { outcome: "revised" }), { outcome: "revised" });
  assert.deepEqual(normalizeEnums("economy", { verdict: "great" }).verdict, "other");
  assert.deepEqual(normalizeEnums("growth", { verdict: "scalable" }), { verdict: "scalable" });
  assert.deepEqual(normalizeEnums("mcp", { outcome: "whatever" }), { outcome: "whatever" });
  assert.deepEqual(coerceEnum({}, "outcome", ["pass"]), {});
  assert.deepEqual(coerceEnum({ note: "keep" }, "outcome", ["pass"]), { note: "keep" });
  const capped = coerceEnum({ outcome: "x".repeat(400), note: "keep" }, "outcome", ["pass"]);
  assert.ok(capped.note.startsWith("keep; outcome: x"));
  assert.ok(capped.note.length <= NOTE_CAP);
});

test("appendEvent stores an unknown agent outcome as other with the raw text in note", () => {
  const root = makeTempDir("tel-enum-");
  appendEvent("agent", { agent: "jen", outcome: "ok" }, { root, env: {}, now: () => "T" });
  const row = JSON.parse(readFileSync(join(root, TELEMETRY_LOG), "utf8").trim());
  assert.equal(row.outcome, "other");
  assert.equal(row.note, "outcome: ok");
});
