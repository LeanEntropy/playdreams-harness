// What codex-hook.mjs starts in which project, and what becomes of the answers.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { handle, translate } from "./codex-hook.mjs";
import { AFTER_TOOLS, CHECKS, forCodex, listFor } from "./lib/codex-checks.mjs";
import { floorVerdict } from "./model-routing-gate.mjs";

const HOOKS = join(HARNESS_ROOT, ".playdreams/hooks");
const project = (engine) => {
  const root = makeTempDir("codex-lists-");
  mkdirSync(join(root, ".playdreams"));
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ engine, host: "codex" }));
  return root;
};
const run = (event, stdout, root = project("godot")) => {
  const calls = [];
  const start = async (file, e) => {
    calls.push([file, e]);
    return { status: 0, stdout };
  };
  return handle(event, { root, start }).then((answer) => ({ answer, calls }));
};

test("every check that is listed is there", () => {
  for (const list of ["web", "whole"])
    for (const [kind, checks] of Object.entries(CHECKS[list]))
      for (const { file } of checks) assert.ok(existsSync(join(HOOKS, file)), `${kind} ${file}`);
});

test("after a tool, Codex starts us exactly for the calls that have work", () => {
  const starts = new RegExp(AFTER_TOOLS);
  const calls = ["Bash", "apply_patch", "collaborationspawn_agent", "collaborationwait_agent"];
  for (const list of ["web", "whole"])
    for (const tool_name of [...calls, "mcp__playdreams__pd_status", "view_image"]) {
      const event = { hook_event_name: "PostToolUse", tool_name, tool_input: {} };
      const work = translate(event, { list }).some((e) =>
        CHECKS[list].PostToolUse.some((c) => c.tools.test(e.tool_name)),
      );
      assert.equal(starts.test(tool_name), work, `${list} ${tool_name}`);
    }
});

test("a web project has the short list, every other and a damaged one the whole", () => {
  assert.equal(listFor(project("web")), "web");
  for (const engine of ["godot", "unity", undefined])
    assert.equal(listFor(project(engine)), "whole");
  assert.equal(listFor(makeTempDir("codex-lists-none-")), "whole");
});

test("a patch goes whole to the patch checks, a shell command to the dispatcher", async () => {
  const command = "*** Begin Patch\n*** Add File: a.gd\n+x\n*** End Patch";
  const before = { hook_event_name: "PreToolUse", cwd: "C:/game" };
  const patch = { ...before, tool_name: "apply_patch", tool_input: { command } };
  const { calls } = await run(patch, "");
  assert.deepEqual(calls, [["codex-patch-checks.mjs", patch]]);
  const shell = { ...before, tool_name: "Bash", tool_input: { command: "node -v" } };
  assert.deepEqual(
    (await run(shell, "")).calls.map(([f]) => f),
    ["pretool-dispatch.mjs"],
  );
});

test("the end of a turn: a reason to go on is passed on, a plain report is not", async () => {
  const stop = { hook_event_name: "Stop", stop_hook_active: true };
  const reason = "run it with the `!` prefix";
  const { answer, calls } = await run(stop, JSON.stringify({ decision: "block", reason }));
  assert.deepEqual(JSON.parse(answer.text), {
    decision: "block",
    reason: "run it in a terminal of their own",
  });
  assert.equal(calls[0][1].stop_hook_active, true, "so that it never goes on twice");
  assert.deepEqual((await run(stop, "all good\n")).answer, {});
  assert.deepEqual((await run({ hook_event_name: "PreCompact" }, "saved\n")).answer, {});
  const start = await run({ hook_event_name: "SessionStart" }, "the notes\n");
  assert.equal(JSON.parse(start.answer.text).hookSpecificOutput.additionalContext, "the notes");
});

test("no refusal of any check names a way that Codex does not have", () => {
  const texts = readdirSync(HOOKS, { recursive: true })
    .filter((f) => f.endsWith(".mjs") && !/\.test\.mjs$|codex-checks|prompt-record/.test(f))
    .flatMap((f) => {
      const code = readFileSync(join(HOOKS, f), "utf8")
        .replace(/^\s*(?:\/\/|\/?\*).*$/gm, "") // comments
        .replaceAll("\\`", "`")
        .replace(/["'`]\s*\+\s*["'`]/g, ""); // one text over several lines
      return code.split(/;\s*$/m).map((text) => [f, text]);
    });
  assert.ok(texts.filter(([, t]) => /`!` prefix/.test(t)).length > 10, "the texts are found");
  for (const [f, text] of texts) {
    const left = /.{0,80}(?:`!`|the ! prefix|: ! node|in this chat).{0,40}/.exec(forCodex(text));
    assert.equal(left?.[0], undefined, f);
  }
});

test("the reviewer's model: the session's own is right, a weaker family is not", () => {
  const review = (model) => {
    const message = "AUTHORED-BY: opus\nREVIEW the change.";
    const [e] = translate(
      {
        hook_event_name: "PreToolUse",
        tool_name: "collaborationspawn_agent",
        tool_input: { task_name: "review_it", message, ...(model ? { model } : {}) },
        model: "gpt-6-sol",
      },
      { list: "whole" },
    );
    e.tool_input.subagent_type = "dev-reviewer";
    return { input: e.tool_input, verdict: floorVerdict(e) };
  };
  assert.equal(review().input.model, "gpt-6-sol");
  assert.equal(review().input.rank, "same");
  assert.equal(review().verdict.status, "pass");
  assert.equal(review("gpt-6-sol").verdict.status, "pass");
  assert.equal(review("made-up-1").input.rank, "unknown");
  assert.equal(review("made-up-1").verdict.status, "unverifiable");
  const weak = review("gpt-6-terra");
  assert.equal(weak.input.rank, "sonnet");
  assert.equal(weak.verdict.status, "fail");
  assert.match(weak.verdict.reason ?? "", /gpt-6-terra.*weaker[\s\S]*without naming a model/);
});
