// Phase 2.5 / 2.6: model-runs rows read centrally. The end-to-end test runs a dispatch's real
// model-runs rows (the hooks' own row builders, appendRun's stamp) through the real sync path
// (collectEntries -> payloadOf -> scrubBatch) into the Worker over node:sqlite, then renders
// `telemetry-report.mjs --central` from the /report payload: the dispatch must appear.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { entryFromHookInput } from "../../../hooks/log-dispatch.mjs";
import { startEntry, stopEntry, verdictEntry } from "../../../scripts/lib/attempts.mjs";
import { scrubBatch } from "../../../scripts/lib/outbound-scrub.mjs";
import { payloadOf } from "../../../scripts/lib/telemetry-chunks.mjs";
import { collectEntries } from "../../../scripts/lib/telemetry-streams.mjs";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { RUN_LOG, TELEMETRY_LOG } from "../../../scripts/paths.mjs";
import { appendRun } from "../../../scripts/run-log.mjs";
import { renderCentral } from "../../../scripts/telemetry-report.mjs";
import { isFixtureProject, rowVersion } from "./runs.js";
import { LEGACY_SCHEMA, makeDb, readSql, sqliteAvailable, PD_TEST_KEY, fakePdAuth, limiters } from "./worker-d1-shim.test-helper.mjs";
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
const report = async (e) =>
  (await worker.fetch(new Request("https://t/report", { headers: { authorization: "Bearer rk" } }), e)).json();
const MIGRATION = readSql("migrations/011-run-rows.sql");

// A game project with one finished, verified dispatch and two skill runs + one routing miss.
function gameProject() {
  const root = makeTempDir("game-");
  const runs = nodePath.join(root, RUN_LOG);
  const id = "toolu_01RunSyncAbc";
  const hook = {
    hook_event_name: "PostToolUse",
    tool_name: "Agent",
    tool_use_id: id,
    tool_input: { subagent_type: "civi", model: "opus", description: "write the GDD" },
    tool_response: { content: [{ type: "text", text: "RESULT:\nstatus: done\n" }], usage: { input_tokens: 1000, output_tokens: 500 }, totalDurationMs: 4200 },
  };
  appendRun(startEntry({ tool_use_id: id, tool_input: hook.tool_input }), runs);
  appendRun(entryFromHookInput(hook), runs);
  appendRun(stopEntry({ attemptId: id, agentType: "civi", text: "RESULT:\nstatus: done\n" }), runs);
  appendRun(verdictEntry({ attemptId: id, outcome: "pass", by: "orchestrator", artifact: "docs/GDD.md" }), runs);
  const tel = nodePath.join(root, TELEMETRY_LOG);
  nodeFs.mkdirSync(nodePath.dirname(tel), { recursive: true });
  const ev = (kind, data) => JSON.stringify({ ts: "2026-11-30T10:00:00.000Z", kind, ctx: { engine: "godot" }, harnessVersion: "1.193.6", roleRev: "none", ...data });
  nodeFs.writeFileSync(
    tel,
    [
      ev("tool-run", { via: "skill", name: "gds-gdd", outcome: "ok", loadedBy: "file" }),
      ev("tool-run", { via: "skill", name: "validate", outcome: "fail" }),
      ev("tool-run", { via: "script", name: "telemetry-sync", outcome: "ok" }),
      ev("domain-route", { point: "write", domain: "art", owner: "jen", actor: "main" }),
    ].join("\n") + "\n",
  );
  return { root, id };
}

test("a game-project dispatch reaches /report and telemetry-report --central renders it", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const { root, id } = gameProject();
  const { entries } = collectEntries(root, { projectId: "proj-1" });
  assert.equal(entries.filter((x) => x.stream === "runs").length, 4, "all four attempt rows are collected");
  const meta = { project: "cozy-game", projectId: "proj-1", version: "1.193.5", sentAt: "2026-11-30T11:00:00.000Z", reporting: "on" };
  const { payload } = scrubBatch(payloadOf(meta, entries), { userNames: [] });
  assert.equal((await post(e, payload)).status, 200);

  const stamped = DB.raw.prepare("SELECT DISTINCT version FROM aux WHERE source='run'").all().map((r) => r.version);
  assert.equal(stamped.length, 1);
  assert.match(stamped[0], /^\d+\.\d+\.\d+/, "the run row's own harnessVersion fills the column");
  const evVersions = DB.raw.prepare("SELECT DISTINCT version FROM events").all().map((r) => r.version);
  assert.deepEqual(evVersions, ["1.193.6"], "the per-row stamp wins over the batch version");

  const r = await report(e);
  assert.equal(r.attemptRows.length, 4);
  assert.ok(r.attemptRows.every((x) => x.attemptId === id));
  assert.deepEqual(r.attemptRows.map((x) => x.phase).sort(), ["end", "start", "stop", "verdict"]);
  const end = r.attemptRows.find((x) => x.phase === "end");
  assert.equal(end.terminal, "completed");
  assert.equal(end.claimed, "done");
  assert.ok(end.estimatedCostUsd > 0);
  const verdict = r.attemptRows.find((x) => x.phase === "verdict");
  assert.equal(verdict.verdictBy, "orchestrator");
  assert.equal(verdict.artifact, "docs/GDD.md");
  assert.equal(r.agentCost.length, 1, "verdict rows are not an agent's work");
  assert.equal(r.agentCost[0].role, "dispatch:civi");
  assert.equal(r.agentCost[0].runs, 1, "four rows of one attempt count as one run");
  assert.equal(r.agentCost[0].inputTokens, 1000);
  assert.deepEqual(r.skills.map((x) => [x.name, x.n, x.file, x.fail]).sort(), [["gds-gdd", 1, 1, 0], ["validate", 1, 0, 1]]);
  assert.deepEqual(r.routes, [{ point: "write", domain: "art", owner: "jen", actor: "main", n: 1 }]);

  const text = renderCentral(r);
  assert.match(text, /dispatch attempts \(1; 1 verified pass, 0 claimed done but unverified\)/);
  assert.match(text, /per-agent token cost[\s\S]*civi\s+1\s+1000\s+500\s+\d+\.\d{4}/);
  assert.match(text, /skill runs[\s\S]*gds-gdd\s+1\s+1\s+0/);
  assert.match(text, /routing misses \(domain-route\):[\s\S]*jen\s+main\s+write\s+art\s+1/);
});

