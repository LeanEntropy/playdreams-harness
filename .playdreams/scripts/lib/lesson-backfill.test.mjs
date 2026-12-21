// TRANSCRIPT BACKFILL. Lessons emitted before SubagentStop capture existed (a month of background
// dispatches) are still on disk in the project's Claude Code transcripts. `lesson-propose.mjs stage
// --transcripts --since <date>` replays every subagent message there through the normal staging —
// the automatic, no-question path — binding proof to the session its path names, never inventing
// ledger history, deduping against what is already staged, and with a dry run that writes nothing.
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sanitizedDirName } from "../../hooks/transcript-locate.mjs";
import { readCandidates, readLedger } from "../lesson-events.mjs";
import { runCli } from "../lesson-propose.mjs";
import { NEUTRAL, project } from "./agent-lesson.fixtures.test.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const OTHER = "Cache the nav mesh per level, because rebuilding it on load stalls the first frame.";
const TS = "2026-11-02T10:00:00.000Z";
const say = (text, timestamp = TS) =>
  `${JSON.stringify({ timestamp, type: "assistant", message: { content: [{ type: "text", text }] } })}\n`;

/** A projects dir holding one session (s1) with two subagents, one of them a named Dani teammate. */
function transcripts(root) {
  const projects = makeTempDir("pd-backfill-projects-");
  const sub = join(projects, sanitizedDirName(root), "s1", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(projects, sanitizedDirName(root), "s1.jsonl"), "");
  writeFileSync(
    join(sub, "agent-a1.meta.json"),
    JSON.stringify({ agentType: "general-purpose", toolUseId: "toolu_1" }),
  );
  writeFileSync(
    join(sub, "agent-a1.jsonl"),
    say("working") + say(`Done.\nlesson: [method universal ev=feature:f-1] ${NEUTRAL}`),
  );
  writeFileSync(
    join(sub, "agent-a2.meta.json"),
    JSON.stringify({ agentType: "dani-060", customAgentType: "dani" }),
  );
  writeFileSync(join(sub, "agent-a2.jsonl"), say(`Shipped.\nlesson: [method universal] ${OTHER}`));
  return projects;
}
const godot = () =>
  project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
const cli = (root, projects, ...more) =>
  runCli(
    ["stage", "--transcripts", "--since", "2026-01-01", "--projects-dir", projects, ...more],
    root,
  );

test("dry run lists what would be staged and writes nothing", async () => {
  const root = godot();
  const ledger = readLedger(root).length;
  const out = await cli(root, transcripts(root), "--dry-run");
  assert.match(out.text, /2 lesson\(s\) would be staged/);
  assert.equal(readCandidates(root).length, 0);
  assert.equal(readLedger(root).length, ledger, "a dry run records no event");
});

test("backfill stages each subagent lesson once, attributed and session-bound", async () => {
  const root = godot();
  const projects = transcripts(root);
  const out = await cli(root, projects);
  assert.match(out.text, /staged 2/);
  const cs = readCandidates(root);
  assert.equal(cs.length, 2);
  const neutral = cs.find((c) => c.lesson === NEUTRAL);
  assert.equal(neutral.session, "s1", "the session id comes from the transcript path");
  assert.equal(neutral.proof !== "unproven", true, "proof binds to s1's own feature event");
  assert.equal(cs.find((c) => c.lesson === OTHER).role, "dani", "persona from the meta sidecar");
  const again = await cli(root, projects);
  assert.match(again.text, /staged 0/);
  assert.equal(readCandidates(root).length, 2, "already staged -> nothing new");
  const dry = await cli(root, projects, "--dry-run");
  assert.match(dry.text, /0 lesson\(s\) would be staged/);
});

test("--since filters each RECORD by its own timestamp, not the file's mtime", async () => {
  const root = godot();
  const projects = transcripts(root);
  // One freshly touched transcript holding an OLD record and a NEW one: only the new one is replayed.
  const sub = join(projects, sanitizedDirName(root), "s1", "subagents");
  const OLD = "Name the save slots by their date, because players recognise a day, not an index.";
  writeFileSync(
    join(sub, "agent-a1.jsonl"),
    say(`lesson: [method universal] ${OLD}`, "2025-06-01T00:00:00.000Z") +
      say(`lesson: [method universal] ${NEUTRAL}`) +
      say(`lesson: [method universal] ${OTHER}`, "not a time"),
  );
  writeFileSync(join(sub, "agent-a2.jsonl"), "");
  const out = await cli(root, projects);
  assert.match(out.text, /staged 1/);
  const [c] = readCandidates(root);
  assert.equal(c.lesson, NEUTRAL, "an old or undated record is never admitted");
  assert.equal(c.observedAt, TS, "the original observation time is kept");
  assert.notEqual(c.proposedAt, c.observedAt, "apart from the ingest time");
});

test("a restored or clock-skewed transcript (old mtime, new records) is still replayed", async () => {
  const root = godot();
  const projects = transcripts(root);
  const old = new Date("2025-06-01T00:00:00Z");
  for (const a of ["a1", "a2"])
    utimesSync(
      join(projects, sanitizedDirName(root), "s1", "subagents", `agent-${a}.jsonl`),
      old,
      old,
    );
  const out = await cli(root, projects);
  assert.match(out.text, /staged 2/, "the mtime admits or excludes nothing; record timestamps do");
});

test("stage refuses without --transcripts or a valid --since", async () => {
  const root = godot();
  await assert.rejects(async () => runCli(["stage"], root), /--transcripts/);
  await assert.rejects(
    async () => runCli(["stage", "--transcripts", "--since", "yesterday"], root),
    /--since/,
  );
});
