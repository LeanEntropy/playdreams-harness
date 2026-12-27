// @policy-exempt: unit test of the write-time GDScript hook; it reads only the shipped validation-rules.json into temp projects
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RULES_REL } from "../scripts/lib/gdscript-rules.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide, decideBridgeScript, detectBootSceneTransition } from "./validate-gdscript.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const RULES_TEXT = readFileSync(join(REPO, RULES_REL), "utf8");

// A throwaway project: the rule file, optional scope-state targets, optional project.godot.
function project({ targets, autoloads, rules = true } = {}) {
  const root = makeTempDir("vgd-");
  if (rules) {
    mkdirSync(dirname(join(root, RULES_REL)), { recursive: true });
    writeFileSync(join(root, RULES_REL), RULES_TEXT);
  }
  if (targets) {
    mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "state", "scope-state.json"),
      JSON.stringify({ targets }),
    );
  }
  if (autoloads) {
    const body = autoloads.map((n) => `${n}="*res://autoload/${n}.gd"`).join("\n");
    writeFileSync(join(root, "project.godot"), `[autoload]\n${body}\n`);
  }
  mkdirSync(join(root, "scripts"), { recursive: true });
  const events = [];
  const deps = { root, log: (action, data) => events.push({ action, ...data }) };
  const file = (rel, text) => {
    const p = join(root, rel);
    if (text !== undefined) writeFileSync(p, text);
    return p;
  };
  return { root, deps, events, file };
}

const write = (file_path, content) => ({ tool_name: "Write", tool_input: { file_path, content } });
const edit = (file_path, old_string, new_string, extra = {}) => ({
  tool_name: "Edit",
  tool_input: { file_path, old_string, new_string, ...extra },
});

// --- every former hook pattern, and the tool's error rules ---------------------------------

test("every former hook pattern still denies in a new file", () => {
  const p = project();
  const cases = [
    "export var speed = 5",
    "onready var s = $S",
    "func f():\n\tyield(get_tree(), 'idle_frame')",
    "extends KinematicBody2D",
    "extends KinematicBody3D",
    "extends Spatial",
    "func f():\n\tvar e = scene.instance()",
    "var hp setget set_hp",
    'func f():\n\tb.connect("pressed", self, "_on_pressed")',
  ];
  for (const code of cases) {
    const d = decide(write(p.file("scripts/new.gd"), `${code}\n`), p.deps);
    assert.equal(d.block, true, code);
    assert.match(d.reason, /Godot 3\.x syntax/);
    assert.match(d.reason, /validate-allow/);
  }
  // emit_signal was a former hook pattern; it is valid Godot 4 API and now only advises.
  const e = decide(write(p.file("scripts/e.gd"), 'func f():\n\temit_signal("x")\n'), p.deps);
  assert.equal(e.block, false);
  assert.equal(e.warn, true);
});