test("upgrade-matrix fixture installs never reach the reporting OFF table", { skip }, async () => {
  const DB = makeDb(readSql("schema.sql"));
  const e = env(DB);
  const ping = (project, projectId) => ({ project, projectId, version: "1.191.1", sentAt: "2026-11-30T02:00:00.000Z", reporting: "off", telemetry: [], insights: [], costs: [], runs: [], decisions: [], replies: [] });
  for (const [p, i] of [["p-1.191.1-godot", "f1"], ["p-1.193.3-godot-roles-corrupt", "f2"], ["p-1.114.3-godot", "f3"], ["quiet-game", "real"]])
    assert.equal((await post(e, ping(p, i))).status, 200);
  const r = await report(e);
  assert.deepEqual(r.reportingOff.map((x) => x.project), ["quiet-game"]);
  assert.equal(r.fixtureProjects, 3);
  assert.ok(!r.outdated.some((x) => isFixtureProject(x.project)), "a 1.114 fixture is not an outdated install");
  const text = renderCentral(r);
  assert.match(text, /reporting OFF \(1 project/);
  assert.match(text, /3 upgrade-matrix fixture project\(s\) hidden/);
  assert.doesNotMatch(text, /p-1\.191\.1-godot/);
  // An older Worker returns the fixtures unfiltered: the client drops them too.
  const old = { ...r, fixtureProjects: undefined, reportingOff: [...r.reportingOff, { project: "p-1.192.0-web", version: "1.192.0", reporting: "off" }] };
  assert.doesNotMatch(renderCentral(old), /p-1\.192\.0-web/);
});

test("isFixtureProject matches matrix scratch names only", () => {
  for (const p of ["p-1.191.1-godot", "p-1.193.3-godot-capabilities-corrupt", "um-AbC123", "pd-upgrade-matrix-x1Y2"]) assert.ok(isFixtureProject(p), p);
  for (const p of ["cozy-game", "p-game", "unity-game", "", "p-1.2-godot"]) assert.ok(!isFixtureProject(p), p);
});

test("rowVersion: a row's semver stamp, else the batch version", () => {
  assert.equal(rowVersion({ harnessVersion: "1.193.6" }, "1.0.0"), "1.193.6");
  assert.equal(rowVersion({ harnessVersion: "" }, "1.0.0"), "1.0.0");
  assert.equal(rowVersion({ harnessVersion: "junk" }, "1.0.0"), "1.0.0");
  assert.equal(rowVersion({}, "1.0.0"), "1.0.0");
});

test("migration 011 is idempotent on the live shape and the current schema", { skip }, () => {
  for (const base of [[readSql("schema.sql")], [LEGACY_SCHEMA, readSql("migrations/004-event-identity.sql")]]) {
    const DB = makeDb(...base);
    DB.raw.exec("INSERT INTO aux (project, version, source, ts, data) VALUES ('g', '1.0.0', 'run', 't', '{\"harnessVersion\":\"1.193.6\",\"attemptId\":\"a1\",\"phase\":\"end\",\"roleRev\":\"abcdef123456\"}')");
    DB.raw.exec(MIGRATION);
    DB.raw.exec(MIGRATION);
    const idx = DB.raw.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_events_role_rev','idx_aux_role_rev','idx_aux_attempt') ORDER BY name").all().map((r) => r.name);
    assert.deepEqual(idx, ["idx_aux_attempt", "idx_aux_role_rev", "idx_events_role_rev"]);
    assert.equal(DB.raw.prepare("SELECT version FROM aux").get().version, "1.193.6", "the backfill filled the column");
    const plan = DB.raw.prepare("EXPLAIN QUERY PLAN SELECT * FROM aux WHERE source='run' AND json_extract(data,'$.attemptId') IS NOT NULL AND json_extract(data,'$.attemptId') = 'a1'").all().map((r) => r.detail).join(" ");
    assert.match(plan, /idx_aux_attempt/, "the attempt lookup uses the partial index");
  }
});
