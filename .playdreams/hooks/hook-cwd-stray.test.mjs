// @policy-exempt: a repo-wide rule, but ~55 s (fires every registered hook); the full suite runs it
// Insights A11: every hook entry registered in .claude/settings.json, run with its cwd in a
// SUBDIRECTORY of the project (the cwd a hook inherits from the tool call that fired it), must
// leave no `.playdreams/` anywhere but the project root. f602db80 fixed the writers known then;
// a field report on v1.174.0 still found hook-liveness.json and telemetry.jsonl under a subfolder.
// This sweep is the structural guard: the inventory is READ from settings.json, so a new hook
// entry is covered the moment it is registered.
//
// The project is a temp copy of the harness (.playdreams minus var/ and node_modules/, plus
// .claude/settings.json). Each child gets CLAUDE_PROJECT_DIR = the copy, a payload whose `cwd` is
// the subdirectory (what Claude Code sends), HOME inside the copy, and a preload that turns any
// spawn or network connect into a thrown error — hooks fail open, and nothing leaves the box.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { repoRoot } from "../scripts/paths.mjs";

const REPO = repoRoot(import.meta.url);
const SKIP_TOP = new Set(["var", "node_modules"]);

const PRELOAD = `data:text/javascript,${encodeURIComponent(`
import cp from "node:child_process"; import net from "node:net"; import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";
const deny = (w) => () => { throw new Error("[hook-cwd-stray] " + w + " denied"); };
for (const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"]) cp[k] = deny("child_process." + k);
net.connect = net.createConnection = deny("net.connect"); tls.connect = deny("tls.connect");
globalThis.fetch = deny("fetch");
syncBuiltinESMExports();
`)}`;

function harnessCopy() {
  const root = makeTempDir("ph-hook-cwd-");
  cpSync(join(REPO, ".playdreams"), join(root, ".playdreams"), {
    recursive: true,
    filter: (src) => {
      const rel = relative(join(REPO, ".playdreams"), src).split(/[\\/]/);
      return !(rel.length >= 1 && SKIP_TOP.has(rel[0])) && !rel.includes("node_modules");
    },
  });
  mkdirSync(join(root, ".claude"), { recursive: true });
  cpSync(join(REPO, ".claude", "settings.json"), join(root, ".claude", "settings.json"));
  return root;
}

// One payload per (event, matcher) — a tool the matcher accepts, aimed at a file in the subdir.
function payloadsFor(event, matcher, sub) {
  const file = join(sub, "notes.txt");
  const base = { hook_event_name: event, session_id: "hook-cwd-stray", cwd: sub };
  if (event !== "PreToolUse" && event !== "PostToolUse") {
    if (event === "UserPromptSubmit") return [{ ...base, prompt: "hello" }];
    if (event === "SessionStart") return [{ ...base, source: "startup" }];
    if (event === "SubagentStop") return [{ ...base, agent_id: "a1", agent_type: "jen" }];
    return [base];
  }
  const tools = {
    Write: { file_path: file, content: "x" },
    Edit: { file_path: file, old_string: "x", new_string: "y" },
    Read: { file_path: file },
    Bash: { command: "echo hi" },
    PowerShell: { command: "echo hi" },
    Grep: { pattern: "x", path: sub },
    Task: { prompt: "do a thing", subagent_type: "general-purpose", description: "t" },
    Agent: { prompt: "do a thing", subagent_type: "general-purpose", description: "t" },
    Skill: { skill: "validate" },
    mcp__pd_godot_engineering__get_server_info: {},
  };
  const re = new RegExp(`^(?:${matcher || ".*"})$`);
  return Object.entries(tools)
    .filter(([name]) => re.test(name))
    .map(([tool_name, tool_input]) => ({
      ...base,
      tool_name,
      tool_input,
      ...(event === "PostToolUse" ? { tool_response: { success: true } } : {}),
    }));
}

function strays(root) {
  const found = [];
  const walk = (abs) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = join(abs, e.name);
      if (p === join(root, ".playdreams") || p === join(root, "home")) continue;
      if (e.name === ".playdreams")
        found.push(...readdirSync(p, { recursive: true }).map((f) => relative(root, join(p, f))));
      else walk(p);
    }
  };
  walk(root);
  return found;
}

test("every registered hook, fired from a project subdirectory, writes no stray .playdreams/", () => {
  const root = harnessCopy();
  const sub = join(root, "resources", "layouts", "floor_7");
  mkdirSync(sub, { recursive: true });
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
  const env = spawnEnvForTests({
    ...process.env,
    CLAUDE_PROJECT_DIR: root,
    HOME: home,
    USERPROFILE: home,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${PRELOAD}`,
  });
  const offenders = [];
  let runs = 0;
  for (const [event, matchers] of Object.entries(settings.hooks)) {
    for (const m of matchers) {
      for (const h of m.hooks) {
        const script = h.command.match(/\$CLAUDE_PROJECT_DIR\/([^"]+\.mjs)/)?.[1];
        assert.ok(script, `unparsed hook command: ${h.command}`);
        for (const payload of payloadsFor(event, m.matcher, sub)) {
          spawnSync(process.execPath, [join(root, script)], {
            windowsHide: true,
            cwd: sub,
            env,
            input: JSON.stringify(payload),
            encoding: "utf8",
            timeout: 30_000,
          });
          runs++;
          const s = strays(root);
          if (s.length) {
            offenders.push(`${script} ${event}/${payload.tool_name ?? ""}: ${s.join(", ")}`);
            for (const rel of s) rmSync(join(root, rel), { recursive: true, force: true });
          }
        }
      }
    }
  }
  assert.ok(runs > 9, `expected a payload per hook entry, ran ${runs}`);
  assert.deepEqual(offenders, [], `hooks wrote outside the project root:\n${offenders.join("\n")}`);
  assert.equal(existsSync(join(sub, ".playdreams")), false);
});
