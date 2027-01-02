// The events are recorded ones (scripts/__fixtures__/codex-events/events.json); their folder C:/game
// is replaced by a made project. The key files here are made up.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "../scripts/lib/env-child.mjs";
import { CODEX_RECEIPTS, codexHooksNote } from "../scripts/lib/host.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { actorFor } from "../scripts/playdreams-mcp/art-actor.mjs";
import { decide as actorGate } from "./art-actor-gate.mjs";
import { answerOf, handle, translate, writeReceipt } from "./codex-hook.mjs";
import { rewriteInputPayload } from "./hook-io.mjs";

const { events } = JSON.parse(
  readFileSync(
    new URL("../scripts/__fixtures__/codex-events/events.json", import.meta.url),
    "utf8",
  ),
);
const recorded = (kind, tool, has = "") =>
  structuredClone(
    events.find(
      (e) =>
        e.hook_event_name === kind &&
        (!tool || e.tool_name === tool) &&
        (e.tool_input?.command ?? "").includes(has),
    ),
  );

/** A web project; codex-patch-checks.test.mjs has the Godot one. */
const game = () => {
  const root = makeTempDir("codex-hook-");
  mkdirSync(join(root, ".playdreams"));
  writeFileSync(join(root, ".playdreams/config.json"), '{ "engine": "web", "host": "codex" }\n');
  mkdirSync(join(root, "notes"));
  writeFileSync(join(root, ".env"), "MADE_UP=1\n");
  writeFileSync(join(root, "notes/a.txt"), "a\n");
  return root;
};
/** The recorded change of a file, with these patch lines instead. */
const patch = (root, ...lines) => {
  const e = recorded("PreToolUse", "apply_patch", "Update File");
  e.cwd = root;
  e.tool_input.command = ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
  return e;
};
const shell = (root, command) => {
  const e = recorded("PreToolUse", "Bash");
  return { ...e, cwd: root, tool_input: { command } };
};
/** What was started, instead of starting it. */
const spy = (answer = { status: 0, stdout: "" }) => {
  const calls = [];
  const start = async (file, event) => {
    calls.push([file, event]);
    return answer;
  };
  return { calls, start };
};

test("the start text reaches Codex as JSON, whatever it begins with", async () => {
  const event = { hook_event_name: "SessionStart", source: "startup" };
  const answer = async (stdout) =>
    handle(event, { root: game(), ...spy({ status: 0, stdout }) }).then((r) => r.text);
  for (const said of ["[harness] v1.225.0-codex.1 - 2 tasks\n", "{not json", "Plain", "[1]"])
    assert.deepEqual(JSON.parse(await answer(said)).hookSpecificOutput, {
      hookEventName: "SessionStart",
      additionalContext: said.trim(),
    });
  const notice = JSON.stringify({ systemMessage: "An update is there" });
  assert.equal(await answer(notice), notice);
  assert.equal(await answer("\n"), undefined);
});

test("a patch that touches a key file is refused, at every place it can name one", async () => {
  const root = game();
  const refused = {
    "changes it": ["*** Update File: .env", "@@", "-MADE_UP=1", "+MADE_UP=2"],
    "by its whole path": [`*** Update File: ${join(root, ".env").replaceAll("\\", "/")}`, "@@"],
    "deletes it": ["*** Delete File: .env"],
    "moves it away": ["*** Update File: .env", "*** Move to: notes/b.txt", "@@", " MADE_UP=1"],
    "moves onto it": ["*** Update File: notes/a.txt", "*** Move to: .env", "@@", " a"],
    "through ..": ["*** Update File: notes/../.env", "@@"],
    "the second of two files": ["*** Update File: notes/a.txt", "@@", "*** Delete File: .env"],
    "adds one that is there": ["*** Add File: .env", "+MADE_UP=2"],
  };
  for (const [name, lines] of Object.entries(refused))
    assert.match((await handle(patch(root, ...lines), { root })).deny ?? "", /secret|\.env/i, name);
  assert.equal(readFileSync(join(root, ".env"), "utf8"), "MADE_UP=1\n");
});

test("through a link with a harmless name too", async (t) => {
  const root = game();
  const keys = join(root, "id_rsa");
  writeFileSync(keys, "made up\n");
  try {
    symlinkSync(keys, join(root, "notes/plain.txt"), "file");
  } catch {
    return t.skip("no right to make links");
  }
  const { deny } = await handle(patch(root, "*** Update File: notes/plain.txt", "@@"), { root });
  assert.match(deny ?? "", /BLOCKED/);
});

