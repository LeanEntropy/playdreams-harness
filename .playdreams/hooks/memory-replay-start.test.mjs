// PROBE RECORD (2026-11-30, Claude Code 2.1.332) — does a SubagentStart hook's `additionalContext`
// reach the SUBAGENT, in auto mode? YES, by direct observation. Throwaway project, headless
// `claude -p --model haiku --setting-sources project --permission-mode auto`; its only hooks: a
// SubagentStart hook returning
//   {"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"…codeword ZEBRA-9182…"}}
// and a logging-only PreToolUse(Task|Agent). The orchestrator dispatched a custom persona agent and a
// general-purpose agent (each hook-supplied a different codeword) with UNCHANGED tool input; both
// Agent calls ran in auto mode and each subagent replied its own codeword, which nothing else
// supplied. The subagent transcript records the hook stdout as a `hook_success` attachment. Payload
// facts the design rests on: SubagentStart carries session_id, agent_id, agent_type — no prompt, no
// tool_use_id — and the subagent's sidecar meta.json / transcript did NOT exist yet when the hook
// ran, so the PreToolUse side must record which memory the dispatch needs (recordPending).
// The CLI's own hook schema agrees: `SubagentStart: { additionalContext?: string }`.
// Re-probe on a major Claude Code upgrade.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { personaIds } from "../scripts/lib/roles.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { gatherSources } from "../scripts/memory-replay.mjs";
import { decide } from "./memory-replay-gate.mjs";
import {
  AMBIGUOUS_NOTE,
  dropPending,
  onSubagentStart,
  PENDING_DIR,
  PENDING_TTL_MS,
  PINS_DIR,
  recordPending,
  startPayload,
} from "./memory-replay-start.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

const NOW = "2026-09-22";
const HOOK = fileURLToPath(new URL("./memory-replay-start.mjs", import.meta.url));

function fixtureRoot() {
  const root = makeTempDir("replay-start-");
  for (const [dir, file] of [
    ["civi", "design-log.md"],
    ["jen", "art-log.md"],
    ["dani", "growth-log.md"],
  ]) {
    mkdirSync(join(root, ".playdreams/var", dir), { recursive: true });
    writeFileSync(
      join(root, ".playdreams/var", dir, file),
      `# Log\n\n## 1. Lesson — 2026-08-01\n\n> A committed ${dir} record.\n`,
    );
  }
  return root;
}
const dispatchOf = (subagent_type, prompt, extra = {}) => ({
  tool_name: "Agent",
  session_id: "s1",
  tool_use_id: `toolu_${Math.random().toString(36).slice(2, 10)}`,
  tool_input: { subagent_type, prompt },
  ...extra,
});
const start = (agent_type, root, o = {}) =>
  onSubagentStart({ session_id: "s1", agent_id: "a1", agent_type }, { root, today: NOW, ...o });

test("ACCEPTANCE: civi and jen dispatches keep their input AND their subagent gets its memory", () => {
  const root = fixtureRoot();
  for (const a of ["civi", "jen"]) {
    const p = dispatchOf(a, "write the GDD");
    assert.deepEqual(decide(p, { root, now: NOW }), { block: false }, "input never rewritten");
    recordPending(p, { root });
    const d = start(a, root);
    assert.equal(d.agent, a);
    assert.equal(d.additionalContext, gatherSources(a, { root, now: NOW }).block);
    assert.match(d.additionalContext, new RegExp(`A committed ${a} record`));
  }
});

test("a persona subagent with no pending entry still gets its own block (fallback)", () => {
  const root = fixtureRoot();
  for (const a of personaIds()) assert.ok(start(a, root).additionalContext?.includes(a));
});

