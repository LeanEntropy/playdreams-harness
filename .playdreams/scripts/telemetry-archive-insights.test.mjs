import assert from "node:assert/strict";
import test from "node:test";
import {
  INSIGHT_ROWS_CAP,
  report,
  wantsProcessed,
} from "../cloudflare/telemetry-worker/src/worker.js";
import {
  buildSql,
  buildStatements,
  chunk,
  DATABASE,
  dedupeIds,
  execStatements,
  MAX_COMMAND_CHARS,
  parseIds,
  wranglerArgs,
} from "./telemetry-archive-insights.mjs";

const FP = (n) => n.toString(16).padStart(40, "0"); // a distinct 40-char hex sha1

test("parseIds takes the first token, skipping comments and blanks", () => {
  const text = [
    "# harness-insights harvest 2026-08-13 — PROCESSED set.",
    "",
    `${FP(1)}  hi-0007 doctrine/major`,
    `   ${FP(2)}\t hi-0008 tooling/minor`,
    `${FP(3)}`,
    "",
  ].join("\n");
  assert.deepEqual(parseIds(text), [FP(1), FP(2), FP(3)]);
});

test("parseIds rejects a malformed line loudly (never silently drops it)", () => {
  assert.throws(() => parseIds("hi-0007 doctrine/major", "x.ids"), /x\.ids:1: not a sha1/);
  assert.throws(() => parseIds(`${FP(1)}\ndeadbeef`, "x.ids"), /x\.ids:2: not a sha1/);
});

test("dedupeIds unions the lists, first-seen order, case-insensitive", () => {
  const a = [FP(1), FP(2)];
  const b = [FP(2).toUpperCase(), FP(3)];
  assert.deepEqual(dedupeIds([a, b]), [FP(1), FP(2), FP(3)]);
});

test("chunk batches evenly and keeps the remainder", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 50), []);
  assert.throws(() => chunk([1], 0), /batch size/);
});

test("buildStatements batches inserts — 136 ids are 3 statements, not 136", () => {
  const ids = Array.from({ length: 136 }, (_, i) => FP(i % 100));
  const unique = dedupeIds([ids]);
  const stmts = buildStatements({ fingerprints: unique, harvest: "h", batchSize: 50 });
  assert.equal(stmts.length, Math.ceil(unique.length / 50));
  // every fingerprint lands exactly once, and each statement is a single INSERT
  for (const s of stmts) assert.equal(s.match(/INSERT OR IGNORE/g).length, 1);
  const sql = buildSql({ fingerprints: unique, harvest: "h", batchSize: 50 });
  for (const fp of unique) assert.ok(sql.includes(`'${fp}'`), `missing ${fp}`);
});

test("the generated SQL is additive and idempotent — no DELETE/DROP/UPDATE", () => {
  const sql = buildSql({
    fingerprints: [FP(1), FP(2)],
    harvest: "2026-08-13-harvest",
    note: "fixed",
  });
  assert.match(
    sql,
    /^INSERT OR IGNORE INTO processed_insights \(fingerprint, harvest, note\) VALUES/,
  );
  assert.doesNotMatch(sql, /\b(DELETE|DROP|UPDATE|TRUNCATE|ALTER)\b/i);
  assert.ok(sql.includes("'2026-08-13-harvest'") && sql.includes("'fixed'"));
});

test("buildStatements refuses values that could escape the SQL literal", () => {
  assert.throws(
    () => buildStatements({ fingerprints: [FP(1)], harvest: "a'; DROP TABLE x; --" }),
    /--harvest/,
  );
  assert.throws(() => buildStatements({ fingerprints: [FP(1)], note: "a'b" }), /--note/);
  assert.throws(() => buildStatements({ fingerprints: ["nope"] }), /not a sha1/);
});

test("statements stay on one line and under the cmd.exe command-line budget", () => {
  const ids = Array.from({ length: 136 }, (_, i) => FP(i % 100));
  for (const s of buildStatements({
    fingerprints: dedupeIds([ids]),
    harvest: "2026-08-13-harvest",
  })) {
    assert.doesNotMatch(s, /[\r\n]/);
    assert.ok(s.length <= MAX_COMMAND_CHARS, `${s.length} chars`);
  }
  // an oversized batch fails loudly rather than producing a truncated command line
  assert.throws(
    () =>
      buildStatements({
        fingerprints: Array.from({ length: 250 }, (_, i) => FP(i)),
        batchSize: 250,
      }),
    /lower --batch/,
  );
});

test("wranglerArgs quotes the SQL, targets the right DB, and refuses shell metacharacters", () => {
  const [sql] = buildStatements({ fingerprints: [FP(1)], harvest: "h" });
  const args = wranglerArgs({ sql, remote: true });
  assert.deepEqual(args.slice(0, 3), ["d1", "execute", DATABASE]);
  assert.ok(args.includes("--command") && !args.includes("--file"));
  assert.ok(args.includes("--remote") && !args.includes("--local"));
  assert.ok(args.includes(sql), "the SQL travels as ONE verbatim argv element (no shell)");
  assert.ok(wranglerArgs({ sql, remote: false }).includes("--local"));
  assert.throws(() => wranglerArgs({ sql: 'INSERT "x"', remote: true }), /shell metacharacters/);
  assert.throws(
    () => wranglerArgs({ sql: "INSERT a\nINSERT b", remote: true }),
    /shell metacharacters/,
  );
});

