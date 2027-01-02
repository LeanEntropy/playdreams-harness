// PROBE RECORD (2026-11-30, Codex 2.1.332) — does a SubagentStart hook's `additionalContext`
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
// Re-probe on a major Codex upgrade.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { run as contractCli } from "../scripts/feature-contract.mjs";
import { BRIEF_ENV, briefOpen } from "../scripts/lib/implementer-brief.mjs";
import { taskOf } from "../scripts/lib/memory-select.mjs";
import { personaIds } from "../scripts/lib/roles.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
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
      `# Log\n\n## 1. GDD puzzle rules — 2026-08-01\n\n> A committed ${dir} record.\n`,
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
    const p = dispatchOf(a, "write the GDD puzzle rules");
    assert.deepEqual(decide(p, { root, now: NOW }), { block: false }, "input never rewritten");
    recordPending(p, { root });
    const d = start(a, root);
    assert.equal(d.agent, a);
    const task = taskOf(p.tool_input);
    assert.equal(d.additionalContext, gatherSources(a, { root, now: NOW, task }).block);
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
  recordPending(dispatchOf("civi", `work\n\n${block}`), { root });
  recordPending(dispatchOf("jen", "art"), { root });
  assert.deepEqual(start("civi", root), { agent: null }, "oldest civi entry: carried");
  recordPending(dispatchOf("civi", "work"), { root });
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

test("a feature-contract context rides the pending entry: before a persona's memory, alone for any other type", () => {
  const root = fixtureRoot();
  const ctx = "=== FEATURE CONTRACT (test) ===";
  recordPending(dispatchOf("civi", "x"), { root, context: [ctx] });
  const c = start("civi", root);
  assert.equal(c.agent, "civi");
  assert.equal(c.additionalContext, `${ctx}\n\n${gatherSources("civi", { root, now: NOW }).block}`);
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

// The notice is the child's only way back to its instructions, so its commands are taken from the
// text and run: a renamed script, subcommand or flag fails here.
const REPO = fileURLToPath(new URL("../..", import.meta.url));
const noteCommands = () => [...AMBIGUOUS_NOTE.matchAll(/`node ([^`]+)`/g)].map((m) => m[1]);
function runNoted(command, cwd) {
  const [script, ...args] = command.split(" ");
  return execFileSync(process.execPath, [join(REPO, script), ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: { ...spawnEnvForTests(), HARNESS_TELEMETRY: "0", [BRIEF_ENV]: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function addContract(root, id, words) {
  mkdirSync(join(root, "docs/features"), { recursive: true });
  const cli = (...args) => {
    const r = contractCli(args, { cwd: root });
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  const src = ["--date", "2026-10-01", "--source", "thread:a"];
  const prov = ["--provenance", "restated", "--note", "test fixture"];
  cli("add", "--feature", id, "--quote", words, ...src, ...prov);
  cli("clause", "--feature", id, "--rule", "R1", "--expect", words);
  return cli("render", id);
}

test("two features started together: the notice's own command gives each child its contract", () => {
  const root = fixtureRoot();
  const words = { "F-ALPHA": "The door opens left.", "F-BETA": "The lamp stays lit." };
  const prompts = Object.keys(words).map((id) => `ROLE: impl\nFEATURE: ${id}\n`);
  prompts.forEach((prompt, i) => {
    const id = Object.keys(words)[i];
    const context = [addContract(root, id, words[id])];
    recordPending(dispatchOf("general-purpose", prompt), { root, now: Date.now() + i, context });
  });
  const render = noteCommands().filter((c) => c.includes("<ID>"));
  assert.equal(render.length, 1, "one contract command, its ID left to the child");
  for (const prompt of prompts) {
    const note = start("general-purpose", root).additionalContext;
    assert.ok(note.startsWith(AMBIGUOUS_NOTE), "instructions first, memory after");
    for (const w of Object.values(words)) assert.ok(!note.includes(w), "no contract by guess");
    assert.doesNotMatch(note, /F-ALPHA|F-BETA/, "the notice never names a feature");
    const id = /^FEATURE: (\S+)$/m.exec(prompt)[1];
    const out = runNoted(render[0].replace("<ID>", id), root);
    for (const [other, w] of Object.entries(words))
      assert.equal(out.includes(w), other === id, `${id}: ${other}'s words`);
  }
});