test("ordinary patches pass, and so does a new key file, as on Codex", async () => {
  const root = game();
  for (const lines of [
    ["*** Update File: notes/a.txt", "@@", "-a", "+*** Delete File: .env"], // text, not a header
    ["*** Add File: notes/new.txt", "+x"],
    ["*** Add File: notes/.env", "+x"],
  ])
    assert.deepEqual(await handle(patch(root, ...lines), { root }), {}, lines[0]);
});

test("a patch without a readable file line is refused", async () => {
  const root = game();
  for (const lines of [["*** Change File: .env"], []])
    assert.match((await handle(patch(root, ...lines), { root })).deny, /names no file/);
});

test("a shell read of a key file is refused, an ordinary command is not", async () => {
  const root = game();
  assert.match((await handle(shell(root, "Get-Content .env"), { root })).deny ?? "", /BLOCKED/);
  assert.match((await handle(shell(root, "cat .env"), { root })).deny ?? "", /BLOCKED/);
  assert.deepEqual(await handle(shell(root, "node --version"), { root }), {});
});

test("the shell has the name of what runs it, and keeps the event's folder", () => {
  const e = recorded("PreToolUse", "Bash");
  assert.equal(translate(e, { platform: "win32" })[0].tool_name, "PowerShell");
  assert.equal(translate(e, { platform: "linux" })[0].tool_name, "Bash");
  assert.equal(translate(e)[0].cwd, e.cwd);
});

test("every recorded event starts the expected checks, and is not refused", async () => {
  const started = {};
  const root = game();
  for (const e of events) {
    const s = spy();
    const { deny } = await handle(e, { root, start: s.start, present: () => false });
    assert.equal(deny, undefined, e.hook_event_name);
    const key = `${e.hook_event_name} ${e.tool_name ?? ""}`.trim();
    started[key] = [...new Set([...(started[key] ?? []), ...s.calls.map(([f]) => f)])];
  }
  const some = Object.fromEntries(Object.entries(started).filter(([, files]) => files.length));
  assert.deepEqual(some, {
    SessionStart: ["session-memory.mjs"],
    UserPromptSubmit: ["prompt-record.mjs"],
    Stop: ["memory-routes.mjs"],
    SubagentStart: ["memory-replay-start.mjs"],
    SubagentStop: ["memory-routes.mjs"],
    PreCompact: ["precompact-save.mjs"],
    "PreToolUse collaborationspawn_agent": ["memory-routes.mjs"],
    "PreToolUse apply_patch": ["block-secret-reads.mjs"],
    "PreToolUse Bash": ["block-secret-reads.mjs"],
    "PostToolUse mcp__probe__say_word": ["log-mcp.mjs"],
    "PostToolUse collaborationspawn_agent": ["log-dispatch.mjs"],
  });
});

test("a child agent is logged as started, not as done", async () => {
  const s = spy();
  await handle(recorded("PostToolUse", "collaborationspawn_agent"), { start: s.start });
  const [[, e]] = s.calls;
  assert.equal(e.tool_name, "Agent");
  assert.equal(e.tool_input.subagent_type, "default");
  assert.equal(e.tool_input.description, "look_around");
  const { entryFromHookInput } = await import("./log-dispatch.mjs");
  assert.equal(entryFromHookInput(e, { recordedPins: [] }).terminal, "launched");
});

test("a check that fails or answers nonsense refuses before a tool, and only there", async () => {
  const root = game();
  const before = shell(root, "node --version");
  for (const answer of [
    { status: 1, stdout: "" },
    { status: null, stdout: "" },
    { status: 0, stdout: "oops" },
  ]) {
    assert.match((await handle(before, { start: spy(answer).start })).deny, /guard error/);
    const after = recorded("PostToolUse", "mcp__probe__say_word");
    assert.deepEqual(await handle(after, { start: spy(answer).start }), {});
  }
});

test("a notice of a check reaches the user, and the call goes on", async () => {
  const s = spy({ status: 0, stdout: JSON.stringify({ systemMessage: "look out" }) });
  assert.deepEqual(await handle(shell(game(), "node -v"), { start: s.start }), {
    notice: "look out",
  });
});

test("a changed input is dropped: the maker of a picture is then the default one", () => {
  const call = { tool_name: "mcp__playdreams__art_generate", tool_input: { prompt: "a fox" } };
  const { block, updatedInput } = actorGate(call, { root: makeTempDir("codex-actor-") });
  assert.equal(block, false);
  const { pd_actor: stamp, ...rest } = updatedInput;
  assert.ok(stamp, "the maker is the only thing the gate changes");
  assert.deepEqual(rest, call.tool_input);
  const stdout = JSON.stringify(rewriteInputPayload(updatedInput));
  assert.deepEqual(answerOf("art-actor-gate.mjs", { status: 0, stdout }), {});
  assert.deepEqual(actorFor({ via: "mcp" }), { type: "agent", name: "unknown", via: "mcp" });
});