test("execStatements runs ONE wrangler call per batch and stops at the first failure", () => {
  const calls = [];
  const statements = buildStatements({
    fingerprints: Array.from({ length: 136 }, (_, i) => FP(i % 100)).filter(
      (v, i, a) => a.indexOf(v) === i,
    ),
    harvest: "h",
  });
  const okRun = (cmd, args) => {
    calls.push([cmd, args]);
    return { status: 0, stdout: "ok", stderr: "" };
  };
  const r = execStatements({ statements, remote: true, run: okRun });
  assert.equal(r.ok, true);
  assert.equal(calls.length, statements.length);
  assert.ok(calls.length < 10, "must batch, not one call per fingerprint");

  const fails = [];
  const failRun = (_cmd, args) => {
    fails.push(args);
    return fails.length === 2 ? { status: 1, stderr: "boom" } : { status: 0, stdout: "" };
  };
  const bad = execStatements({ statements, remote: true, run: failRun });
  assert.equal(bad.ok, false);
  assert.equal(bad.done, 1);
  assert.equal(fails.length, 2, "must stop, not keep going after a failure");
});

// ── the worker's exclusion logic ──────────────────────────────────────────────
function stubEnv() {
  const seen = [];
  return {
    seen,
    DB: {
      prepare(sql) {
        seen.push(sql);
        return { all: async () => ({ results: [] }) };
      },
    },
  };
}
// The tally + raw rows. The Projects slice (projects.js, ce94e49d) counts insights SENT per project,
// archived ones included by design, so it is not part of the archived-exclusion contract.
const insightSql = (seen) =>
  seen.filter((s) => /FROM insights/.test(s) && !/GROUP BY project\b/.test(s));

test("report excludes archived insights from BOTH the rows and the tally by default", async () => {
  const env = stubEnv();
  await report(env);
  const qs = insightSql(env.seen);
  assert.equal(qs.length, 2, "expected the tally + the raw rows");
  for (const sql of qs)
    assert.match(
      sql,
      /NOT EXISTS \(SELECT 1 FROM processed_insights p WHERE p\.fingerprint = insights\.fingerprint\)/,
    );
  // counts and rows must agree — same predicate on both
  assert.ok(qs.some((s) => /count\(\*\)/.test(s)) && qs.some((s) => /observation/.test(s)));
});

test("the raw insight-rows query carries version and reports its read cap in the payload", async () => {
  const env = stubEnv();
  const res = await report(env);
  const rowsQuery = insightSql(env.seen).find((s) => /observation/.test(s));
  assert.match(
    rowsQuery,
    /SELECT project, project_id, account_id, key_id, version,/,
    "row query must select version",
  );
  assert.match(
    rowsQuery,
    new RegExp(`LIMIT ${INSIGHT_ROWS_CAP}\\b`),
    "row query uses the shared cap",
  );
  assert.equal((await res.json()).insightRowsCap, INSIGHT_ROWS_CAP);
});

test("report includes archived insights on the explicit opt-in", async () => {
  const env = stubEnv();
  const res = await report(env, true);
  for (const sql of insightSql(env.seen)) assert.doesNotMatch(sql, /processed_insights/);
  assert.equal((await res.json()).includeProcessed, true);
});

test("wantsProcessed only opts in on an explicit truthy value", () => {
  const u = (q) => new URL(`https://x/report${q}`);
  assert.equal(wantsProcessed(u("")), false);
  assert.equal(wantsProcessed(u("?includeProcessed=0")), false);
  assert.equal(wantsProcessed(u("?includeProcessed=1")), true);
  assert.equal(wantsProcessed(u("?includeProcessed=TRUE")), true);
});

test("only the insight queries are filtered — events/aux rollups are untouched", async () => {
  const env = stubEnv();
  await report(env);
  // Capability rows join the insight views (src/capability.js), so their query is archive-filtered too.
  const capability = env.seen.filter((s) => /FROM capability_reports/.test(s));
  assert.ok(capability.length >= 1);
  for (const sql of capability) assert.match(sql, /processed_insights/);
  const others = env.seen.filter((s) => !/FROM (insights|capability_reports)/.test(s));
  assert.ok(others.length > 5);
  for (const sql of others) assert.doesNotMatch(sql, /processed_insights/);
});

// ── the memory-replay slice (Tier-2 retrieval go/no-go) ───────────────────────
function replayEnv(row) {
  const env = stubEnv();
  env.DB.prepare = (sql) => {
    env.seen.push(sql);
    return { all: async () => ({ results: /kind='memory-replay'/.test(sql) && row ? [row] : [] }) };
  };
  return env;
}

test("report carries a memory-replay slice with the dropped>0 share", async () => {
  const res = await report(replayEnv({ n: 8, droppedN: 2, truncatedN: 3 }));
  assert.deepEqual((await res.json()).replay, {
    n: 8,
    droppedN: 2,
    truncatedN: 3,
    droppedShare: 0.25,
  });
});

test("replay slice: zero samples -> share null; no row -> null", async () => {
  const zero = await report(replayEnv({ n: 0, droppedN: 0, truncatedN: 0 }));
  assert.equal((await zero.json()).replay.droppedShare, null);
  assert.equal((await (await report(replayEnv(null))).json()).replay, null);
});

test("replay slice query reads dropped/truncated from memory-replay events, NULL-safe", async () => {
  const env = replayEnv(null);
  await report(env);
  const sql = env.seen.find((s) => /kind='memory-replay'/.test(s));
  assert.ok(sql, "a memory-replay query exists");
  assert.match(sql, /json_extract\(data,'\$\.dropped'\)>0/);
  assert.match(sql, /json_extract\(data,'\$\.truncated'\) IN \(1,'true'\)/);
  assert.match(sql, /COALESCE\(sum/);
});
