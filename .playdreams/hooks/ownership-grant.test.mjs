import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import {
  clearGrant,
  dispatchIdFor,
  GRANT_TTL_MS,
  GRANTS_DIR,
  globToRegExp,
  grantsFor,
  isGrantStoreWrite,
  parseGrantLines,
  recordGrant,
} from "./ownership-grant.mjs";

// A fake Claude Code transcript layout: <tx>/<session>.jsonl + <tx>/<session>/subagents/agent-<id>.meta.json
function fakeRuntime(dir, session = "sess1") {
  const transcript = join(dir, `${session}.jsonl`);
  writeFileSync(transcript, "");
  const subs = join(dir, session, "subagents");
  mkdirSync(subs, { recursive: true });
  const spawn = (agentId, toolUseId) =>
    writeFileSync(join(subs, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId }));
  return { transcript, subs, spawn };
}

const dispatch = (prompt, extra = {}) => ({
  tool_name: "Task",
  tool_use_id: "toolu_A",
  session_id: "sess1",
  transcript_path: "/x/sess1.jsonl",
  tool_input: { prompt, description: "d", subagent_type: "jen" },
  ...extra,
});

test("parse: a whole-line grant outside fences is a grant", () => {
  const r = parseGrantLines(
    "do x\nOWNERSHIP-GRANT: jen scripts/rooms/**\n  OWNERSHIP-GRANT: jen tests/visual/**\n",
  );
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.grants, [
    { track: "jen", glob: "scripts/rooms/**" },
    { track: "jen", glob: "tests/visual/**" },
  ]);
});

test("parse: mentions, backticks, fences and the placeholder declare nothing", () => {
  for (const t of [
    "add an OWNERSHIP-GRANT: jen scripts/** line",
    "`OWNERSHIP-GRANT: jen scripts/rooms/**`",
    "```\nOWNERSHIP-GRANT: jen scripts/rooms/**\n```",
    "OWNERSHIP-GRANT: <track> <glob>",
    "ownership-grant: jen scripts/rooms/**",
  ]) {
    assert.deepEqual(parseGrantLines(t), { grants: [], errors: [] }, t);
  }
});

test("parse: malformed grant lines fail closed with an error", () => {
  for (const t of [
    "OWNERSHIP-GRANT: wizard scripts/**",
    "OWNERSHIP-GRANT: jen",
    "OWNERSHIP-GRANT: jen scripts/a scripts/b",
    "OWNERSHIP-GRANT: jen ../outside/**",
    "OWNERSHIP-GRANT: jen /abs/**",
    "OWNERSHIP-GRANT: jen C:/abs/**",
    "OWNERSHIP-GRANT: jen **",
    "OWNERSHIP-GRANT: jen **/*.gd",
    "OWNERSHIP-GRANT: jen scripts\\rooms\\x.gd",
  ]) {
    const r = parseGrantLines(t);
    assert.equal(r.grants.length, 0, t);
    assert.equal(r.errors.length, 1, t);
  }
});

test("glob matching: ** spans segments, * does not", () => {
  assert.ok(globToRegExp("scripts/rooms/**").test("scripts/rooms/a/b.gd"));
  assert.ok(globToRegExp("tests/**/*_shot*").test("tests/x_shot.gd"));
  assert.ok(globToRegExp("scripts/rooms/*.gd").test("scripts/rooms/gate_landing.gd"));
  assert.ok(!globToRegExp("scripts/rooms/*.gd").test("scripts/rooms/sub/x.gd"));
  assert.ok(!globToRegExp("scripts/rooms/**").test("scripts/roomsX/a.gd"));
});

test("recordGrant: keyed by tool_use_id; Task and Agent tool names both record", () => {
  const root = makeTempDir("grant-rec-");
  assert.equal(
    recordGrant(dispatch("OWNERSHIP-GRANT: jen scripts/rooms/**"), { root }).block,
    false,
  );
  assert.ok(existsSync(join(root, GRANTS_DIR, "toolu_A.json")));
  const agent = {
    ...dispatch("OWNERSHIP-GRANT: dev tests/**"),
    tool_name: "Agent",
    tool_use_id: "toolu_B",
  };
  assert.equal(recordGrant(agent, { root }).block, false);
  assert.ok(existsSync(join(root, GRANTS_DIR, "toolu_B.json")));
});

