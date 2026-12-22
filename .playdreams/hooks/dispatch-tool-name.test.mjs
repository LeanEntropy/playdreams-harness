// @policy-exempt: behaviour test of the dispatch hooks; reads one settings file
// Claude Code renamed its subagent dispatch tool from `Task` to `Agent`. Hooks that compared
// tool_name to "Task" alone (and a settings matcher naming `Task` alone) silently never ran on a
// real dispatch — the reviewer floor and dispatch telemetry among them. These tests pin that every
// dispatch hook treats an `Agent` payload exactly like a `Task` payload, and guard the source and
// the shipped settings against the regression.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeHookEntries } from "../scripts/settings-hooks-merge.mjs";
import { decide as concise } from "./concise-directive-gate.mjs";
import { decide as domain } from "./domain-routing-advisory.mjs";
import { DISPATCH_TOOL_NAMES, isDispatchTool } from "./hook-io.mjs";
import { entryFromHookInput } from "./log-dispatch.mjs";
import { decide as memoryReplay } from "./memory-replay-gate.mjs";
import { decide as floor } from "./model-routing-gate.mjs";
import { checksFor } from "./pretool-dispatch.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HOOKS, "..", "..");
const as = (tool_name, tool_input, extra = {}) => ({ tool_name, tool_input, ...extra });
const strip = (d) => ({ block: d.block, warn: d.warn ?? false, reason: d.reason ?? "" });

test("isDispatchTool accepts Task and Agent, nothing else", () => {
  assert.deepEqual([...DISPATCH_TOOL_NAMES], ["Task", "Agent"]);
  for (const n of DISPATCH_TOOL_NAMES) assert.equal(isDispatchTool(n), true, n);
  for (const n of ["task", "agent", "TaskStop", "Bash", "", undefined, null])
    assert.equal(isDispatchTool(n), false, String(n));
});

test("reviewer floor: an Agent review dispatch naming a weaker model is DENIED, like Task", () => {
  const input = {
    description: "review the deal system",
    subagent_type: "general-purpose",
    model: "sonnet",
    prompt: "Review it.\nAUTHORED-BY: opus\n",
  };
  const agent = floor(as("Agent", input));
  assert.equal(agent.block, true);
  assert.match(agent.reason, /reviewer floor/);
  assert.deepEqual(strip(agent), strip(floor(as("Task", input))));
  assert.equal(floor(as("Agent", { ...input, model: "opus" })).block, false);
});

test("concise directive: an opus Agent dispatch without the directive warns (never denies), like Task", () => {
  const input = { model: "opus", description: "Implement deals", prompt: "Implement it." };
  const agent = concise(as("Agent", input));
  assert.equal(agent.block, false);
  assert.equal(agent.warn, true);
  assert.deepEqual(strip(agent), strip(concise(as("Task", input))));
});

test("memory replay: a bare civi Agent dispatch is allowed unrewritten, like Task", () => {
  const input = { subagent_type: "civi", prompt: "build X" };
  const agent = memoryReplay(as("Agent", input));
  assert.equal(agent.block, false);
  assert.equal(agent.updatedInput, undefined);
  assert.deepEqual(agent, memoryReplay(as("Task", input)));
});

test("domain routing: art-shaped work sent to a generic Agent warns, like Task", () => {
  const input = {
    subagent_type: "general-purpose",
    description: "menu look",
    prompt: "Propose the art direction for the main menu.",
  };
  const agent = domain(as("Agent", input));
  assert.equal(agent.warn, true);
  assert.deepEqual(strip(agent), strip(domain(as("Task", input))));
});

test("log-dispatch logs an Agent dispatch exactly like a Task dispatch", () => {
  const input = { subagent_type: "jen", model: "opus", description: "art pass", name: "j1" };
  const agent = entryFromHookInput(as("Agent", input, { tool_use_id: "toolu_1" }));
  assert.ok(agent, "an Agent dispatch must be logged");
  assert.equal(agent.role, "dispatch:jen");
  assert.equal(agent.model, "opus");
  assert.equal(agent.task, "art pass");
  assert.equal(agent.dispatchId, "toolu_1");
  assert.deepEqual(agent, entryFromHookInput(as("Task", input, { tool_use_id: "toolu_1" })));
});

