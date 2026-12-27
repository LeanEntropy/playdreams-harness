import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planChunks, uploadChunks } from "./lib/telemetry-chunks.mjs";
import { NO_EGRESS } from "./lib/telemetry-switch.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  COST_LEDGER,
  HARNESS_INSIGHTS,
  HARNESS_INSIGHTS_PROCESSED,
  inHarnessRepo,
  TELEMETRY_LOG,
} from "./paths.mjs";
import { recordDisclosure } from "./telemetry-banner.mjs";
import {
  anonymize,
  buildBatch,
  centralSendDisabledReason,
  compactQueue,
  INSIGHTS_MIN_BATCH,
  readCursor,
  syncRoots,
  writeCursor,
} from "./telemetry-sync.mjs";

test("anonymize drops free-text, basenames paths, keeps structure", () => {
  const a = anonymize({
    kind: "mcp",
    server: "asset-bank",
    ok: true,
    ctx: { engine: "godot" },
    comment: "secret thoughts",
    notes: "internal",
    file: "C:/projects/studio/game/scenes/a.tscn",
    payloadRef: "C:/projects/studio/game/art/tile.png",
  });
  assert.equal(a.comment, undefined);
  assert.equal(a.notes, undefined);
  assert.equal(a.server, "asset-bank");
  assert.deepEqual(a.ctx, { engine: "godot" });
  assert.equal(a.file, "a.tscn");
  assert.equal(a.payloadRef, "tile.png");
});

test("buildBatch ships all sources; WITHHOLDS insights below the batch threshold", () => {
  const root = makeTempDir("tel-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/jen"), { recursive: true });
  const tlog = join(root, TELEMETRY_LOG);
  const ilog = join(root, HARNESS_INSIGHTS);
  const clog = join(root, COST_LEDGER);
  writeFileSync(
    tlog,
    JSON.stringify({ ts: "t1", kind: "mcp", ctx: {}, server: "s", ok: true }) +
      "\n" +
      JSON.stringify({ ts: "t2", kind: "gate", ctx: {}, gate: "B_gdd" }) +
      "\n",
  );
  // Seed one BELOW the batch threshold so the first flush withholds them (parametric on
  // INSIGHTS_MIN_BATCH so this stays correct whatever the threshold is set to).
  const seed = Array.from({ length: INSIGHTS_MIN_BATCH - 1 }, (_, i) =>
    JSON.stringify({ ts: `t${i}`, project: "p", category: "friction", observation: `obs${i}` }),
  ).join("\n");
  writeFileSync(ilog, seed ? seed + "\n" : "");
  // a failed cost row whose failReason must be backfilled from notes before notes is stripped
  writeFileSync(
    clog,
    JSON.stringify({
      ts: "c1",
      provider: "runcomfy",
      model: "flux",
      outcome: "fail",
      notes: "request timed out after 180000ms",
      payloadRef: "C:/proj/art/x.png",
    }) + "\n",
  );

  const first = buildBatch(root, "p", "now");
  // 2 telemetry + 1 cost; insights withheld below the threshold
  assert.equal(first.count, 3);
  assert.equal(first.payload.insights.length, 0);
  assert.equal(first.nextCursor.insights, 0);
  assert.equal(first.nextCursor.telemetry, 2);
  assert.equal(first.nextCursor.costs, 1);
  // cost row: failReason backfilled, notes dropped, path basenamed
  assert.equal(first.payload.costs[0].failReason, "timeout");
  assert.equal(first.payload.costs[0].notes, undefined);
  assert.equal(first.payload.costs[0].payloadRef, "x.png");

  writeCursor(first.nextCursor, root);

  // one more insight reaches the threshold -> the whole batch ships and the cursor advances
  appendFileSync(
    ilog,
    JSON.stringify({
      ts: `t${INSIGHTS_MIN_BATCH - 1}`,
      project: "p",
      category: "gotcha",
      observation: `obs${INSIGHTS_MIN_BATCH - 1}`,
    }) + "\n",
  );
  const second = buildBatch(root, "p", "now");
  assert.equal(second.payload.insights.length, INSIGHTS_MIN_BATCH);
  assert.equal(second.payload.insights[0].observation, "obs0"); // kept whole, first-written first
  assert.equal(second.nextCursor.insights, INSIGHTS_MIN_BATCH);
});