test("security errors deny with the rule id and the escape; the escape lets it through", () => {
  const p = project();
  const d = decide(write(p.file("scripts/a.gd"), 'func f():\n\tOS.execute("a", [])\n'), p.deps);
  assert.equal(d.block, true);
  assert.match(d.reason, /\[security\/os-execute\]/);
  assert.match(d.reason, /# validate-allow: security\/os-execute/);
  const ok = decide(
    write(
      p.file("scripts/b.gd"),
      'func f():\n\tOS.execute("a", [])  # validate-allow: security/os-execute\n',
    ),
    p.deps,
  );
  assert.equal(ok.block, false);
});

test("js-eval-dynamic denies with unknown targets and is skipped for android", () => {
  const code = "func f(x):\n\tJavaScriptBridge.eval(x)\n";
  const unknown = project();
  assert.equal(decide(write(unknown.file("scripts/a.gd"), code), unknown.deps).block, true);
  const android = project({ targets: ["android"] });
  assert.equal(decide(write(android.file("scripts/a.gd"), code), android.deps).block, false);
  const web = project({ targets: ["web"] });
  assert.equal(decide(write(web.file("scripts/a.gd"), code), web.deps).block, true);
});

// --- G2: block what the write changes, by line ----------------------------------------------

const LEGACY = [
  "extends Node",
  "func a():",
  "\tOS.execute(a, [])",
  "\tpass",
  "func b():",
  "\tpass",
  "",
].join("\n");

test("replace: deleting a violation in one function and adding one in another denies", () => {
  const p = project();
  const f = p.file("scripts/r.gd", LEGACY);
  const next = LEGACY.replace("\tOS.execute(a, [])\n", "").replace(
    "func b():\n\tpass",
    "func b():\n\tOS.execute(user_input, [])\n\tpass",
  );
  assert.equal(decide(write(f, next), p.deps).block, true);
});

test("move: moving a legacy violation line to another function denies", () => {
  const p = project();
  const f = p.file("scripts/m.gd", LEGACY);
  const next = LEGACY.replace("\tOS.execute(a, [])\n", "").replace(
    "func b():\n\tpass",
    "func b():\n\tOS.execute(a, [])\n\tpass",
  );
  assert.equal(decide(write(f, next), p.deps).block, true);
});

test("same line: appending a second violation to an already flagged line denies", () => {
  const p = project();
  const f = p.file("scripts/s.gd", LEGACY);
  const line = "\tOS.execute(a, [])";
  const twice = `${line}; OS.execute(b, [])`;
  assert.equal(decide(write(f, LEGACY.replace(line, twice)), p.deps).block, true);
  assert.equal(decide(edit(f, line, twice), p.deps).block, true);
});

test("copy: duplicating a legacy violation line denies", () => {
  const p = project();
  const f = p.file("scripts/c.gd", LEGACY);
  const line = "\tOS.execute(a, [])";
  assert.equal(decide(edit(f, line, `${line}\n${line}`), p.deps).block, true);
});

test("untouched legacy: edits that leave flagged lines alone pass", () => {
  const p = project();
  const legacy = `${LEGACY}func c():\n\tyield(get_tree(), "idle_frame")\n`;
  const f = p.file("scripts/u.gd", legacy);
  assert.equal(decide(edit(f, "func b():\n\tpass", "func b():\n\treturn"), p.deps).block, false);
  assert.equal(
    decide(write(f, legacy.replace("func b():\n\tpass", "func b():\n\treturn")), p.deps).block,
    false,
  );
});

test("header ack removed: dropping a header validate-allow denies the unchanged lines", () => {
  const p = project();
  const acked = `# validate-allow: security/os-execute\n${LEGACY}`;
  const f = p.file("scripts/h.gd", acked);
  assert.equal(decide(write(f, LEGACY), p.deps).block, true);
  assert.equal(decide(edit(f, "# validate-allow: security/os-execute\n", ""), p.deps).block, true);
});

test("an Edit that completes a violation across the old_string boundary denies", () => {
  const p = project();
  const f = p.file("scripts/b.gd", "extends Node\nfunc f():\n\tOS.exe_placeholder\n");
  // new_string alone ("cute(x, [])") is clean; the resulting line is a violation.
  assert.equal(decide(edit(f, "_placeholder", "cute(x, [])"), p.deps).block, true);
});

test("new file, unreadable file and an old_string not on disk: everything counts as changed", () => {
  const p = project();
  assert.equal(decide(write(p.file("scripts/new.gd"), "export var a = 1\n"), p.deps).block, true);
  const f = p.file("scripts/x.gd", "extends Node\n");
  assert.equal(decide(edit(f, "not there", "export var a = 1"), p.deps).block, true);
  assert.equal(decide(edit("relative/missing.gd", "a", "node.instance()"), p.deps).block, true);
});

test("replace_all replaces every occurrence before the check", () => {
  const p = project();
  const f = p.file("scripts/ra.gd", "func f():\n\tX\n\tpass\n\tX\n");
  const d = decide(edit(f, "X", "OS.kill(1)", { replace_all: true }), p.deps);
  assert.equal(d.block, true);
  assert.match(d.reason, /Line 2 .*Line 4/s);
});

// --- class_name against autoloads ------------------------------------------------------------

test("class_name: unresolved without (or with an unreadable) project.godot -> advise, never deny", () => {
  const p = project();
  const d = decide(write(p.file("scripts/g.gd"), "extends Node\nclass_name GameState\n"), p.deps);
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /cannot check `class_name GameState`/);
  assert.deepEqual(p.events.at(-1).rules, ["gdscript/class-name-autoload:unresolved"]);

  const q = project({ autoloads: ["GameState"] });
  const target = q.file("scripts/g.gd");
  const failing = {
    ...nodeFs,
    readFileSync: (path, ...rest) => {
      if (String(path).endsWith("project.godot")) throw new Error("EACCES");
      return nodeFs.readFileSync(path, ...rest);
    },
  };
  const u = decide(write(target, "extends Node\nclass_name GameState\n"), {
    ...q.deps,
    fs: failing,
  });
  assert.equal(u.block, false);
  assert.deepEqual(q.events.at(-1).rules, ["gdscript/class-name-autoload:unresolved"]);
});

