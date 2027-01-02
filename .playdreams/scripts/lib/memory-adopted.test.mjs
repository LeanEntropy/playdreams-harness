// Memory outside a full project's dispatch path: a persona adopted in the main session, studio chat,
// and the web track's list of checks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { handle } from "../../hooks/codex-hook.mjs";
import { CHECKS } from "../../hooks/lib/codex-checks.mjs";
import { onSubagentStart } from "../../hooks/memory-replay-start.mjs";
import { route } from "../../hooks/memory-routes.mjs";
import { createChatMemory } from "../playdreams-mcp/chat-memory.mjs";
import { addEntry, readMemory } from "./agent-memory.mjs";
import { adopt, afterCompact, onPrompt, readAdopted } from "./memory-adopted.mjs";
import { MEMORY_PROMPTS_REL, matchPrompt } from "./owner-prompts.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const session_id = "s1";
const proof = { type: "owner", ref: '"x"' };
function project() {
  const root = makeTempDir("adopt-");
  const add = (rule, where) =>
    addEntry(root, { role: "jen", kind: "ruling", rule, where, proof }).id;
  add("Shop cards show the price in a green pill.", { for: "shop" });
  add("The win popup has no confetti.", { for: "win-popup" });
  add("Outlines are never black.");
  return root;
}
const say = (root, prompt, over = {}) => onPrompt({ session_id, prompt, ...over }, { root });

test("adopted: general at adoption, then each new task adds its own entries, once", async () => {
  const root = project();
  assert.equal(await say(root, "redraw the shop card"), "", "nobody adopted: nothing");
  assert.match(await say(root, "$jen redraw the shop card"), /green pill/);
  const block = await adopt(root, "jen", { session: session_id, keep: true });
  assert.match(block, /never black/);
  assert.match(block, /agent-memory\.mjs find/);
  assert.equal(await say(root, "make the shop card bigger"), "", "already given");
  const next = await say(root, "now the win popup, it feels empty");
  assert.match(next, /no confetti/);
  assert.doesNotMatch(next, /green pill|never black/);
  assert.equal(await say(root, "thanks"), "");
  const app = await say(root, "[$jen](C:/x/SKILL.md) the shop card", { session_id: "s3" });
  assert.match(app, /green pill/, "the Codex app writes a skill as a link");
});

test("after a compaction the block comes again; $orchestrator ends it", async () => {
  const root = project();
  await say(root, "$jen");
  await say(root, "the win popup feels empty");
  const again = await afterCompact({ session_id, source: "compact" }, { root });
  assert.match(again, /never black/);
  assert.equal(await afterCompact({ session_id, source: "resume" }, { root }), "");
  assert.match(await say(root, "back to the win popup"), /no confetti/, "it was compacted away");
  await say(root, "$orchestrator");
  assert.equal(readAdopted(root, session_id), null);
  assert.equal(await say(root, "redraw the shop card"), "");
});

test("the start after a compaction brings the block beside the other notes", async () => {
  const root = project();
  await say(root, "$jen");
  const start = async (stdout, source = "compact") => {
    const event = { hook_event_name: "SessionStart", session_id, source };
    const r = await handle(event, { root, start: async () => ({ status: 0, stdout }) });
    return r.text ? JSON.parse(r.text) : null;
  };
  const textOf = (r) => r.hookSpecificOutput.additionalContext;
  assert.match(textOf(await start("the notes\n")), /^the notes\n\n=== AGENT MEMORY[\s\S]*never black/);
  const noted = await start(JSON.stringify({ systemMessage: "news" }));
  assert.equal(noted.systemMessage, "news");
  assert.match(textOf(noted), /never black/);
  assert.ok(textOf(await start("x".repeat(8000))).length <= 10_000);
  assert.equal(textOf(await start("the notes\n", "startup")), "the notes");
  assert.equal(await start("", "startup"), null);
});

