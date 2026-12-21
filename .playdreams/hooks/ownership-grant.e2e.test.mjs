// B19 integration: the REAL hook entrypoints over real stdin payloads, as Claude Code runs them —
// pretool-dispatch for Agent/Task dispatches and subagent writes (Write, NotebookEdit, Bash, Godot
// MCP), and ownership-grant.mjs for SubagentStop. A fake runtime layout supplies the transcript and
// the subagents/agent-<id>.meta.json sidecar that links a subagent to its dispatch.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const STORE = ".playdreams/var/state/ownership-grants";

// One project + one session. `spawn(agent, toolUseId)` writes the sidecar the runtime would.
function rig() {
  const root = makeTempDir("b19-e2e-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/state/active-track.json"),
    '{"track":"orchestrator"}\n',
  );
  mkdirSync(join(root, "scenes"));
  writeFileSync(join(root, "scenes/level.tscn"), "[gd_scene format=3]\n");
  const transcript = join(root, "tx", "sess1.jsonl");
  const subs = join(root, "tx", "sess1", "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(transcript, "");
  const env = { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root };
  const run = (hook, payload) =>
    execFileSync(process.execPath, [join(HOOKS, hook)], {
      windowsHide: true,
      cwd: root,
      env,
      input: JSON.stringify(payload),
    }).toString();
  const denied = (out) => (out.trim() ? JSON.parse(out).hookSpecificOutput : null);
  const ids = { session_id: "sess1", transcript_path: transcript };
  const dispatch = (toolUseId, prompt, tool_name = "Agent") =>
    run("pretool-dispatch.mjs", {
      tool_name,
      tool_use_id: toolUseId,
      ...ids,
      tool_input: { subagent_type: "general-purpose", description: "work", prompt },
    });
  const spawn = (agent, toolUseId) =>
    writeFileSync(join(subs, `agent-${agent}.meta.json`), JSON.stringify({ toolUseId }));
  const as = (agent, tool_name, tool_input) => ({
    tool_name,
    agent_id: agent,
    agent_type: "jen",
    ...ids,
    tool_input,
  });
  const write = (agent, file_path) =>
    denied(run("pretool-dispatch.mjs", as(agent, "Write", { file_path, content: "x" })));
  const stop = (agent) =>
    run("ownership-grant.mjs", {
      hook_event_name: "SubagentStop",
      agent_id: agent,
      ...ids,
      agent_transcript_path: join(subs, `agent-${agent}.jsonl`),
    });
  const record = (id) => join(root, STORE, `${id}.json`);
  return { root, run, denied, dispatch, spawn, as, write, stop, record };
}

test("E2E: Agent dispatch records; granted write passes; ungranted refused; SubagentStop clears", () => {
  const r = rig();
  assert.equal(r.dispatch("toolu_A", "go\nOWNERSHIP-GRANT: jen scripts/rooms/**\n"), "");
  assert.ok(existsSync(r.record("toolu_A")));
  r.spawn("a1", "toolu_A");
  assert.equal(r.write("a1", "scripts/rooms/gate_landing.txt"), null);
  assert.match(r.write("a1", "scripts/player.txt").permissionDecisionReason, /ownership/);
  r.stop("a1");
  assert.equal(existsSync(r.record("toolu_A")), false);
  assert.match(r.write("a1", "scripts/rooms/gate_landing.txt").permissionDecision, /deny/);
});

test("E2E: the legacy Task tool name records too; a malformed grant refuses the dispatch", () => {
  const r = rig();
  assert.equal(r.dispatch("toolu_T", "OWNERSHIP-GRANT: jen tests/visual/**", "Task"), "");
  assert.ok(existsSync(r.record("toolu_T")));
  const bad = r.denied(r.dispatch("toolu_X", "OWNERSHIP-GRANT: jen **"));
  assert.match(bad.permissionDecisionReason, /ownership-grant.*malformed/s);
  assert.equal(existsSync(r.record("toolu_X")), false);
});