test("class_name: a collision with a parsed autoload denies; no collision is clean", () => {
  const p = project({ autoloads: ["GameState"] });
  assert.equal(decide(write(p.file("scripts/g.gd"), "class_name GameState\n"), p.deps).block, true);
  assert.equal(decide(write(p.file("scripts/h.gd"), "class_name Other\n"), p.deps).block, false);
});

// --- advisories, fail-open, events ------------------------------------------------------------

test("a warning-only write passes with an advisory", () => {
  const p = project();
  const d = decide(write(p.file("scripts/w.gd"), 'var u = "http://x.com"\n'), p.deps);
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /security\/http-no-https/);
  assert.equal(p.events.at(-1).action, "warn");
});

test("no rule file: allowed, with a not-evaluated event", () => {
  const p = project({ rules: false });
  const d = decide(write(p.file("scripts/a.gd"), "export var a = 1\n"), p.deps);
  assert.equal(d.block, false);
  assert.equal(p.events.length, 1);
  assert.equal(p.events[0].action, "not-evaluated");
});

test("a non-.gd write reads no file and logs nothing", () => {
  let touched = 0;
  const counting = new Proxy(nodeFs, {
    get(t, k) {
      if (typeof t[k] === "function") {
        return (...a) => {
          touched++;
          return t[k](...a);
        };
      }
      return t[k];
    },
  });
  const events = [];
  const deps = { fs: counting, root: REPO, log: (a) => events.push(a) };
  assert.equal(decide(write("notes.md", "export var a"), deps).block, false);
  assert.equal(decide(edit("a.tscn", "x", "export var"), deps).block, false);
  assert.equal(
    decideBridgeScript(
      {
        tool_name: "mcp__gopeak__script-create",
        tool_input: { projectPath: "/p", scriptPath: "a.txt", content: "export var a" },
      },
      deps,
    ).block,
    false,
  );
  assert.equal(touched, 0);
  assert.deepEqual(events, []);
});

test("one event per evaluated write, with the action, the rule ids and (on a block) the file", () => {
  const p = project();
  decide(write(p.file("scripts/ok.gd"), "extends Node\n"), p.deps);
  decide(write(p.file("scripts/bad.gd"), "export var a = 1\nfunc f():\n\tOS.kill(1)\n"), p.deps);
  assert.equal(p.events.length, 2);
  assert.deepEqual(p.events[0], { action: "pass", rules: [] });
  assert.equal(p.events[1].action, "block");
  assert.deepEqual([...p.events[1].rules].sort(), [
    "gdscript/export-annotation",
    "security/os-kill",
  ]);
  assert.match(p.events[1].file, /scripts\/bad\.gd$/);
});

test("the hook holds no rule pattern of its own", () => {
  const src = readFileSync(join(HERE, "validate-gdscript.mjs"), "utf8");
  for (const r of JSON.parse(RULES_TEXT).rules) {
    assert.ok(!src.includes(r.wrong_pattern), `rule ${r.id} pattern copied into the hook`);
    assert.ok(
      !src.includes(String(new RegExp(r.wrong_pattern)).slice(1, -1)),
      `rule ${r.id} literal`,
    );
  }
});

// --- GoPeak -----------------------------------------------------------------------------------

const gp = (tool, input) => ({ tool_name: `mcp__gopeak__${tool}`, tool_input: input });

test("GoPeak script-create: content, extends and className are checked", () => {
  const p = project({ autoloads: ["GameState"] });
  const base = { projectPath: p.root, scriptPath: "scripts/a.gd" };
  assert.equal(
    decideBridgeScript(gp("script-create", { ...base, content: "export var a = 1" }), p.deps).block,
    true,
  );
  assert.equal(
    decideBridgeScript(gp("script-create", { ...base, extends: "KinematicBody2D" }), p.deps).block,
    true,
  );
  assert.equal(
    decideBridgeScript(
      gp("create_script", { ...base, className: "GameState", extends: "Node" }),
      p.deps,
    ).block,
    true,
  );
  assert.equal(
    decideBridgeScript(
      gp("script-create", {
        ...base,
        className: "Player",
        extends: "CharacterBody2D",
        content: "func _ready():\n\tpass",
      }),
      p.deps,
    ).block,
    false,
  );
  assert.equal(
    decideBridgeScript(
      gp("script-create", { ...base, scriptPath: "notes.txt", content: "export var a" }),
      p.deps,
    ).block,
    false,
  );
});