test("recordGrant: no grant line is a no-op; non-dispatch tools are ignored", () => {
  const root = makeTempDir("grant-noop-");
  assert.deepEqual(recordGrant(dispatch("just work"), { root }), { block: false });
  assert.deepEqual(
    recordGrant(
      { tool_name: "Write", tool_input: { prompt: "OWNERSHIP-GRANT: jen a/**" } },
      { root },
    ),
    { block: false },
  );
  assert.equal(existsSync(join(root, GRANTS_DIR)), false);
});

test("recordGrant: malformed, subagent-issued, or unkeyable grants refuse the dispatch", () => {
  const root = makeTempDir("grant-bad-");
  assert.equal(recordGrant(dispatch("OWNERSHIP-GRANT: jen **"), { root }).block, true);
  assert.equal(
    recordGrant(dispatch("OWNERSHIP-GRANT: jen a/**", { agent_id: "x1" }), { root }).block,
    true,
  );
  assert.equal(
    recordGrant(dispatch("OWNERSHIP-GRANT: jen a/**", { tool_use_id: undefined }), { root }).block,
    true,
  );
  assert.equal(
    recordGrant(dispatch("OWNERSHIP-GRANT: jen a/**", { tool_use_id: "../x" }), { root }).block,
    true,
  );
  // unbindable: no session or transcript to bind the record to
  for (const k of ["session_id", "transcript_path"])
    assert.equal(
      recordGrant(dispatch("OWNERSHIP-GRANT: jen a/**", { [k]: undefined }), { root }).block,
      true,
      k,
    );
  assert.equal(existsSync(join(root, GRANTS_DIR)), false);
});

test("dispatchIdFor: agent_id -> tool_use_id via the meta sidecar (both transcript shapes)", () => {
  const rt = fakeRuntime(makeTempDir("grant-meta-"));
  rt.spawn("a1", "toolu_A");
  assert.equal(dispatchIdFor({ agent_id: "a1", transcript_path: rt.transcript }), "toolu_A");
  assert.equal(dispatchIdFor({ agent_id: "agent-a1", transcript_path: rt.transcript }), "toolu_A");
  const own = join(rt.subs, "agent-a1.jsonl");
  assert.equal(dispatchIdFor({ agent_id: "a1", transcript_path: own }), "toolu_A");
  assert.equal(dispatchIdFor({ agent_id: "a1", agent_transcript_path: own }), "toolu_A");
  // unknowable -> null
  assert.equal(dispatchIdFor({ transcript_path: rt.transcript }), null);
  assert.equal(dispatchIdFor({ agent_id: "zz", transcript_path: rt.transcript }), null);
  assert.equal(dispatchIdFor({ agent_id: "../a1", transcript_path: rt.transcript }), null);
  assert.equal(dispatchIdFor({ agent_id: "a1" }), null);
});

// A granted runtime: dispatch A (agent a1) and B (agent b1) in session sess1.
function granted(prefix, now = Date.now()) {
  const root = makeTempDir(`${prefix}-`);
  const rt = fakeRuntime(makeTempDir(`${prefix}-rt-`));
  rt.spawn("a1", "toolu_A");
  rt.spawn("b1", "toolu_B");
  const at = { transcript_path: rt.transcript };
  recordGrant(dispatch("OWNERSHIP-GRANT: jen scripts/rooms/**", at), { root, now });
  recordGrant(dispatch("OWNERSHIP-GRANT: jen tests/visual/**", { ...at, tool_use_id: "toolu_B" }), {
    root,
    now,
  });
  const inAgent = (id) => ({ agent_id: id, session_id: "sess1", transcript_path: rt.transcript });
  const file = (id) => join(root, GRANTS_DIR, `${id}.json`);
  const edit = (id, fn) => {
    const rec = JSON.parse(readFileSync(file(id), "utf8"));
    writeFileSync(file(id), JSON.stringify(fn(rec)));
  };
  return { root, rt, inAgent, file, edit, now };
}

test("grantsFor: only the dispatch's own grant; main session gets none; TTL expires it", () => {
  const g = granted("grant-for");
  const { root, now } = g;
  assert.deepEqual(grantsFor(g.inAgent("a1"), { root, now }), [
    { track: "jen", glob: "scripts/rooms/**" },
  ]);
  assert.deepEqual(grantsFor(g.inAgent("b1"), { root, now }), [
    { track: "jen", glob: "tests/visual/**" },
  ]);
  assert.deepEqual(grantsFor({ transcript_path: g.rt.transcript }, { root, now }), []);
  assert.deepEqual(grantsFor(g.inAgent("a1"), { root, now: now + GRANT_TTL_MS + 1 }), []);
});