test("the PreToolUse dispatcher routes Agent through the same dispatch cores as Task", () => {
  const names = (t) => checksFor(as(t, { prompt: "x" })).map((c) => c.name);
  assert.deepEqual(names("Agent"), names("Task"));
  for (const n of ["memory-replay-gate", "model-routing-gate", "ownership-grant"])
    assert.ok(names("Agent").includes(n), n);
});

// ── guards ──────────────────────────────────────────────────────────────────────────────────
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".mjs") && !e.name.includes(".test."))
    .map((e) => join(dir, e.name));
}

// Scoped to the DISPATCH tool names only: comparisons against Write, Bash, etc. are legitimate and
// never flagged. A literal "Task" or "Agent" checked against tool_name outside the helper is.
test('GUARD: no hook or script checks tool_name against a literal "Task"/"Agent" outside the helper', () => {
  const Q = "[\"'`](?:Task|Agent)[\"'`]";
  const bad = [
    new RegExp(`tool_name\\s*\\)?\\s*[!=]==?\\s*${Q}`),
    new RegExp(`${Q}\\s*[!=]==?\\s*[\\w?.]*tool_name`),
    new RegExp(`new Set\\(\\s*\\[\\s*${Q}`),
    new RegExp(`\\[\\s*${Q}\\s*(?:,\\s*${Q}\\s*)?\\]\\s*\\.(?:includes|indexOf)`),
  ];
  const offenders = [];
  for (const dir of [HOOKS, join(ROOT, ".playdreams", "scripts")])
    for (const f of sourceFiles(dir)) {
      if (f.endsWith("hook-io.mjs")) continue; // the helper itself
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((l, i) => {
        if (bad.some((re) => re.test(l))) offenders.push(`${f}:${i + 1}: ${l.trim()}`);
      });
    }
  assert.deepEqual(offenders, [], "use isDispatchTool() from hooks/hook-io.mjs");
});

function settingsFiles() {
  const engines = join(ROOT, ".playdreams", "engines");
  const out = [join(ROOT, ".claude", "settings.json")];
  for (const e of readdirSync(engines, { withFileTypes: true }))
    if (e.isDirectory()) {
      const p = join(engines, e.name, "settings.json");
      try {
        readFileSync(p);
        out.push(p);
      } catch {
        /* this engine ships no settings */
      }
    }
  return out;
}

test("GUARD: every settings matcher that matches Task also matches Agent", () => {
  const files = settingsFiles();
  assert.ok(files.length >= 2, "the stock settings and the web track's settings");
  const offenders = [];
  for (const f of files) {
    const hooks = JSON.parse(readFileSync(f, "utf8")).hooks ?? {};
    for (const [event, groups] of Object.entries(hooks))
      for (const g of groups) {
        const m = g.matcher ?? "";
        if (m === "" || m === "*") continue; // matches every tool, both included
        const re = new RegExp(`^(?:${m})$`);
        if (re.test("Task") !== re.test("Agent")) offenders.push(`${f} ${event}[${m}]`);
      }
  }
  assert.deepEqual(offenders, []);
});

test("an installed project's old PostToolUse(Task) wiring migrates to Task|Agent on update", () => {
  const stock = JSON.parse(readFileSync(join(ROOT, ".claude", "settings.json"), "utf8"));
  const cmd = 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/log-dispatch.mjs"';
  const target = {
    hooks: { PostToolUse: [{ matcher: "Task", hooks: [{ type: "command", command: cmd }] }] },
  };
  const res = mergeHookEntries({ target, stock });
  assert.ok(!res.error, res.error);
  const groups = target.hooks.PostToolUse.filter((g) =>
    g.hooks.some((h) => String(h.command).includes("log-dispatch.mjs")),
  );
  assert.deepEqual(
    groups.map((g) => g.matcher),
    ["Task|Agent|Skill|ArtifactComments|SubagentHandback"],
  );
});