test("chat_read: the artist's messages bring matching memory and count as the owner's words", async () => {
  const root = project();
  const withMemory = createChatMemory(root);
  const read = (text, peer) => withMemory({ messages: text ? [{ text }] : [], peer });
  const first = await read("Please redraw the shop card.");
  assert.match(first.memory, /green pill/);
  assert.equal((await read("The shop card again.")).memory, undefined, "came with the last read");
  assert.ok(matchPrompt(root, "please redraw the shop card", MEMORY_PROMPTS_REL));
  const peer = [{ text: "Approve the shop card." }];
  assert.deepEqual(await read(null, peer), { messages: [], peer });
  assert.equal(matchPrompt(root, "approve the shop card", MEMORY_PROMPTS_REL), null, "a peer note is nobody's word");
});

test("the web list carries the whole path", async () => {
  const root = project();
  const tool = { tool_name: "Agent", tool_use_id: "t1", session_id };
  const tool_input = {
    subagent_type: "default",
    description: "Shop card",
    prompt: "First read .agents/skills/jen/role.md. Draw the shop card",
  };
  const at = (hook_event_name, over) => route({ hook_event_name, session_id, ...over }, { root });
  await at("PreToolUse", { ...tool, tool_input });
  const started = onSubagentStart({ session_id, agent_type: "default" }, { root });
  assert.match(started.additionalContext, /green pill/);
  const id = readMemory(root, "jen")[2].id;
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, "t.jsonl"), "");
  const last_assistant_message = `Done.\nwrong: ${id} black reads better`;
  const stop = { last_assistant_message, transcript_path: join(root, "t.jsonl") };
  const told = (await at("Stop", stop)).systemMessage;
  assert.match(
    told,
    /objects to your ruling for Jen, "Outlines are never black\."[^\n]*reads better/,
  );
  assert.equal(readMemory(root, "jen")[2].status, "active", "an owner's ruling stays on");
  assert.equal(await at("Stop", stop), null, "told once");
  const runs = (event, file) => CHECKS.web[event].some((c) => c.file === file);
  for (const e of ["PreToolUse", "SubagentStop", "Stop"]) assert.ok(runs(e, "memory-routes.mjs"), e);
  assert.ok(runs("SubagentStart", "memory-replay-start.mjs"));
  assert.ok(runs("UserPromptSubmit", "prompt-record.mjs"));
});

// A missing or old file costs only the memory, never the command.
test("memory-adopt.mjs exits 0 with a note whatever is missing or old beside it", () => {
  const root = makeTempDir("adopt-cli-");
  const dir = join(root, ".playdreams/scripts");
  const cli = join(dir, "memory-adopt.mjs");
  mkdirSync(join(dir, "lib"), { recursive: true });
  for (const f of ["memory-adopt.mjs", "lib/script-run.mjs"])
    copyFileSync(join(ROOT, ".playdreams/scripts", f), join(dir, f));
  const link = (f) => {
    const real = pathToFileURL(join(ROOT, ".playdreams/scripts", f)).href;
    writeFileSync(join(dir, f), `export * from "${real}";\n`);
  };
  link("entrypoint.mjs");
  const run = (...args) => {
    const env = { ...spawnEnvForTests(), HARNESS_PROJECT_DIR: root, CODEX_THREAD_ID: "s1" };
    const r = spawnSync(process.execPath, [cli, ...args], {
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.match(run("--role", "jen"), /^\[memory\] no project memory this time/);
  for (const f of [
    "lib/memory-block.mjs",
    "lib/agent-memory.mjs",
    "lib/subagent-delivery.mjs",
    "paths.mjs",
  ])
    link(f);
  appendFileSync(join(dir, "paths.mjs"), `export const HARNESS_ROOT = ${JSON.stringify(root)};\n`);
  copyFileSync(
    join(ROOT, ".playdreams/scripts/lib/memory-adopted.mjs"),
    join(dir, "lib/memory-adopted.mjs"),
  );
  // An older memory-replay.mjs returns no `ids`.
  const old = (body) =>
    writeFileSync(join(dir, "memory-replay.mjs"), `export const gatherSources = () => ${body};\n`);
  old('({ block: "OLD BLOCK" })');
  assert.match(run("--role", "jen"), /^OLD BLOCK/);
  old('({ block: "\\n(no approved records)\\n" })');
  assert.match(run("--role", "jen"), /nothing for jen yet\..*agent-memory\.mjs add --role jen/);
  assert.match(run("--role", "nobody"), /no project memory/);
  assert.match(run(), /no project memory/);
});