test("GoPeak script-modify: a body with OS.execute denies", () => {
  const p = project();
  const d = decideBridgeScript(
    gp("script-modify", {
      projectPath: p.root,
      scriptPath: "res://scripts/a.gd",
      modifications: [
        { type: "add_function", name: "run", params: "cmd", body: "\tOS.execute(cmd, [])" },
      ],
    }),
    p.deps,
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /security\/os-execute/);
  const clean = decideBridgeScript(
    gp("modify_script", {
      projectPath: p.root,
      scriptPath: "scripts/a.gd",
      modifications: [{ type: "add_variable", name: "hp", varType: "int", defaultValue: "3" }],
    }),
    p.deps,
  );
  assert.equal(clean.block, false);
});

test("legacy flat payload shape still validates", () => {
  const p = project();
  assert.equal(
    decide({ file_path: p.file("scripts/f.gd"), content: "var hp setget a, b\n" }, p.deps).block,
    true,
  );
});

test("empty payloads pass through", () => {
  assert.equal(decide({}).block, false);
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "x.gd" } }).block, false);
});

test("comments do not false-positive", () => {
  const p = project();
  assert.equal(
    decide(write(p.file("scripts/c.gd"), "# old code used export var here\nvar x := 1\n"), p.deps)
      .block,
    false,
  );
});

// --- D4 advisory: synchronous first scene transition in _ready() (never blocks) ---

const BOOT =
  "extends Node\nfunc _ready() -> void:\n\tget_tree().change_scene_to_file('res://main.tscn')\n";

test("D4: bare change_scene_to_file in _ready() warns but does not block", () => {
  const p = project();
  const d = decide(write(p.file("scripts/boot.gd"), BOOT), p.deps);
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /boot-scene-transition/);
  assert.match(d.reason, /line 3/i);
});

test("D4: an unchanged legacy transition does not re-warn on an unrelated edit", () => {
  const p = project();
  const f = p.file("scripts/boot.gd", `${BOOT}func other():\n\tpass\n`);
  const d = decide(edit(f, "\tpass", "\treturn"), p.deps);
  assert.notEqual(d.warn, true);
});

test("D4: await process_frame or call_deferred is OK; a non-_ready handler is OK", () => {
  const p = project();
  const ok = [
    "extends Node\nfunc _ready() -> void:\n\tawait get_tree().process_frame\n\tget_tree().change_scene_to_file('res://main.tscn')\n",
    "extends Node\nfunc _ready() -> void:\n\tget_tree().change_scene_to_file.call_deferred('res://main.tscn')\n",
    "extends Control\nfunc _ready() -> void:\n\tpass\nfunc _on_play_pressed() -> void:\n\tget_tree().change_scene_to_file('res://game.tscn')\n",
  ];
  for (const code of ok) {
    const d = decide(write(p.file("scripts/boot.gd"), code), p.deps);
    assert.equal(d.block, false);
    assert.notEqual(d.warn, true);
  }
});

test("D4: a blocking error still wins over the advisory", () => {
  const p = project();
  const d = decide(write(p.file("scripts/boot.gd"), `onready var x = 1\n${BOOT}`), p.deps);
  assert.equal(d.block, true);
  assert.match(d.reason, /@onready var/);
});

test("D4: transition nested inside an if in _ready() is still caught", () => {
  const findings = detectBootSceneTransition(
    "func _ready() -> void:\n\tif not _saved:\n\t\tget_tree().change_scene_to_file('res://intro.tscn')\n",
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 3);
});

test("D4: detector fails open on non-string / malformed input", () => {
  assert.deepEqual(detectBootSceneTransition(null), []);
  assert.deepEqual(detectBootSceneTransition(42), []);
  assert.doesNotThrow(() =>
    detectBootSceneTransition("func _ready(\n\tget_tree().change_scene_to_file("),
  );
});

