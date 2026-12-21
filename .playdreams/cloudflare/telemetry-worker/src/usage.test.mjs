// Plan 4.3: GET /usage — server-side fleet aggregate. Correct totals per section, distinct charge
// keys for spend, unknown `via` listed, owner-only, and no project dimension anywhere.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { makeDb, readSql, sqliteAvailable, PD_TEST_KEY, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
import worker from "./worker.js";

const skip = !sqliteAvailable && "node:sqlite unavailable on this Node";
const env = (DB) => ({ DB, INGEST_KEY: "ik", REPORT_KEY: "rk", SENDER_SALT: "salt", LEGACY_INGEST: "on", PD_AUTH: fakePdAuth(), ...limiters(DB) });
const post = (e, payload) =>
  worker.fetch(
    new Request("https://t/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${PD_TEST_KEY}`, "content-encoding": "gzip" },
      body: gzipSync(Buffer.from(JSON.stringify(payload))),
    }),
    e,
  );
const get = (e, qs = "", key = "rk") =>
  worker.fetch(new Request(`https://t/usage${qs}`, { headers: { authorization: `Bearer ${key}` } }), e);

let seq = 0;
const run = (via, name, outcome, extra = {}) => ({
  ts: "2026-10-20T10:00:00.000Z",
  kind: "tool-run",
  ctx: { engine: "godot" },
  via,
  name,
  outcome,
  durationMs: 100,
  eventId: `tr-${++seq}`,
  ...extra,
});
const studio = (eventId) => ({
  ts: "2026-10-20T11:00:00.000Z",
  source: "sprite-studio",
  provider: "runcomfy",
  model: "wan-2.2",
  operation: "video",
  n: 1,
  actualCostUsd: 0.5,
  outcome: "pass",
  chargeId: "runcomfy:op-1:item-1",
  eventId,
});

async function seed(e) {
  seq = 0; // the same ids every time, so a second seed is a true re-send
  await post(e, {
    project: "alpha",
    projectId: "p-a",
    version: "1.170.0",
    telemetry: [
      run("skill", "gds-gdd", "ok"),
      run("skill", "gds-gdd", "ok", { durationMs: 300 }),
      run("skill", "gds-gdd", "fail", { failReason: "exit:1" }),
      run("command", "new-game", "ok"),
      run("pipeline", "jen-generate", "fail", { failReason: "ENOENT" }),
      run("other", "mystery", "ok"),
      run("skill", "old", "ok", { ts: "2026-09-01T00:00:00.000Z" }),
    ],
    costs: [
      studio("st-a"),
      { ts: "2026-10-20T12:00:00.000Z", provider: "openai", model: "gpt-image-2", operation: "generate", n: 2, estCostUsd: 0.08, outcome: "pass", eventId: "c-1" },
      { ts: "2026-10-20T12:30:00.000Z", provider: "openai", model: "gpt-image-2", operation: "generate", n: 1, outcome: "fail", eventId: "c-2" },
    ],
    insights: [
      { ts: "2026-10-19T00:00:00.000Z", category: "tool-gap", observation: "no harness path for X", fingerprint: "fp-x", eventId: "i-1" },
      { ts: "2026-10-19T00:00:00.000Z", category: "tool-gap", observation: "archived gap", fingerprint: "fp-old", eventId: "i-2" },
      { ts: "2026-10-19T00:00:00.000Z", category: "friction", observation: "not a gap", fingerprint: "fp-f", eventId: "i-3" },
    ],
  });
  // A second install: the same studio charge seen again (different event id), the same gap, a
  // newer client's unknown via.
  await post(e, {
    project: "beta",
    projectId: "p-b",
    version: "1.171.0",
    telemetry: [run("skill", "gds-gdd", "ok", { ts: "2026-10-21T09:00:00.000Z" }), run("agent", "civi", "fail", { ts: "2026-10-21T09:00:00.000Z" })],
    costs: [studio("st-b")],
    insights: [{ ts: "2026-10-21T00:00:00.000Z", category: "tool-gap", observation: "no harness path for X", fingerprint: "fp-x", eventId: "i-4" }],
  });
  e.DB.raw.exec("INSERT INTO processed_insights (fingerprint, harvest) VALUES ('fp-old', 'h1')");
}

const pick = (rows, f) => rows.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v));
const total = (rows) => rows.reduce((s, r) => s + r.n, 0);

test("tool-run, cost and tool-gap totals over a date range", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await seed(e);
  const res = await get(e, "?from=2026-10-01&to=2026-10-31");
  assert.equal(res.status, 200);
  const u = await res.json();
  assert.deepEqual(u.range, { from: "2026-10-01", to: "2026-10-31" });
  // tool runs: the September row is outside the range
  assert.equal(total(u.toolRuns), 8);
  assert.equal(total(pick(u.toolRuns, { via: "skill", name: "gds-gdd" })), 4);
  assert.equal(pick(u.toolRuns, { via: "skill", name: "gds-gdd", outcome: "fail" })[0].n, 1);
  assert.equal(pick(u.toolRuns, { name: "old" }).length, 0);
  assert.deepEqual(pick(u.failReasons, { name: "jen-generate" })[0], { via: "pipeline", name: "jen-generate", reason: "ENOENT", n: 1 });
  // unknown via values are listed with their counts
  assert.deepEqual(u.unknownVia.sort((a, b) => (a.via < b.via ? -1 : 1)), [{ via: "agent", n: 1 }, { via: "other", n: 1 }]);
  // spend: the studio charge seen twice counts ONCE
  const video = pick(u.costs, { provider: "runcomfy" });
  assert.equal(video.length, 1);
  assert.equal(video[0].charges, 1);
  assert.equal(video[0].usd, 0.5);
  assert.equal(video[0].operation, "video");
  const img = pick(u.costs, { provider: "openai", outcome: "pass" })[0];
  assert.equal(img.items, 2);
  assert.ok(Math.abs(img.usd - 0.08) < 1e-9);
  assert.equal(pick(u.costs, { provider: "openai", outcome: "fail" })[0].unpriced, 1);
  // open tool-gaps: deduped by fingerprint across installs; archived and other categories excluded
  assert.equal(u.toolGaps.length, 1);
  assert.equal(u.toolGaps[0].n, 2);
  assert.equal(u.toolGaps[0].lastSeen, "2026-10-21T00:00:00.000Z");
  // no project dimension anywhere in the payload
  const text = JSON.stringify(u);
  assert.ok(!/"project(_id)?"/.test(text) && !text.includes("alpha") && !text.includes("p-b"));
});

test("no range = all time; a re-sent batch adds nothing", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  await seed(e);
  const u = await (await get(e)).json();
  assert.equal(total(u.toolRuns), 9);
  assert.deepEqual(u.range, { from: "", to: "" });
  const until = await (await get(e, "?to=2026-10-20")).json();
  assert.equal(total(until.toolRuns), 7, "`to` includes its whole day (10:00 rows) and stops before 10-21");
  // a re-send of the same batch adds nothing (event ids)
  await seed(e).catch(() => {}); // processed_insights insert collides on the 2nd seed; rows already sent
  assert.equal(total((await (await get(e)).json()).toolRuns), 9);
});

test("owner key only; a malformed day is a 400", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  assert.equal((await get(e, "", "ik")).status, 401, "the shipped ingest key never reads");
  assert.equal((await get(e, "", "")).status, 401);
  assert.equal((await get(e, "?from=yesterday")).status, 400);
  assert.equal((await get(e, "?to=2026-10-1")).status, 400);
});