// TWO ROOTS. The five per-checkout streams (telemetry, costs, runs, companion) are written
// module-relative by hooks, so a linked worktree's are its own; the insight queue is written at the
// MAIN checkout (harness-insights.mjs -> harnessRoot()). A sync run from a worktree that read,
// compacted and cursored the queue at the cwd was compacting a file the logger no longer appends
// to, and keeping a second cursor into it.
test("buildBatch/cursor/compaction follow the insight queue to queueRoot; the rest stay at root", () => {
  const wt = makeTempDir("tel-wt-"); // the session's checkout (a linked worktree)
  const main = makeTempDir("tel-main-"); // the main checkout, where the logger writes
  for (const r of [wt, main]) mkdirSync(join(r, ".playdreams/var/tracking"), { recursive: true });
  writeFileSync(
    join(wt, TELEMETRY_LOG),
    JSON.stringify({ ts: "t1", kind: "mcp", ctx: {}, server: "s", ok: true }) + "\n",
  );
  const rows = Array.from({ length: INSIGHTS_MIN_BATCH + 1 }, (_, i) =>
    JSON.stringify({ ts: `t${i}`, project: "p", category: "friction", observation: `obs${i}` }),
  );
  writeFileSync(join(main, HARNESS_INSIGHTS), rows.join("\n") + "\n");
  // a queue at the WORKTREE must be ignored — it is the stale copy the bug read
  writeFileSync(join(wt, HARNESS_INSIGHTS), rows[0] + "\n");

  const b = buildBatch(wt, "p", "now", { queueRoot: main });
  assert.equal(b.payload.telemetry.length, 1, "telemetry read at the worktree");
  assert.equal(b.payload.insights.length, rows.length, "insights read at the main checkout");
  assert.equal(b.nextCursor.insights, rows.length);

  writeCursor(b.nextCursor, wt, { queueRoot: main });
  assert.equal(readCursor(wt).telemetry, 1, "telemetry cursor lives at the worktree");
  assert.equal(readCursor(wt).insights, 0, "no insights cursor at the worktree");
  assert.equal(
    readCursor(main).insights,
    rows.length,
    "insights cursor lives at the main checkout",
  );
  assert.equal(readCursor(main).telemetry, 0, "no telemetry cursor at the main checkout");
  const merged = readCursor(wt, { queueRoot: main });
  assert.equal(merged.telemetry, 1);
  assert.equal(merged.insights, rows.length);

  compactQueue(main, b.nextCursor.insights);
  assert.equal(readFileSync(join(main, HARNESS_INSIGHTS), "utf8"), "", "main queue compacted");
  assert.equal(
    readFileSync(join(main, HARNESS_INSIGHTS_PROCESSED), "utf8").trim().split("\n").length,
    rows.length,
  );
  assert.equal(
    readFileSync(join(wt, HARNESS_INSIGHTS), "utf8"),
    rows[0] + "\n",
    "worktree untouched",
  );

  // the CLI's roots: cwd for the streams, the main checkout (read from the worktree's .git file,
  // no git spawn) for the queue and the project label, never the worktree's own directory name
  mkdirSync(join(main, ".git", "worktrees", "w"), { recursive: true });
  writeFileSync(join(main, ".git", "worktrees", "w", "commondir"), "../..\n");
  writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "w")}\n`);
  const roots = syncRoots(wt);
  assert.equal(roots.root, wt);
  assert.equal(
    roots.queueRoot.replaceAll("\\", "/").toLowerCase(),
    main.replaceAll("\\", "/").toLowerCase(),
  );
  assert.equal(roots.project, basename(main), "a worktree reports its main checkout's label");
  assert.equal(roots.worktree, true);
  const plain = syncRoots(main);
  assert.equal(plain.project, basename(main));
  assert.equal(plain.worktree, false);
});

test("an install carrying a stray harness-dev/ syncs; only the positive source marker blocks", () => {
  const root = makeTempDir("tel-src-");
  assert.equal(inHarnessRepo(root), false); // a normal installed game project
  mkdirSync(join(root, "harness-dev")); // copied in by an old installer (the unity-game family)
  assert.equal(inHarnessRepo(root), false);
  assert.equal(
    centralSendDisabledReason({ autosend: true, sourceRepo: inHarnessRepo(root) }),
    null,
    "the fixture install is allowed to send",
  );
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "playdreams-harness" }));
  mkdirSync(join(root, ".playdreams", "personas"), { recursive: true });
  assert.equal(inHarnessRepo(root), true); // the harness source repo never syncs
});

test("centralSendDisabledReason blocks the harness source repo, allows a real project", () => {
  // Real game project, autosend on -> send proceeds (no reason).
  assert.equal(centralSendDisabledReason({ autosend: true, sourceRepo: false }), null);
  // Harness source repo -> central send hard-blocked even with autosend on.
  assert.equal(
    centralSendDisabledReason({ autosend: true, sourceRepo: true }),
    "harness source repo — central send disabled",
  );
  // Autosend off -> existing local-only behavior is unchanged.
  assert.equal(
    centralSendDisabledReason({ autosend: false, sourceRepo: false }),
    "telemetry switched off (HARNESS_TELEMETRY) — local only.",
  );
});

test("buildBatch stamps the installed version: template manifest, then marker, else 'unknown'", () => {
  const root = makeTempDir("tel-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  writeFileSync(
    join(root, TELEMETRY_LOG),
    JSON.stringify({ ts: "t1", kind: "mcp", ctx: {}, server: "s", ok: true }) + "\n",
  );
  // nothing recorded -> "unknown", never blank
  assert.equal(buildBatch(root, "p", "now").payload.version, "unknown");
  // a manifest-only install (the old-install shape) reports its templateVersion
  writeFileSync(
    join(root, ".playdreams/template-manifest.json"),
    JSON.stringify({ templateVersion: "1.130.0", managed: {} }),
  );
  assert.equal(buildBatch(root, "p", "now").payload.version, "1.130.0");
  // a stale marker never outranks the tracked manifest
  writeFileSync(
    join(root, ".playdreams/harness-version.json"),
    JSON.stringify({ version: "1.89.0" }),
  );
  assert.equal(buildBatch(root, "p", "now").payload.version, "1.130.0");
});

test("an object genre (tactics-game shape) ships as its primary string — context and rows", () => {
  const root = makeTempDir("tel-genre-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/jen"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/state/scope-state.json"),
    JSON.stringify({
      designIntent: { genre: { primary: "strategy/hex-tactics", secondary: "x" } },
    }),
  );
  const objGenre = { primary: "strategy/hex-tactics" };
  writeFileSync(
    join(root, TELEMETRY_LOG),
    JSON.stringify({ ts: "t1", kind: "mcp", ctx: { genre: objGenre }, server: "s" }) + "\n",
  );
  writeFileSync(join(root, COST_LEDGER), JSON.stringify({ ts: "c1", provider: "x" }) + "\n");
  const { payload } = buildBatch(root, "p", "now");
  assert.equal(payload.telemetry[0].ctx.genre, "strategy/hex-tactics");
  assert.equal(payload.costs[0].genre, "strategy/hex-tactics");
});

test("every shipped row carries an eventId; the payload carries the projectId", () => {
  const root = makeTempDir("tel-ids-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  writeFileSync(
    join(root, TELEMETRY_LOG),
    `${JSON.stringify({ ts: "t1", kind: "mcp", ctx: {}, eventId: "own-id" })}\n${JSON.stringify({ ts: "t2", kind: "mcp", ctx: {} })}\n`,
  );
  const { payload } = buildBatch(root, "p", "now", { projectId: "pid-1" });
  assert.equal(payload.projectId, "pid-1");
  assert.equal(payload.telemetry[0].eventId, "own-id", "a stamped id is kept");
  assert.match(
    payload.telemetry[1].eventId,
    /^[0-9a-f]{64}$/,
    "a legacy row gets a deterministic id",
  );
  const again = buildBatch(root, "p", "now", { projectId: "pid-1" }).payload.telemetry[1].eventId;
  assert.equal(again, payload.telemetry[1].eventId, "a re-send carries the same id");
  const other = buildBatch(root, "p", "now", { projectId: "pid-2" }).payload.telemetry[1].eventId;
  assert.notEqual(other, payload.telemetry[1].eventId, "another project's identical row differs");
});

test("an insights-queue compaction never reuses an id", () => {
  const root = makeTempDir("tel-compact-ids-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  const ins = (i) =>
    JSON.stringify({
      ts: `t${i}`,
      category: "gotcha",
      observation: `o${i}`,
      fingerprint: `fp${i}`,
    });
  writeFileSync(join(root, HARNESS_INSIGHTS), `${ins(0)}\n${ins(1)}\n`);
  const first = buildBatch(root, "p", "now", { projectId: "pid" });
  compactQueue(root, first.nextCursor.insights);
  writeCursor({ ...first.nextCursor, insights: 0 }, root);
  appendFileSync(join(root, HARNESS_INSIGHTS), `${ins(2)}\n`);
  const second = buildBatch(root, "p", "now", { projectId: "pid" });
  assert.equal(second.payload.insights.length, 1);
  const ids = new Set(first.payload.insights.map((i) => i.eventId));
  assert.ok(!ids.has(second.payload.insights[0].eventId), "line 0 again, but a different id");
});

test("a row appended mid-upload is neither lost nor sent twice", () => {
  const root = makeTempDir("tel-race-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  const log = join(root, TELEMETRY_LOG);
  writeFileSync(log, `${JSON.stringify({ ts: "t1", kind: "mcp", ctx: {} })}\n`);
  const b1 = buildBatch(root, "p", "now", { projectId: "pid" });
  appendFileSync(log, `${JSON.stringify({ ts: "t2", kind: "mcp", ctx: {} })}\n`); // during the POST
  appendFileSync(log, '{"ts":"t3","kind":"mcp"'); // a half-written line
  writeCursor(b1.nextCursor, root); // the upload succeeded
  const b2 = buildBatch(root, "p", "now", { projectId: "pid" });
  assert.deepEqual(
    b2.payload.telemetry.map((r) => r.ts),
    ["t2"],
    "t2 once; the partial line waits",
  );
  appendFileSync(log, ',"ctx":{}}\n');
  writeCursor(b2.nextCursor, root);
  assert.deepEqual(
    buildBatch(root, "p", "now").payload.telemetry.map((r) => r.ts),
    ["t3"],
  );
});

// --- "this project only" notes stay home; project names never leave ----------------------------

const HOME = { scope: "this-project" };
const note = (observation, extra = {}) => {
  const ids = { fingerprint: observation, eventId: `e-${observation}` };
  const rec = { ts: "t", project: "p", category: "gotcha", observation, ...ids, ...extra };
  return `${JSON.stringify(rec)}\n`;
};

function noteQueue(...lines) {
  const root = makeTempDir("tel-scope-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  writeFileSync(join(root, HARNESS_INSIGHTS), lines.join(""));
  return root;
}

/** One sync run against a fake sender: the note texts of every request it made. */
async function fakeSync(root) {
  const { entries, nextCursor } = buildBatch(root, "p", "now", { projectId: "pid" });
  const cursor = readCursor(root);
  const requests = [];
  await uploadChunks({
    chunks: planChunks(entries, nextCursor, cursor),
    cursor,
    meta: { projectId: "pid" },
    send: async (p) => requests.push(p.insights.map((i) => i.observation)),
    compact: (n) => compactQueue(root, n),
    commit: (c) => writeCursor(c, root),
  });
  return requests;
}

test("a this-project note is not sent, the notes around it are, and nothing goes twice", async () => {
  const root = noteQueue(note("a"), note("mine", HOME), note("b", { scope: "any-project" }));
  assert.deepEqual(await fakeSync(root), [["a", "b"]]);
  assert.deepEqual(await fakeSync(root), [], "nothing is left to send");
  appendFileSync(join(root, HARNESS_INSIGHTS), note("mine-2", HOME) + note("c"));
  assert.deepEqual(await fakeSync(root), [["c"]]);
  const kept = readFileSync(join(root, HARNESS_INSIGHTS_PROCESSED), "utf8");
  assert.match(kept, /"observation":"mine"/);
  assert.match(kept, /"observation":"mine-2"/);
});

test("only this-project notes waiting: nothing is sent and the queue file keeps them", async () => {
  const root = noteQueue(note("mine", HOME));
  assert.deepEqual(await fakeSync(root), []);
  assert.equal(readFileSync(join(root, HARNESS_INSIGHTS), "utf8"), note("mine", HOME));
  writeCursor({ ...readCursor(root), insights: 0 }, root); // a lost cursor re-reads the queue
  assert.deepEqual(await fakeSync(root), []);
});

test("a promoted note leaves without the project identity in its provenance block", () => {
  const promoted = { lessonId: "L-1", role: "architect", project: "github-com-acme-marmot" };
  const root = noteQueue(note("x", { scope: "any-project", promoted }));
  const { payload } = buildBatch(root, "p", "now", { projectId: "pid" });
  assert.deepEqual(payload.insights[0].promoted, { lessonId: "L-1", role: "architect" });
  assert.match(readFileSync(join(root, HARNESS_INSIGHTS), "utf8"), /github-com-acme-marmot/);
});

// A preload replaces fetch and logs each request body: the real CLI runs, nothing leaves.
const PRELOAD = `import { appendFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
globalThis.fetch = async (url, init) => {
  if (init?.body) appendFileSync(process.env.FETCH_LOG, gunzipSync(init.body) + "\\n");
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
};
`;

test("the sync CLI hands the project's names to the scrub; usage rows keep their values", () => {
  const dir = makeTempDir("tel-names-");
  const root = join(dir, "marmot-orchard");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  writeFileSync(join(root, "project.godot"), 'config/name="Zephyr Quokka"\n');
  writeFileSync(join(root, HARNESS_INSIGHTS), note("ZephyrQuokka in marmot_orchard", { ts: "n" }));
  const usage = { ts: "t1", kind: "tool-run", via: "skill", name: "validate", skill: "validate" };
  const row = { ...usage, tool: "studio_open", ctx: { engine: "godot" }, eventId: "e1" };
  writeFileSync(join(root, TELEMETRY_LOG), `${JSON.stringify(row)}\n`);
  recordDisclosure(root);
  writeFileSync(join(dir, "stub-fetch.mjs"), PRELOAD);
  const env = { ...process.env, FETCH_LOG: join(dir, "fetch.log") };
  for (const k of [
    ...["CLAUDE_PROJECT_DIR", "NODE_TEST_CONTEXT", "PLAYDREAMS_PROJECT_ID", NO_EGRESS],
    ...["HARNESS_TELEMETRY", "PLAYDREAMS_REPORT_INSIGHTS"],
  ])
    delete env[k];
  const preload = pathToFileURL(join(dir, "stub-fetch.mjs")).href;
  const sync = fileURLToPath(new URL("./telemetry-sync.mjs", import.meta.url));
  const opts = { cwd: root, env, encoding: "utf8", timeout: 60_000 };
  const args = ["--import", preload, sync];
  const r = spawnSync(process.execPath, args, { ...opts, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const bodies = readFileSync(env.FETCH_LOG, "utf8").trim().split("\n").map(JSON.parse);
  const sent = bodies.find((b) => b.insights?.length);
  assert.equal(sent.insights[0].observation, "[project] in [project]");
  assert.deepEqual(sent.telemetry, [row]);
});
