// The memory CLI, the owner's gate words, what an update brings over, and that none of it leaves.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runMemory } from "./agent-memory.mjs";
import { memoryRel, readMemory } from "./lib/agent-memory.mjs";
import { importPast, rememberGates } from "./lib/memory-past.mjs";
import { taskOf } from "./lib/memory-select.mjs";
import { MEMORY_PROMPTS_REL, recordPrompt } from "./lib/owner-prompts.mjs";
import { collectEntries, STREAMS } from "./lib/telemetry-streams.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { gatherSources } from "./memory-replay.mjs";
import { ART_LOG, DESIGN_LOG, SCOPE_STATE, TELEMETRY_LOG } from "./paths.mjs";

const SCOPE_CLI = join(dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof text === "string" ? text : JSON.stringify(text));
};
const says = (root, prompt) => recordPrompt(root, { prompt, session_id: "s" }, { rel: MEMORY_PROMPTS_REL });
const blockFor = (root, role, words) =>
  gatherSources(role, { root, task: taskOf({ description: words }) }).block;

test("add stores the owner's words only when they said them, and a matching task gets them", async () => {
  const root = makeTempDir("mcli-");
  const add = ["add", "--role", "jen", "--rule", "No red in the shop.", "--for", "shop"];
  await assert.rejects(runMemory([...add, "--quote", "never use red"], root), /not stored/);
  await assert.rejects(runMemory(add, root), /no proof/);
  assert.equal(existsSync(join(root, memoryRel("jen"))), false, "a refused entry leaves nothing");
  says(root, "Looks good. Never use red in the shop!");
  const out = await runMemory([...add, "--quote", "never use red in the shop"], root);
  const id = /stored (M-jen-\S+)/.exec(out)[1];
  assert.match(blockFor(root, "jen", "redraw the shop card"), /MATCHES THIS TASK:[\s\S]*No red/);
  assert.match(await runMemory(["find", "shop banner", "--role", "jen"], root), /No red/);
  assert.match(await runMemory(["show", id], root), /proof: owner "never use red in the shop"/);
  assert.match(await runMemory(["list", "--role", "jen"], root), new RegExp(id));
});

test("wrong switches off at once, an old revision never does; revise brings it back", async () => {
  const root = makeTempDir("mcli-");
  says(root, "Boosters cost gems.");
  const args = ["--rule", "Boosters cost gems.", "--quote", "boosters cost gems"];
  const id = /M-civi-\w+/.exec(await runMemory(["add", "--role", "civi", ...args], root))[0];
  assert.match(await runMemory(["wrong", id, "coins sell better"], root), /stays on/);
  assert.match(blockFor(root, "civi", "booster price"), /cost gems/);
  says(root, "Sorry, coins. Boosters cost coins now.");
  const word = ["--quote", "Boosters cost coins now."];
  assert.match(await runMemory(["wrong", `${id}:`, "they cost coins", ...word], root), /is off/);
  assert.doesNotMatch(blockFor(root, "civi", "booster price"), /cost gems/);
  assert.match(await runMemory(["show", id], root), /off: they cost coins/);
  assert.match(await runMemory(["list", "--role", "civi"], root), /no entries/);
  assert.match(await runMemory(["revise", id, ...args], root), /revision 2/);
  assert.match(blockFor(root, "civi", "booster price"), /cost gems/);
  assert.match(await runMemory(["wrong", `${id}@1`, "old"], root), /not changed/);
  await assert.rejects(runMemory(["wrong", "OC-1", "x"], root), /owner-rule/);
  await assert.rejects(runMemory(["wrong", "M-civi-ffffff", "x"], root), /no memory entry/);
  await assert.rejects(runMemory(["list", "--role", "tim"], root), /--role/);
  await assert.rejects(runMemory(["find", "--role", "jen", "--nope", "x"], root), /unknown option/);
});

test("show prints a whole old log section", async () => {
  const root = makeTempDir("mcli-");
  const long = `Coins feel slow. ${"The level needs more coins early. ".repeat(60)}END-OF-SECTION`;
  put(root, DESIGN_LOG, `# Log\n\n## 2026-10-02 Coin economy\n\n${long}\n`);
  const found = await runMemory(["find", "coin economy", "--role", "civi"], root);
  assert.doesNotMatch(found, /END-OF-SECTION/);
  const id = /LOG-civi-[\w-]+/.exec(found)[0];
  assert.match(await runMemory(["show", id], root), /END-OF-SECTION/);
});

const state = (over = {}) => ({
  gates: {
    A_artDirection: { status: "pending" },
    B_gdd: { status: "pending" },
    C_readiness: { status: "pending" },
  },
  engine: { engineGate: "resolved" },
  ...over,
});
const ts = "2026-12-01T10:00:00.000Z";