test("bridge routing: the stock matcher and mcpChecks send the default adapter's script tools to the hook", async () => {
  const { mcpChecks } = await import("./pretool-mcp-checks.mjs");
  const settings = JSON.parse(readFileSync(join(REPO, ".claude", "settings.json"), "utf8"));
  const matchers = settings.hooks.PreToolUse.map((g) => new RegExp(`^(?:${g.matcher})$`));
  for (const n of ["script-create", "script-modify", "create_script", "modify_script"]) {
    const tool = `mcp__gopeak__${n}`;
    assert.ok(
      matchers.some((re) => re.test(tool)),
      `matcher misses ${tool}`,
    );
    assert.deepEqual(
      mcpChecks(tool).map((c) => c.name),
      ["validate-gdscript-bridge"],
    );
  }
  assert.deepEqual(mcpChecks("mcp__gopeak__scene-create"), []);
  const p = project();
  const [core] = mcpChecks("mcp__gopeak__script-create");
  const bad = gp("script-create", {
    projectPath: p.root,
    scriptPath: "a.gd",
    content: "export var a = 1",
  });
  assert.equal(core.run(bad).block, true);
});

const STOCK_ADAPTER = ".playdreams/engines/godot/editor-bridges/gopeak.json";

// A bridge root: the stock adapter as the shipped floor (unless shipped: false) plus project adapters.
function bridgeRoot({ shipped = true, project: own = [] } = {}) {
  const root = makeTempDir("vgd-bridge-");
  if (shipped) {
    mkdirSync(join(root, dirname(STOCK_ADAPTER)), { recursive: true });
    writeFileSync(join(root, STOCK_ADAPTER), readFileSync(join(REPO, STOCK_ADAPTER), "utf8"));
  }
  const dir = join(root, ".playdreams", "editor-bridges");
  mkdirSync(dir, { recursive: true });
  for (const a of own) writeFileSync(join(dir, `${a.id}.json`), JSON.stringify(a));
  return root;
}
const stockId = JSON.parse(readFileSync(join(REPO, STOCK_ADAPTER), "utf8"));
const adapter = (over) => ({
  engine: "godot",
  mcpServers: { [over.id]: { type: "stdio", command: "node", args: ["x.mjs"] } },
  ...over,
});
const badMod = {
  scriptPath: "a.gd",
  modifications: [{ type: "add_function", name: "r", body: "\tOS.kill(1)" }],
};

test("bridge script tools come from the adapter data: the stock adapter declares them", () => {
  assert.deepEqual([...stockId.scriptWrites.create, ...stockId.scriptWrites.modify].sort(), [
    "create_script",
    "modify_script",
    "script-create",
    "script-modify",
  ]);
});

test("a second adapter adds its script tools with no code change; the shipped ones stay", () => {
  const root = bridgeRoot({
    project: [
      adapter({
        id: "fake",
        toolPrefix: "mcp__fake__",
        scriptWrites: { create: ["new_gd"], modify: ["edit_gd"] },
      }),
    ],
  });
  const p = project();
  const deps = { ...p.deps, bridgeRoot: root };
  const call = (tool, input) => ({
    tool_name: tool,
    tool_input: { projectPath: p.root, ...input },
  });
  const create = { scriptPath: "a.gd", content: "export var a = 1" };
  assert.equal(decideBridgeScript(call("mcp__fake__new_gd", create), deps).block, true);
  assert.equal(decideBridgeScript(call("mcp__fake__edit_gd", badMod), deps).block, true);
  assert.equal(decideBridgeScript(call("mcp__fake__scene_add", badMod), deps).block, false);
  const shipped = `${stockId.toolPrefix}${stockId.scriptWrites.modify[0]}`;
  assert.equal(decideBridgeScript(call(shipped, badMod), deps).block, true);
  assert.equal(p.events.at(-1).bridgeAdapters, undefined, "a readable floor is not degraded");
});

test("a project adapter cannot drop or re-kind the shipped script tools (union floor)", () => {
  const root = bridgeRoot({
    project: [
      adapter({ id: stockId.id, toolPrefix: stockId.toolPrefix, scriptWrites: {} }),
      adapter({
        id: "shadow",
        toolPrefix: stockId.toolPrefix,
        scriptWrites: { create: [], modify: [stockId.scriptWrites.create[0]] },
      }),
    ],
  });
  const p = project();
  const deps = { ...p.deps, bridgeRoot: root };
  const tool = `${stockId.toolPrefix}${stockId.scriptWrites.create[0]}`;
  const d = decideBridgeScript(
    {
      tool_name: tool,
      tool_input: { projectPath: p.root, scriptPath: "a.gd", content: "export var a = 1" },
    },
    deps,
  );
  assert.equal(d.block, true, "the shipped create tool is still checked as a create");
});