test("a non-persona subagent gets memory only when its dispatch declared a role", () => {
  const root = fixtureRoot();
  assert.deepEqual(start("general-purpose", root), { agent: null }, "no entry: nothing");
  recordPending(dispatchOf("general-purpose", "just do it"), { root });
  assert.deepEqual(start("general-purpose", root), { agent: null }, "no role line: nothing");
  recordPending(dispatchOf("general-purpose", "x\nROLE: impl\n"), { root });
  assert.equal(start("general-purpose", root).agent, "engineering");
});

test("FIFO per session + agent_type; a carried (pasted) block is never delivered twice", () => {
  const root = fixtureRoot();
  const { block } = gatherSources("civi", { root, now: NOW });
  recordPending(dispatchOf("civi", `work\n\n${block}`), { root, now: Date.now() - 2 });
  recordPending(dispatchOf("civi", "work"), { root, now: Date.now() - 1 });
  recordPending(dispatchOf("jen", "art"), { root });
  assert.deepEqual(start("civi", root), { agent: null }, "oldest civi entry: carried");
  assert.equal(start("civi", root).agent, "civi", "next civi entry: delivered");
  assert.equal(start("jen", root).agent, "jen");
  // Another session's entry is never claimed.
  recordPending(dispatchOf("general-purpose", "ROLE: impl", { session_id: "s2" }), { root });
  assert.deepEqual(start("general-purpose", root), { agent: null });
});

test("an expired entry is pruned and ignored; plugin agent types are file-name safe", () => {
  const root = fixtureRoot();
  const old = Date.now() - PENDING_TTL_MS - 1000;
  recordPending(dispatchOf("general-purpose", "ROLE: impl"), { root, now: old });
  assert.deepEqual(start("general-purpose", root), { agent: null });
  recordPending(dispatchOf("code-simplifier:code-simplifier", "ROLE: impl"), { root });
  assert.equal(start("code-simplifier:code-simplifier", root).agent, "engineering");
  assert.equal(existsSync(join(root, PENDING_DIR, "s1")), false, "drained session dir removed");
});

test("recordPending ignores non-dispatch tools and unsafe session ids; nothing ever throws", () => {
  const root = fixtureRoot();
  assert.deepEqual(recordPending({ tool_name: "Write", session_id: "s1" }, { root }), {
    block: false,
  });
  recordPending(dispatchOf("civi", "x", { session_id: "../evil" }), { root });
  assert.equal(existsSync(join(root, PENDING_DIR)), false);
  assert.doesNotThrow(() => onSubagentStart(undefined));
  assert.deepEqual(onSubagentStart({ agent_type: 7 }, { root }), { agent: null });
});

test("COVERAGE: the real dispatcher records the pending entry and never rewrites the input", () => {
  // Through pretool-dispatch (repo root): the memory core is last, so an allowed dispatch records.
  const sid = `test-${process.pid}-${Date.now()}`;
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  for (const a of ["civi", "jen"]) {
    const r = dispatch(dispatchOf(a, "build X", { session_id: sid, tool_name: "Task" }));
    assert.equal(r.block, false);
    assert.equal(r.updatedInput, undefined, `${a}: the Task/Agent input is never rewritten`);
    const d = onSubagentStart({ session_id: sid, agent_type: a }, { root: repo });
    assert.equal(d.agent, a, `${a}: the pending entry is claimed`);
  }
  assert.equal(existsSync(join(repo, PENDING_DIR, sid)), false, "nothing left behind");
});

test("the entrypoint writes the SubagentStart additionalContext payload (and stays silent otherwise)", () => {
  const run = (payload) =>
    execFileSync(process.execPath, [HOOK], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, HARNESS_TELEMETRY: "0" },
    });
  const out = JSON.parse(run({ session_id: "s-entry", agent_id: "a", agent_type: "jen" }));
  assert.deepEqual(Object.keys(out.hookSpecificOutput).sort(), [
    "additionalContext",
    "hookEventName",
  ]);
  assert.equal(out.hookSpecificOutput.hookEventName, "SubagentStart");
  assert.match(out.hookSpecificOutput.additionalContext, /=== AGENT MEMORY/);
  assert.deepEqual(out, startPayload(out.hookSpecificOutput.additionalContext));
  assert.equal(run({ session_id: "s-entry", agent_id: "b", agent_type: "Explore" }), "");
  assert.equal(run("not json"), "");
});