test("grantsFor: a record is bound to its session and transcript", () => {
  const g = granted("grant-bind");
  const { root } = g;
  assert.deepEqual(grantsFor({ ...g.inAgent("a1"), session_id: "other" }, { root }), []);
  assert.deepEqual(grantsFor({ ...g.inAgent("a1"), session_id: undefined }, { root }), []);
  g.edit("toolu_A", (r) => ({ ...r, transcriptPath: "/elsewhere/sess1.jsonl" }));
  assert.deepEqual(grantsFor(g.inAgent("a1"), { root }), []);
});

test("grantsFor: malformed or tampered records grant nothing", () => {
  const g = granted("grant-tamper");
  const { root, now } = g;
  writeFileSync(g.file("toolu_A"), "{not json");
  assert.deepEqual(grantsFor(g.inAgent("a1"), { root, now }), []);
  const future = new Date(now + 10 * 60 * 1000).toISOString();
  g.edit("toolu_B", (r) => ({ ...r, ts: future }));
  assert.deepEqual(grantsFor(g.inAgent("b1"), { root, now }), []);
  const h = granted("grant-tamper2");
  h.edit("toolu_A", (r) => ({ ...r, expires: new Date(h.now + 2 * GRANT_TTL_MS).toISOString() }));
  assert.deepEqual(grantsFor(h.inAgent("a1"), { root: h.root, now: h.now }), []);
  h.edit("toolu_B", (r) => ({ ...r, toolUseId: "toolu_A" }));
  assert.deepEqual(grantsFor(h.inAgent("b1"), { root: h.root, now: h.now }), []);
  h.edit("toolu_B", (r) => ({
    ...r,
    toolUseId: "toolu_B",
    grants: [{ track: "jen", glob: "**" }],
  }));
  assert.deepEqual(grantsFor(h.inAgent("b1"), { root: h.root, now: h.now }), []);
});

test("clearGrant (SubagentStop): clears only the stopping dispatch's grant", () => {
  const g = granted("grant-clear");
  const { root } = g;
  const stopA = {
    hook_event_name: "SubagentStop",
    agent_id: "a1",
    session_id: "sess1",
    transcript_path: g.rt.transcript,
    agent_transcript_path: join(g.rt.subs, "agent-a1.jsonl"),
  };
  assert.equal(clearGrant(stopA, { root }), true);
  assert.deepEqual(grantsFor(g.inAgent("a1"), { root }), []);
  assert.deepEqual(grantsFor(g.inAgent("b1"), { root }), [
    { track: "jen", glob: "tests/visual/**" },
  ]);
  assert.equal(clearGrant({ hook_event_name: "SubagentStop" }, { root }), false);
});

test("isGrantStoreWrite: a subagent may not touch the grant store by any write path", () => {
  const store = `${GRANTS_DIR}/toolu_A.json`;
  const sub = (p) => ({ agent_id: "a1", ...p });
  assert.equal(
    isGrantStoreWrite(sub({ tool_name: "Write", tool_input: { file_path: store } })),
    true,
  );
  const nb = { tool_name: "NotebookEdit", tool_input: { notebook_path: store } };
  assert.equal(isGrantStoreWrite(sub(nb)), true);
  const abs = { tool_name: "Edit", tool_input: { file_path: join(process.cwd(), store) } };
  assert.equal(isGrantStoreWrite(sub(abs)), true);
  for (const command of [
    `echo {} > ${store}`,
    `cp x.json ${GRANTS_DIR}/`,
    "rm -rf .playdreams/var/state/Ownership-Grants",
  ])
    assert.equal(
      isGrantStoreWrite(sub({ tool_name: "Bash", tool_input: { command } })),
      true,
      command,
    );
  const psw = { tool_name: "PowerShell", tool_input: { command: `Set-Content ${store} x` } };
  assert.equal(isGrantStoreWrite(sub(psw)), true);
  // the main session, and unrelated paths, are not affected
  assert.equal(isGrantStoreWrite({ tool_name: "Write", tool_input: { file_path: store } }), false);
  assert.equal(
    isGrantStoreWrite(sub({ tool_name: "Write", tool_input: { file_path: "docs/x.md" } })),
    false,
  );
});