test("unreadable shipped adapters fail closed: a script-shaped tool is still checked, visibly", () => {
  const p = project();
  const tool = `${stockId.toolPrefix}${stockId.scriptWrites.create[0]}`;
  const call = (input) => ({ tool_name: tool, tool_input: { projectPath: p.root, ...input } });
  const engineDirIsAFile = makeTempDir("vgd-bridge-");
  mkdirSync(join(engineDirIsAFile, ".playdreams"), { recursive: true });
  writeFileSync(join(engineDirIsAFile, ".playdreams", "engines"), "not a dir");
  for (const root of [bridgeRoot({ shipped: false }), engineDirIsAFile]) {
    const deps = { ...p.deps, bridgeRoot: root };
    assert.equal(
      decideBridgeScript(call({ scriptPath: "a.gd", content: "export var a = 1" }), deps).block,
      true,
    );
    assert.equal(p.events.at(-1).bridgeAdapters, "unreadable");
    const clean = decideBridgeScript(call({ scriptPath: "a.gd", content: "extends Node" }), deps);
    assert.equal(clean.block, false);
    assert.equal(clean.warn, true);
    assert.match(clean.reason, /could not be read/);
    const other = { tool_name: `${stockId.toolPrefix}scene-create`, tool_input: badMod };
    assert.equal(decideBridgeScript(other, deps).block, false, "a non-script tool is not caught");
  }
});

// --- waivers: an added security acknowledgement is allowed, and recorded ------------------------

test("waiver: a write that adds a security validate-allow passes and records waived ids", () => {
  const p = project();
  const f = p.file("scripts/w.gd", "extends Node\nfunc f():\n\tpass\n");
  const line = '\tOS.execute("a", [])  # validate-allow: security/os-execute';
  assert.equal(decide(edit(f, "\tpass", line), p.deps).block, false);
  assert.deepEqual(p.events.at(-1).waived, ["security/os-execute"]);

  const h = p.file("scripts/hw.gd", LEGACY);
  assert.equal(
    decide(write(h, `# validate-allow: security/os-execute\n${LEGACY}`), p.deps).block,
    false,
  );
  assert.deepEqual(
    p.events.at(-1).waived,
    ["security/os-execute"],
    "a header ack added is a waiver",
  );
});

test("waiver: an ack already in the before-file is not re-recorded; non-security acks are not waivers", () => {
  const p = project();
  const acked = `extends Node\nfunc f():\n\tOS.execute("a", [])  # validate-allow: security/os-execute\nfunc g():\n\tpass\n`;
  const f = p.file("scripts/a.gd", acked);
  assert.equal(decide(edit(f, "func g():\n\tpass", "func g():\n\treturn"), p.deps).block, false);
  assert.equal(p.events.at(-1).waived, undefined);
  const g = p.file("scripts/d.gd", "extends Node2D\n");
  decide(
    edit(
      g,
      "extends Node2D\n",
      "extends Node2D\nfunc _draw():  # validate-allow: gdscript/draw-replacing-sprites\n\tpass\n",
    ),
    p.deps,
  );
  assert.equal(p.events.at(-1).waived, undefined);
});

test("waiver: a GoPeak script carrying a security ack is recorded", () => {
  const p = project();
  const d = decideBridgeScript(
    gp("script-create", {
      projectPath: p.root,
      scriptPath: "a.gd",
      content: "func f():\n\tOS.kill(1)  # validate-allow: security/os-kill",
    }),
    p.deps,
  );
  assert.equal(d.block, false);
  assert.deepEqual(p.events.at(-1).waived, ["security/os-kill"]);
});

test("boot transition: a colour code hides no call after it; a real comment still does", () => {
  const found = (line) => detectBootSceneTransition(`func _ready():\n\t${line}\n`);
  const go = 'get_tree().change_scene_to_file("res://a.tscn")';
  assert.deepEqual(found(`var c = "#ff0000"; ${go}`), [{ line: 2 }]);
  assert.deepEqual(found(`var c = "#ff0000" # ${go}`), []);
});