test("an event that is not on the list starts nothing", async () => {
  const s = spy();
  const root = game();
  for (const kind of ["SessionEnd", "PostCompact", "constructor"])
    assert.deepEqual(await handle({ hook_event_name: kind }, { root, start: s.start }), {});
  assert.deepEqual(s.calls, []);
});

test("the receipts say which kinds were seen; without a fresh one the checks are not active", () => {
  const root = makeTempDir("codex-receipt-");
  const now = Date.now();
  assert.match(codexHooksNote(root), /NOT active.*\/hooks/);
  writeReceipt(recorded("SessionStart"), root, new Date(now));
  assert.match(codexHooksNote(root, { now }), /NOT active/, "a session start is not enough");
  writeReceipt(recorded("PreToolUse", "Bash"), root, new Date(now));
  assert.equal(
    codexHooksNote(root, { now }),
    "Checks: before a tool seen, after an MCP tool or a subagent not yet seen, session start seen.",
  );
  assert.match(codexHooksNote(root, { now: now + 10 * 60_000 }), /NOT active/, "an old one");
  writeFileSync(join(root, CODEX_RECEIPTS), "{ broken");
  assert.match(codexHooksNote(root, { now }), /NOT active/);
  writeReceipt(recorded("PreToolUse", "Bash"), root, new Date(now));
  assert.match(codexHooksNote(root, { now }), /before a tool seen/, "a damaged file is replaced");
});

test("as a program: a refusal is JSON with exit 0, an unreadable event is an error", () => {
  const run = (input) =>
    spawnSync(process.execPath, [join(HARNESS_ROOT, ".playdreams/hooks/codex-hook.mjs")], {
      input,
      env: spawnEnvForTests(),
      encoding: "utf8",
    });
  const root = game();
  const refused = run(JSON.stringify(patch(root, "*** Delete File: .env")));
  assert.equal(refused.status, 0);
  assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.notEqual(run("{ broken").status, 0);
});

test("a patch over the harness's own scripts and checks is refused, at both ends of a move", async () => {
  const root = game();
  const own = ".playdreams/scripts/paths.mjs";
  for (const rel of [own, ".playdreams/hooks/codex-hook.mjs"]) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), "x\n");
  }
  const inside = (rel) => join(root, rel).replaceAll("\\", "/");
  const refused = {
    changes: [`*** Update File: ${own}`, "@@", "-x", "+y"],
    "by its whole path": [`*** Update File: ${inside(own)}`, "@@", "-x", "+y"],
    "a check": ["*** Update File: .playdreams/hooks/codex-hook.mjs", "@@", "-x", "+y"],
    deletes: [`*** Delete File: ${own}`],
    adds: ["*** Add File: .playdreams/hooks/mine.mjs", "+x"],
    "moves away": [`*** Update File: ${own}`, "*** Move to: notes/b.mjs", "@@", " x"],
    "moves onto": ["*** Update File: notes/a.txt", `*** Move to: ${own}`, "@@", " a"],
    "through ..": ["*** Update File: notes/../.playdreams/scripts/paths.mjs", "@@"],
    "the second file": [
      "*** Update File: notes/a.txt",
      "@@",
      "-a",
      "+b",
      `*** Delete File: ${own}`,
    ],
  };
  const s = spy();
  for (const [name, lines] of Object.entries(refused)) {
    const { deny } = await handle(patch(root, ...lines), { root, start: s.start });
    assert.match(deny ?? "", /harness files/, name);
    assert.doesNotMatch(deny, /`!`/, name);
  }
  assert.deepEqual(s.calls, [], "refused before any check is started");
  const below = {
    ...patch(root, "*** Delete File: paths.mjs"),
    cwd: join(root, ".playdreams/scripts"),
  };
  assert.match((await handle(below, { root, start: s.start })).deny ?? "", /harness files/);
});

test("the game's own scripts, and text that names ours, are not refused", async () => {
  const root = game();
  for (const lines of [
    ["*** Add File: scripts/build.mjs", "+x"],
    ["*** Add File: src/hooks/use-score.ts", "+x"],
    ["*** Update File: .playdreams/config.json", "@@", "-a", "+b"],
    ["*** Update File: notes/a.txt", "@@", "-a", "+see .playdreams/scripts/paths.mjs"],
  ]) {
    const event = patch(root, ...lines);
    assert.deepEqual(await handle(event, { root, start: spy().start }), {}, lines[0]);
  }
});
