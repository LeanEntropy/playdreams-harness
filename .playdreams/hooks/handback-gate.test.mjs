// SubagentStop hand-back gate: decideHandback in-process, then the REAL SubagentStop entrypoint
// (ownership-grant.mjs) over stdin, as Claude Code runs it, with a fake subagent transcript.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TEMPLATE } from "../scripts/lib/handback-block.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { BLOCKS_DIR, decideHandback, FLAGS_FILE, MAX_BLOCKS } from "./handback-gate.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const COMPLETE =
  "Fixed.\n\nRESULT:\nstatus: done\nartifacts: scripts/a.gd\nevidence: tests/test_a.gd 4/4 pass\nquestions: none";

// One project; `agent(id, prompt, finalText)` writes the subagent transcript the runtime would.
function rig() {
  const root = makeTempDir("handback-gate-");
  const subs = join(root, "tx", "sess1", "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(join(root, "tx", "sess1.jsonl"), "");
  const agent = (id, prompt, finalText) => {
    const tp = join(subs, `agent-${id}.jsonl`);
    const lines = [{ type: "user", message: { role: "user", content: prompt } }];
    if (finalText !== undefined)
      lines.push({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: finalText }] },
      });
    writeFileSync(tp, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    return {
      session_id: "sess1",
      transcript_path: join(root, "tx", "sess1.jsonl"),
      agent_id: id,
      agent_type: "general-purpose",
      agent_transcript_path: tp,
      hook_event_name: "SubagentStop",
    };
  };
  return { root, agent };
}

const IMPL = "Build the pause menu.\nROLE: impl\n";

test("a plain subagent (no ROLE:/HANDBACK: line) is never checked", () => {
  const { root, agent } = rig();
  assert.equal(decideHandback(agent("a1", "Find the config loader.", ""), { root }).action, "skip");
  assert.equal(decideHandback({ agent_id: "x" }, { root }).action, "skip"); // unreadable transcript
  assert.equal(decideHandback({}, { root }).action, "skip"); // the main session
});

test("negative control: a placeholder return is rejected with a fix-it message", () => {
  const { root, agent } = rig();
  const d = decideHandback(agent("a2", IMPL, `Done.\n${TEMPLATE}`), { root });
  assert.equal(d.action, "block");
  assert.match(d.reason, /Hand-back rejected: .*still a placeholder/);
  assert.match(
    d.reason,
    /your FULL report in this final message, with the RESULT block appended at its end/,
  );
  assert.ok(d.reason.includes(TEMPLATE));
});

test("negative control: an idle return with no report is flagged", () => {
  const { root, agent } = rig();
  const d = decideHandback(agent("a3", IMPL, "On it — starting now."), { root });
  assert.equal(d.action, "block");
  assert.match(d.reason, /idle acknowledgement/);
  assert.equal(decideHandback(agent("a3b", IMPL), { root }).result.kind, "empty");
});

test("a complete block passes; so does one sent only via SubagentHandback", () => {
  const { root, agent } = rig();
  assert.equal(decideHandback(agent("a4", IMPL, COMPLETE), { root }).action, "allow");
  const p = agent("a5", "HANDBACK: required\nresearch it", "Report sent.");
  const handback = {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", name: "SubagentHandback", input: { message: COMPLETE } }],
    },
  };
  writeFileSync(p.agent_transcript_path, `${JSON.stringify(handback)}\n`, { flag: "a" });
  assert.equal(decideHandback(p, { root }).action, "allow");
});