test("a feature-contract context rides the pending entry: after a persona's memory, alone for any other type", () => {
  const root = fixtureRoot();
  const ctx = "=== FEATURE CONTRACT (test) ===";
  recordPending(dispatchOf("civi", "x"), { root, context: [ctx] });
  const c = start("civi", root);
  assert.equal(c.agent, "civi");
  assert.equal(c.additionalContext, `${gatherSources("civi", { root, now: NOW }).block}\n\n${ctx}`);
  recordPending(dispatchOf("general-purpose", "x"), { root, context: [ctx] });
  assert.deepEqual(start("general-purpose", root), { agent: null, additionalContext: ctx });
  const lost = recordPending(dispatchOf("general-purpose", "x", { session_id: "" }), {
    root,
    context: [ctx],
  });
  assert.equal(lost.warn, true, "a contract that cannot be queued is said, never silent");
  assert.match(lost.reason, /NOT queued/);
});

// REVIEW FINDING (A/B swap): SubagentStart carries no dispatch identity, so FIFO pairing handed
// dispatch B the contract queued for A when B started first, then A got B's. Now the claim refuses.
test("A/B swap: two different queued contracts are never delivered by guess", () => {
  const root = fixtureRoot();
  const t0 = Date.now();
  const a = dispatchOf("general-purpose", "FEATURE: A");
  const b = dispatchOf("general-purpose", "FEATURE: B");
  recordPending(a, { root, now: t0, context: ["CONTRACT-A"], pins: [{ feature: "A" }] });
  recordPending(b, { root, now: t0 + 1, context: ["CONTRACT-B"], pins: [{ feature: "B" }] });
  // B's subagent starts first, then A's: neither may receive the other's contract.
  const first = start("general-purpose", root);
  const second = start("general-purpose", root);
  for (const d of [first, second]) {
    assert.equal(d.additionalContext, AMBIGUOUS_NOTE);
    assert.doesNotMatch(d.additionalContext, /CONTRACT-[AB]/);
  }
  for (const p of [a, b])
    assert.equal(existsSync(join(root, PINS_DIR, `${p.tool_use_id}.json`)), false, "no false pin");
  assert.equal(existsSync(join(root, PENDING_DIR, "s1", "general-purpose")), false, "all claimed");
});

test("A/B with identical entries still deliver (either pairing is correct)", () => {
  const root = fixtureRoot();
  const t0 = Date.now();
  recordPending(dispatchOf("general-purpose", "x"), { root, now: t0, context: ["SAME"] });
  recordPending(dispatchOf("general-purpose", "x"), { root, now: t0 + 1, context: ["SAME"] });
  assert.equal(start("general-purpose", root).additionalContext, "SAME");
  assert.equal(start("general-purpose", root).additionalContext, "SAME");
});

test("a dispatch that fails before starting has its pending entry dropped (PostToolUseFailure)", () => {
  const root = fixtureRoot();
  const t0 = Date.now();
  const a = dispatchOf("general-purpose", "FEATURE: A");
  recordPending(a, { root, now: t0, context: ["CONTRACT-A"], pins: [{ feature: "A" }] });
  assert.equal(dropPending(a, { root }), true);
  assert.equal(existsSync(join(root, PINS_DIR, `${a.tool_use_id}.json`)), false);
  recordPending(dispatchOf("general-purpose", "FEATURE: B"), {
    root,
    now: t0 + 1,
    context: ["CONTRACT-B"],
  });
  assert.equal(start("general-purpose", root).additionalContext, "CONTRACT-B");
  assert.equal(dropPending({ tool_name: "Read" }, { root }), false);
});