test("E2E: malformed, future-dated or over-TTL grant records grant nothing", () => {
  const r = rig();
  r.dispatch("toolu_A", "OWNERSHIP-GRANT: jen scripts/rooms/**");
  r.spawn("a1", "toolu_A");
  const good = readFileSync(r.record("toolu_A"), "utf8");
  const target = "scripts/rooms/x.txt";
  writeFileSync(r.record("toolu_A"), "{broken");
  assert.ok(r.write("a1", target), "malformed JSON");
  const rec = JSON.parse(good);
  const future = new Date(Date.now() + 3600e3).toISOString();
  writeFileSync(r.record("toolu_A"), JSON.stringify({ ...rec, ts: future }));
  assert.ok(r.write("a1", target), "future ts");
  const longExp = new Date(Date.parse(rec.ts) + 30 * 24 * 3600e3).toISOString();
  writeFileSync(r.record("toolu_A"), JSON.stringify({ ...rec, expires: longExp }));
  assert.ok(r.write("a1", target), "expiry beyond TTL");
  writeFileSync(r.record("toolu_A"), good);
  assert.equal(r.write("a1", target), null, "the untouched record still works");
});

test("E2E: a subagent cannot write the grant store by any path; the main session is unaffected", () => {
  const r = rig();
  r.dispatch("toolu_A", "OWNERSHIP-GRANT: jen scripts/rooms/**");
  r.spawn("a1", "toolu_A");
  const reason = (p) => r.denied(r.run("pretool-dispatch.mjs", p))?.permissionDecisionReason ?? "";
  const store = `${STORE}/toolu_A.json`;
  assert.match(reason(r.as("a1", "Write", { file_path: store, content: "{}" })), /grant store/);
  assert.match(
    reason(
      r.as("a1", "Edit", { file_path: join(r.root, store), old_string: "a", new_string: "b" }),
    ),
    /grant store/,
  );
  assert.match(reason(r.as("a1", "NotebookEdit", { notebook_path: store })), /grant store/);
  assert.match(reason(r.as("a1", "Bash", { command: `cp x.json ${STORE}/` })), /grant store/);
  assert.match(
    reason(r.as("a1", "PowerShell", { command: `Set-Content ${store} '{}'` })),
    /grant store/,
  );
  const main = { tool_name: "Write", tool_input: { file_path: store, content: "{}" } };
  assert.doesNotMatch(reason(main), /grant store/);
});

test("E2E: a temp-dir junction into the project is refused; a plain temp write passes", () => {
  const r = rig();
  r.spawn("a1", "toolu_none");
  const link = join(makeTempDir("b19-junc-"), "link");
  symlinkSync(r.root, link, "junction");
  const bash = (command) =>
    r.denied(r.run("pretool-dispatch.mjs", r.as("a1", "Bash", { command })));
  const via = `${link.replaceAll("\\", "/")}/scripts/x.gd`;
  assert.ok(bash(`cat > ${via} <<EOF\nx\nEOF`), "junction write into the project");
  const plain = `${makeTempDir("b19-tmp-").replaceAll("\\", "/")}/probe.mjs`;
  assert.equal(bash(`cat > ${plain} <<EOF\nx\nEOF`), null);
});

test("E2E: a grant lifts a Godot MCP write refusal for its own dispatch only", () => {
  const r = rig();
  r.dispatch("toolu_A", "OWNERSHIP-GRANT: jen scenes/level.tscn");
  r.spawn("a1", "toolu_A");
  r.spawn("b1", "toolu_B");
  const mcp = (agent) =>
    r.denied(
      r.run(
        "pretool-dispatch.mjs",
        r.as(agent, "mcp__pd_godot_engineering__set_node_property", {
          project_path: r.root,
          scene_path: "scenes/level.tscn",
          node_path: ".",
          property: "x",
          value: "1",
        }),
      ),
    );
  assert.equal(mcp("a1"), null, "granted dispatch");
  assert.match(mcp("b1")?.permissionDecisionReason ?? "", /ownership/, "ungranted dispatch");
});

test("E2E: SubagentStop files the subagent's insight: lines, deduped, in the same process", () => {
  const r = rig();
  r.dispatch("toolu_A", "OWNERSHIP-GRANT: jen scenes/level.tscn");
  r.spawn("a1", "toolu_A");
  const tx = join(r.root, "tx", "sess1", "subagents", "agent-a1.jsonl");
  const text =
    "done\ninsight: [friction] wrapper lacks the export step\ninsight: [gotcha] gopeak needs an OS var";
  writeFileSync(
    tx,
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } })}\n`,
  );
  assert.equal(r.stop("a1"), "");
  assert.equal(existsSync(r.record("toolu_A")), false, "the grant is still cleared");
  r.stop("a1");
  const log = join(r.root, ".playdreams/var/tracking/harness-insights.jsonl");
  const rows = readFileSync(log, "utf8").split("\n").filter(Boolean).map(JSON.parse);
  assert.deepEqual(
    rows.map((x) => x.category),
    ["friction", "gotcha"],
  );
});
