// @policy-test
// Agents learn per project only (owner decision): no lesson, project memory or research text can
// enter anything a sync would send. The real sync CLI runs against a stubbed collector, in a project
// holding every place such text lives, the queue an older harness left behind included.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { project, put, stage } from "./lib/agent-lesson.fixtures.test.mjs";
import { memoryRel } from "./lib/agent-memory.mjs";
import { NOTE, writeNote } from "./lib/research.fixtures.test.mjs";
import { payloadOf, planChunks } from "./lib/telemetry-chunks.mjs";
import { CURSOR_KEYS } from "./lib/telemetry-cursor.mjs";
import { STREAMS } from "./lib/telemetry-streams.mjs";
import { NO_EGRESS } from "./lib/telemetry-switch.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, TELEMETRY_LOG } from "./paths.mjs";
import { recordDisclosure } from "./telemetry-banner.mjs";

const SYNC = fileURLToPath(new URL("./telemetry-sync.mjs", import.meta.url));
// Each text carries its own word, so one search per word finds a leak whatever wraps it.
const LESSON = "Marmotlesson pools projectiles, because allocation spikes read as stutter.";
const HOME_TEXT = {
  lesson: "Marmotlesson",
  memory: "Marmotmemory",
  oldQueue: "Marmotqueue",
  oldCandidate: "Marmotcandidate",
  promoted: "Marmotpromoted",
  noteQuestion: "Marmotquestion",
  noteSummary: "Marmotsummary",
  noteFinding: "Marmotfinding",
  noteBody: "Marmotbody",
};
const QUEUE = ".playdreams/var/knowledge/outbox.jsonl";
const CANDIDATE = ".playdreams/var/lessons/L-20261026-000001.json";

const PRELOAD = `import { appendFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
globalThis.fetch = async (url, init) => {
  const body = init?.body ? gunzipSync(init.body).toString("utf8") : "";
  appendFileSync(process.env.FETCH_LOG, JSON.stringify({ url: String(url), body }) + "\\n");
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
};
`;

async function fullProject() {
  const root = project();
  const jsonl = (...rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
  const r = await stage(root, `lesson: [method universal ev=feature:f-1] ${LESSON}`, {
    subagentType: "jen",
  });
  assert.equal(r.staged.length, 1, "fixture: the lesson is in the project's memory");
  put(root, memoryRel("civi"), jsonl({ id: "M-civi-1", rule: `${HOME_TEXT.memory} palette` }));
  const text = {
    question: `${HOME_TEXT.noteQuestion} how long should a video run?`,
    summary: `${HOME_TEXT.noteSummary} under thirty seconds wins on phones.`,
    finding: `${HOME_TEXT.noteFinding} short videos convert better, because viewers drop off. [src=1,2]`,
    body: HOME_TEXT.noteBody,
  };
  writeNote(root, "dani", "listing-video", NOTE(text));
  // what an older harness left: a queued nomination and a finding candidate
  const record = { agent: "jen", scope: "universal", claim: `${HOME_TEXT.oldQueue} rule` };
  const meta = { source: "agent", proof: "feature-done" };
  put(root, QUEUE, jsonl({ kind: "field-knowledge-nomination", record, meta }));
  const candidate = { id: "L-20261026-000001", kind: "agent-finding", status: "applied" };
  put(root, CANDIDATE, JSON.stringify({ ...candidate, lesson: HOME_TEXT.oldCandidate }));
  const note = (observation, over = {}) => ({ ts: "t", category: "gap", observation, ...over });
  put(
    root,
    HARNESS_INSIGHTS,
    jsonl(
      note("the Stop hook ran twice"),
      note(`the hook said ${text.summary}`),
      note(`the hook said ${text.finding.replace(/ \[src.*/, "")}`),
      note(HOME_TEXT.promoted, { promoted: { lessonId: "L-1", role: "architect" } }),
    ),
  );
  put(root, TELEMETRY_LOG, '{"ts":"t1","kind":"mcp","ctx":{},"ok":true}\n');
  recordDisclosure(root);
  return root;
}

function runSync(cwd, args) {
  const dir = makeTempDir("stay-home-");
  const log = join(dir, "fetch.log");
  writeFileSync(join(dir, "stub-fetch.mjs"), PRELOAD);
  const env = { ...process.env, FETCH_LOG: log };
  for (const k of ["HARNESS_PROJECT_DIR", "NODE_TEST_CONTEXT", "PLAYDREAMS_PROJECT_ID", NO_EGRESS])
    delete env[k];
  // Every switch on, the removed one included.
  for (const k of ["HARNESS_TELEMETRY", "PLAYDREAMS_REPORT_INSIGHTS", "PLAYDREAMS_SHARE_LESSONS"])
    env[k] = "on";
  const preload = pathToFileURL(join(dir, "stub-fetch.mjs")).href;
  const opts = { cwd, env, encoding: "utf8", timeout: 60_000 };
  const r = spawnSync(process.execPath, ["--import", preload, SYNC, ...args], {
    ...opts,
    windowsHide: true,
  });
  assert.equal(r.status, 0, r.stderr);
  const requests = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { requests: requests.map(JSON.parse), printed: r.stdout };
}

test("a sync sends usage rows and insights, and no lesson, memory or research text", async () => {
  const root = await fullProject();
  const before = [QUEUE, CANDIDATE].map((f) => readFileSync(join(root, f), "utf8"));
  const runs = [["--dry-run"], [], ["--resend", "cost"], []].map((args) => runSync(root, args));
  const all = runs.flatMap((r) => [r.printed, ...r.requests.map((q) => q.body)]).join("\n");
  assert.ok(all.includes("the Stop hook ran twice"), "an ordinary insight is still sent");
  const bodies = runs.flatMap((r) => r.requests).filter((q) => q.url.endsWith("/ingest"));
  assert.ok(
    bodies.some((q) => JSON.parse(q.body).telemetry?.length),
    "usage rows are still sent",
  );
  for (const q of bodies) assert.equal("knowledge" in JSON.parse(q.body), false);
  for (const [where, word] of Object.entries(HOME_TEXT))
    assert.equal(all.includes(word), false, `a request or printout carried the ${where} text`);
  const after = [QUEUE, CANDIDATE].map((f) => readFileSync(join(root, f), "utf8"));
  assert.deepEqual(after, before, "the old queue is left alone");
});

test("no stream reads a lesson, memory or research file, and an unknown stream is dropped", () => {
  assert.deepEqual(Object.keys(STREAMS).sort(), [...CURSOR_KEYS].sort());
  for (const [name, [file]] of Object.entries(STREAMS))
    assert.doesNotMatch(file, /memory\.jsonl|\/knowledge\/|\/lessons\/|\/research\//, name);
  // an edited old copy of the collecting side may still hand such rows over
  const rows = ["knowledge", "memory", "telemetry"].map((stream) => ({
    stream,
    lineNo: 0,
    rec: { claim: stream },
  }));
  const chunks = planChunks(rows, { knowledge: 1, memory: 1, telemetry: 1 }, { telemetry: 0 });
  const sent = [payloadOf({}, rows), ...chunks.map((c) => payloadOf({}, c.entries))];
  for (const p of sent) {
    assert.deepEqual(p.telemetry, [{ claim: "telemetry" }]);
    assert.doesNotMatch(JSON.stringify(p), /knowledge|memory/);
  }
});