test("the generated agents: each start gets its own contract; two at once are told to fetch only that", () => {
  const root = fixtureRoot();
  const t0 = Date.now();
  const send = (type, prompt, ctx, i) => {
    const d = dispatchOf(type, prompt);
    recordPending(d, { root, now: t0 + i, context: ctx ? [ctx] : [] });
    return d;
  };
  // An implementer, a reviewer and a research child started together.
  send("pd-implementer", "ROLE: impl\nFEATURE: A", "CONTRACT-A", 0);
  send("pd-reviewer", "ROLE: impl\nAUTHORED-BY: opus\nFEATURE: B", "CONTRACT-B", 1);
  send("general-purpose", "find it", "", 2);
  assert.match(start("pd-reviewer", root).additionalContext, /^CONTRACT-B/);
  assert.match(start("pd-implementer", root).additionalContext, /^CONTRACT-A/);
  assert.deepEqual(start("general-purpose", root), { agent: null });
  // Two of one type with different contracts: no guess, and no command for a brief they already have.
  send("pd-implementer", "ROLE: impl\nFEATURE: A", "CONTRACT-A", 3);
  send("pd-implementer", "ROLE: impl\nFEATURE: B", "CONTRACT-B", 4);
  for (let i = 0; i < 2; i++) {
    const note = start("pd-implementer", root).additionalContext;
    assert.match(note, /feature-contract\.mjs render <ID>/);
    assert.doesNotMatch(note, /implementer-brief\.mjs|CONTRACT-/);
  }
  // A start that was cancelled leaves nothing for the next one.
  const cancelled = send("pd-implementer", "ROLE: impl\nFEATURE: A", "CONTRACT-A", 5);
  assert.equal(dropPending(cancelled, { root }), true);
  send("pd-implementer", "ROLE: impl\nFEATURE: B", "CONTRACT-B", 6);
  assert.match(start("pd-implementer", root).additionalContext, /^CONTRACT-B/);
});

test("parallel starts with different tasks: general memory and the lookup, never another's", () => {
  const root = fixtureRoot();
  const t0 = Date.now();
  const log = "# Log\n\n## Shop prices\n\n> SHOP-WORDS\n\n## Map path\n\n> MAP-WORDS\n";
  writeFileSync(join(root, ".playdreams/var/jen/art-log.md"), log);
  const send = (prompt, i) =>
    recordPending(dispatchOf("jen", prompt), { root, now: t0 + i, context: ["SAME BRIEF"] });
  send("draw the shop prices", 0);
  send("draw the map path", 1);
  for (let i = 0; i < 2; i++) {
    const { additionalContext: text } = start("jen", root);
    assert.match(text, /^SAME BRIEF/, "what they share still arrives");
    assert.doesNotMatch(text, /SHOP-WORDS|MAP-WORDS/);
    assert.match(text, /agent-memory\.mjs find/);
  }
  // A dispatch recorded while a mixed start is still open is not told apart from it either.
  send("draw the shop prices", 2);
  send("draw the map path", 3);
  start("jen", root);
  send("draw the shop prices", 4);
  for (let i = 0; i < 2; i++) assert.doesNotMatch(start("jen", root).additionalContext, /-WORDS/);
  send("draw the shop prices", 5);
  assert.match(start("jen", root).additionalContext, /SHOP-WORDS/, "alone again: its own memory");
});

test("the notice's brief commands print the implementer and the reviewer brief", () => {
  for (const marker of ["`ROLE: impl`", "`BRIEF: reviewer`", "`FEATURE: <ID>`"])
    assert.ok(AMBIGUOUS_NOTE.includes(marker), marker);
  const briefs = noteCommands().filter((c) => c.includes("implementer-brief"));
  const outs = briefs.map((c) => [c.includes("--kind reviewer"), runNoted(c, REPO)]);
  assert.deepEqual(outs.map(([rev]) => rev).sort(), [false, true]);
  for (const [rev, out] of outs)
    assert.ok(out.startsWith(briefOpen(rev ? "reviewer" : "implementer")));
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