test("no loop: stop_hook_active and the per-agent cap let it through, flagged", () => {
  const { root, agent } = rig();
  const p = agent("a6", IMPL, "ok");
  const again = decideHandback({ ...p, stop_hook_active: true }, { root });
  assert.equal(again.action, "flag");
  // A runtime that never sends the flag: MAX_BLOCKS blocks, then flags.
  const seen = [];
  for (let i = 0; i < MAX_BLOCKS + 2; i++) seen.push(decideHandback(p, { root }).action);
  assert.deepEqual(seen, [...Array(MAX_BLOCKS).fill("block"), "flag", "flag"]);
  assert.ok(existsSync(join(root, BLOCKS_DIR, "a6.json")));
  const rows = readFileSync(join(root, FLAGS_FILE), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].why, "stop_hook_active");
  assert.equal(rows[1].why, "block cap");
});

test("the real SubagentStop entrypoint blocks, flags and passes over stdin", () => {
  const { root, agent } = rig();
  const env = { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root };
  const run = (payload) =>
    execFileSync(process.execPath, [join(HOOKS, "ownership-grant.mjs")], {
      windowsHide: true,
      cwd: root,
      env,
      input: JSON.stringify(payload),
    }).toString();
  const out = JSON.parse(run(agent("e1", IMPL, "Will do.")));
  assert.equal(out.decision, "block");
  assert.match(out.reason, /RESULT:/);
  const flagged = JSON.parse(run({ ...agent("e2", IMPL, "Will do."), stop_hook_active: true }));
  assert.match(flagged.systemMessage, /without a complete RESULT block/);
  assert.equal(run(agent("e3", IMPL, COMPLETE)).trim(), "");
  assert.equal(run(agent("e4", "List the hooks.", "Will do.")).trim(), "");
});

// Phase 2.3: the worker's hand-back status is recorded as a CLAIM on its attempt, never a verdict.
test("recordAttemptClaim writes the claim row keyed to the dispatch; a block records nothing", async () => {
  const { recordAttemptClaim } = await import("./handback-gate.mjs");
  const rows = [];
  const append = (e) => rows.push(e);
  const payload = { agent_id: "a1", agent_type: "jen" };
  const allow = { action: "allow", result: { block: { status: "done" } } };
  const e = await recordAttemptClaim(payload, allow, "toolu_7", { append });
  assert.equal(e.phase, "stop");
  assert.equal(e.attemptId, "toolu_7");
  assert.equal(e.claimed, "done");
  assert.equal(e.outcome, "unverified", "a claim is never a pass");
  assert.equal(await recordAttemptClaim(payload, { action: "block" }, "toolu_7", { append }), null);
  assert.equal(await recordAttemptClaim(payload, allow, null, { append }), null, "no dispatch id");
  assert.equal(rows.length, 1);
});

// Real transcripts (format survey): a fork starts with a fork-context-ref record and carries its
// directive beside a tool_result; a compacted one starts with a compact_boundary; internal agents
// start with progress/attachment records.
test("leading metadata records (fork, compaction, progress) never hide a declared prompt", () => {
  const { root } = rig();
  const user = (content, extra = {}) => ({
    type: "user",
    message: { role: "user", content },
    ...extra,
  });
  const asst = (content) => ({ type: "assistant", message: { role: "assistant", content } });
  const shapes = {
    fork: [
      { type: "fork-context-ref" },
      asst([{ type: "tool_use" }]),
      user([
        { type: "tool_result", content: "ctx" },
        { type: "text", text: IMPL },
      ]),
    ],
    progress: [{ type: "progress" }, { type: "attachment" }, user(IMPL)],
    compacted: [
      { type: "system", subtype: "compact_boundary" },
      user(IMPL, { isCompactSummary: true }),
    ],
    metaFirst: [user("<meta/>", { isMeta: true }), user(IMPL)],
  };
  for (const [name, recs] of Object.entries(shapes)) {
    const tp = join(root, `${name}.jsonl`);
    const all = [...recs, asst([{ type: "text", text: "ok" }])];
    writeFileSync(tp, `${all.map((r) => JSON.stringify(r)).join("\n")}\n`);
    const d = decideHandback({ agent_id: `m-${name}`, agent_transcript_path: tp }, { root });
    assert.equal(d.action, "block", name);
  }
});