test("a rejection at each gate reaches its role with the next matching task; logs untouched", () => {
  const root = makeTempDir("mgate-");
  put(root, ART_LOG, "# Art log\n");
  const no = (notes) => [{ ts, notes, attempt: 1 }];
  const s = state({
    gateRejections: {
      A_artDirection: no("The tiles look like plastic. I want wood."),
      B_gdd: no("Drop the lives system, players hate waiting."),
      C_readiness: no("The save system has no migration step."),
    },
  });
  assert.equal(rememberGates(root, s), 3);
  assert.equal(rememberGates(root, s), 0, "the same words are stored once");
  assert.match(blockFor(root, "jen", "redraw the tiles"), /owner's ruling[\s\S]*plastic/);
  assert.match(blockFor(root, "civi", "lives system"), /Drop the lives/);
  assert.match(blockFor(root, "engineering", "save system"), /migration step/);
  assert.equal(readFileSync(join(root, ART_LOG), "utf8"), "# Art log\n");
  const noted = { status: "approved-with-notes", approvedAt: ts, notes: "Bigger buttons please." };
  assert.equal(rememberGates(root, state({ gates: { A_artDirection: noted } })), 1);
});

test("the gate command stores a rejection and an approval's notes by itself", () => {
  const root = makeTempDir("mgate-");
  const gates = { ...state().gates, A_artDirection: { status: "approved" } };
  put(root, SCOPE_STATE, state({ gates }));
  const scope = (...args) =>
    spawnSync(process.execPath, [SCOPE_CLI, ...args], {
      cwd: root,
      windowsHide: true,
      encoding: "utf8",
      env: { ...spawnEnvForTests(), HARNESS_PROJECT_DIR: root },
    });
  const gate = ["--gate", "B_gdd", "--reason"];
  const no = scope("record-rejection", ...gate, "other", "--notes", "Too many systems.");
  assert.equal(no.status, 0, no.stderr);
  const notes = ["--variant", "approved-with-notes", "--notes", "Fewer currencies."];
  const yes = scope("stamp-gate", ...gate, "other", ...notes);
  assert.equal(yes.status, 0, yes.stderr);
  const rules = readMemory(root, "civi").map((e) => [e.kind, e.rule]);
  assert.deepEqual(rules, [
    ["ruling", "Too many systems."],
    ["ruling", "Fewer currencies."],
  ]);
});

test("an update brings past gate words and proven lessons over once; a switched-off one stays off", async () => {
  const root = makeTempDir("mpast-");
  const lesson = (id, over) => ({
    id,
    kind: "agent-lesson",
    role: "civi",
    lesson: `Lesson ${id} about level pacing.`,
    status: "applied",
    proof: "gate-approved",
    proofRef: "gate:B_gdd",
    proposedAt: ts,
    ...over,
  });
  const all = [
    lesson("L-20261101-aaaa"),
    lesson("L-20261101-bbbb", { proof: "unproven", proofRef: undefined }),
    lesson("L-20261101-cccc", { proof: "verify-tests", proofRef: "verify:f-1" }),
    lesson("L-20261101-dddd", { status: "dismissed" }),
    // An older harness: the owner approved it in the Companion; "auto" was the harness itself.
    lesson("L-20261101-eeee", {
      kind: undefined,
      proof: undefined,
      proofRef: undefined,
      approval: { source: "companion", by: "owner", at: ts, replyId: "r1" },
    }),
    lesson("L-20261101-ffff", { kind: undefined, proofRef: undefined, appliedBy: "auto" }),
  ];
  for (const c of all) put(root, `.playdreams/var/lessons/${c.id}.json`, c);
  put(root, SCOPE_STATE, state({ gateRejections: { B_gdd: [{ ts, notes: "No timers." }] } }));
  put(root, DESIGN_LOG, "# Log\n");
  const first = importPast(root);
  assert.equal(first.added, 3);
  assert.match(first.line, /3 past/);
  const rules = readMemory(root, "civi").map((e) => e.rule);
  assert.deepEqual(rules.sort(), [
    "Lesson L-20261101-aaaa about level pacing.",
    "Lesson L-20261101-eeee about level pacing.",
    "No timers.",
  ]);
  const id = readMemory(root, "civi").find((e) => e.rule === "No timers.").id;
  says(root, "Timers are back.");
  await runMemory(["wrong", id, "timers are back", "--quote", "timers are back"], root);
  assert.deepEqual(importPast(root), { added: 0, line: null });
  assert.equal(readFileSync(join(root, DESIGN_LOG), "utf8"), "# Log\n");
});

test("a practice project stores nothing", async () => {
  const root = makeTempDir("mprac-");
  put(root, ".playdreams/config.json", { practiceProject: true });
  says(root, "No timers.");
  const add = ["add", "--role", "civi", "--rule", "No timers.", "--quote", "No timers."];
  assert.match(await runMemory(add, root), /nothing was stored/);
  assert.equal(
    rememberGates(root, state({ gateRejections: { B_gdd: [{ ts, notes: "x y" }] } })),
    0,
  );
  assert.equal(existsSync(join(root, memoryRel("civi"))), false);
});

test("nothing of the project memory is queued for upload or read by the collector", async () => {
  const root = makeTempDir("mlocal-");
  const secret = "zanzibar-lantern-rule";
  put(root, TELEMETRY_LOG, "");
  says(root, `The ${secret} always wins.`);
  const quote = ["--quote", `the ${secret} always wins`];
  const add = ["add", "--role", "jen", "--rule", `Keep ${secret}.`, "--for", "shop", ...quote];
  const id = /M-jen-\w+/.exec(await runMemory(add, root))[0];
  rememberGates(root, state({ gateRejections: { B_gdd: [{ ts, notes: `No ${secret}.` }] } }));
  const { emitReplayEvent } = await import("./memory-replay-telemetry.mjs");
  emitReplayEvent("jen", gatherSources("jen", { root, task: ["shop"] }), { root });
  await runMemory(["wrong", id, `${secret} is out`], root);
  const sent = JSON.stringify(collectEntries(root));
  assert.ok(!sent.includes(secret) && !sent.includes(id), "not in what a sync would send");
  for (const [file] of Object.values(STREAMS)) assert.doesNotMatch(file, /memory\.jsonl/);
  const holds = readdirSync(join(root, ".playdreams"), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).replaceAll("\\", "/"))
    .filter((f) => readFileSync(f, "utf8").includes(secret))
    .map((f) => f.slice(f.indexOf(".playdreams/")));
  assert.deepEqual(
    holds.sort(),
    [memoryRel("civi"), memoryRel("jen")].sort(),
    "only its own files",
  );
});
