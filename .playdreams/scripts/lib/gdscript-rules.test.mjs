import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLASS_NAME_RULE,
  checkGdscript,
  loadGdscriptRules,
  parseAutoloads,
  RULES_REL,
  readAutoloads,
} from "./gdscript-rules.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const rules = loadGdscriptRules(ROOT);
const run = (code, opts = {}) => checkGdscript(code, { rules, ...opts }).findings;
const ids = (code, opts) => run(code, opts).map((f) => f.ruleId);
const errors = (code, opts) =>
  run(code, opts)
    .filter((f) => f.severity === "error")
    .map((f) => f.ruleId);

// The five rules G5 changes on purpose; every other rule must behave exactly as the old
// validation-service.ts did. The corpus and its expected output were produced by that service
// before it became a wrapper over this engine.
const G5 = new Set([
  "gdscript/signal-connect-old",
  "gdscript/emit-signal-old",
  "security/js-eval-dynamic",
  "security/resource-load-variable",
  CLASS_NAME_RULE,
]);

test("the rule file loads from its fixed path", () => {
  assert.ok(Array.isArray(rules) && rules.length >= 30);
  assert.equal(RULES_REL.replaceAll("\\", "/").endsWith("resources/validation-rules.json"), true);
  assert.equal(loadGdscriptRules(makeTempDir("gdr-none-")), null, "no rule file -> null");
  const bad = makeTempDir("gdr-bad-");
  mkdirSync(dirname(join(bad, RULES_REL)), { recursive: true });
  writeFileSync(join(bad, RULES_REL), "{not json");
  assert.equal(loadGdscriptRules(bad), null, "unparseable rule file -> null");
});

test("parity: the engine equals the old service on every rule outside G5", () => {
  const corpus = JSON.parse(
    readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "gdscript-rules.parity.json"),
      "utf8",
    ),
  );
  assert.ok(corpus.length > 60);
  for (const c of corpus) {
    const got = run(c.code, { path: c.path, targets: c.targets, autoloads: [] })
      .filter((f) => !G5.has(f.ruleId))
      .map((f) => ({ rule_id: f.ruleId, severity: f.severity, line: f.line, message: f.message }));
    const want = c.expected.filter((e) => !G5.has(e.rule_id));
    const key = (x) => `${x.rule_id}@${x.line}`;
    assert.deepEqual(
      [...got].sort((a, b) => key(a).localeCompare(key(b))),
      [...want].sort((a, b) => key(a).localeCompare(key(b))),
      `case ${c.id}`,
    );
  }
});

test("findings carry rule metadata and line only, never source text", () => {
  const f = run("func f():\n\tvar res = load(super_secret_name)\n")[0];
  assert.deepEqual(Object.keys(f).sort(), ["fix", "line", "message", "ruleId", "severity"]);
  assert.ok(!JSON.stringify(f).includes("super_secret_name"));
});

test("G5: Godot 4 connect forms and emit_signal do not block; the Godot 3 form does", () => {
  assert.deepEqual(errors('func f():\n\tobj.connect("sig", cb)\n'), []);
  assert.deepEqual(errors('func f():\n\tobj.connect("sig", cb, CONNECT_DEFERRED)\n'), []);
  assert.deepEqual(errors('func f():\n\temit_signal("x")\n'), []);
  assert.ok(ids('func f():\n\temit_signal("x")\n').includes("gdscript/emit-signal-old"));
  assert.ok(
    errors('func f():\n\tconnect("sig", self, "_on_sig")\n').includes(
      "gdscript/signal-connect-old",
    ),
  );
  assert.ok(
    errors('func f():\n\tb.connect("pressed", self, "_on_pressed")\n').includes(
      "gdscript/signal-connect-old",
    ),
  );
  assert.deepEqual(errors('func f():\n\tdisconnect("sig", self, "_on_sig")\n'), []);
});

test("G5: whitespace never makes a quoted literal dynamic (js-eval, load)", () => {
  const JS = "security/js-eval-dynamic";
  for (const gap of ["", " ", "\t", " \t"]) {
    assert.ok(
      !ids(`func f():\n\tJavaScriptBridge.eval(${gap}"console.log('hello')")\n`).includes(JS),
      `gap ${JSON.stringify(gap)}`,
    );
  }
  assert.ok(errors("func f(x):\n\tJavaScriptBridge.eval(x)\n").includes(JS));
  assert.ok(errors("func f(x):\n\tJavaScriptBridge.eval( x)\n").includes(JS));

  const LOAD = "security/resource-load-variable";
  for (const gap of ["", " ", "\t", " \t"]) {
    assert.ok(
      !ids(`func f():\n\tvar r = load(${gap}"res://a.tscn")\n`).includes(LOAD),
      `gap ${JSON.stringify(gap)}`,
    );
  }
  assert.ok(ids("func f(x):\n\tvar r = load(x)\n").includes(LOAD));
  assert.ok(ids("func f(x):\n\tvar r = load( x)\n").includes(LOAD));
});

test("G5: class_name is decided against parsed autoload names, never the path", () => {
  const code = "extends Node\nclass_name GameState\n";
  const hit = run(code, { path: "res://scripts/game_state.gd", autoloads: ["GameState"] });
  assert.deepEqual(
    hit.map((f) => [f.ruleId, f.severity, f.line]),
    [[CLASS_NAME_RULE, "error", 2]],
  );
  assert.deepEqual(
    run("extends Node\nclass_name Foo\n", { path: "res://autoload/foo.gd", autoloads: ["Bar"] }),
    [],
    "an autoload/ path with no colliding name is clean",
  );
  const unresolved = run(code, { path: "res://autoload/game_state.gd" });
  assert.equal(unresolved.length, 1);
  assert.equal(unresolved[0].severity, "warning");
  assert.equal(unresolved[0].unresolved, true);
  assert.match(unresolved[0].message, /cannot check `class_name GameState` against autoloads/);
  assert.deepEqual(run("extends Node\n", {}), [], "no class_name, nothing to resolve");
});

// M6.4 (G11): a project held on the pre-M6 bundle reads THIS rule file with the old engine, which
// scopes class_name by path_pattern. The rule keeps `path_pattern: "autoload"` so that read never
// flags every class_name; the new engine ignores the pattern for this one rule.
test("G11: an old-engine read still sees the class_name path scope; the new engine ignores it", () => {
  const rule = rules.find((r) => r.id === CLASS_NAME_RULE);
  assert.equal(rule.path_pattern, "autoload");
  // validation-scoping.ts at 1.192.2: a path_pattern rule applies only when the path contains it.
  const oldApplies = (r, path) =>
    !r.path_pattern || `/${path.replace(/\\/g, "/").toLowerCase()}`.includes(r.path_pattern);
  assert.equal(oldApplies(rule, "res://scripts/game_state.gd"), false);
  assert.equal(oldApplies(rule, "res://autoload/game_state.gd"), true);
  const code = "extends Node\nclass_name GameState\n";
  assert.deepEqual(
    run(code, { path: "res://scripts/game_state.gd", autoloads: ["GameState"] }).map(
      (f) => f.ruleId,
    ),
    [CLASS_NAME_RULE],
    "the new engine decides from the autoloads, whatever the path",
  );
});

test("allow-comments: per line, and the header skips the rule file-wide", () => {
  const OS = "security/os-execute";
  assert.ok(errors('func f():\n\tOS.execute("a", [])\n').includes(OS));
  assert.ok(!errors(`func f():\n\tOS.execute("a", [])  # validate-allow: ${OS}\n`).includes(OS));
  assert.ok(
    !errors(`# validate-allow: ${OS}\nextends Node\nfunc f():\n\tOS.execute("a", [])\n`).includes(
      OS,
    ),
  );
});

test("targets scope only the web rules, and only for a known non-web set", () => {
  const code = "func f(u):\n\tJavaScriptBridge.eval(u)\n\tOS.execute(u, [])\n";
  assert.deepEqual(errors(code, { targets: ["android"] }), ["security/os-execute"]);
  assert.ok(errors(code, {}).includes("security/js-eval-dynamic"));
  assert.ok(errors(code, { targets: [] }).includes("security/js-eval-dynamic"));
  assert.ok(errors(code, { targets: ["web", "ios"] }).includes("security/js-eval-dynamic"));
});

test("parseAutoloads reads the [autoload] keys only", () => {
  const text = [
    "config_version=5",
    "[application]",
    'config/name="X"',
    "[autoload]",
    'GameState="*res://autoload/game_state.gd"',
    'Audio = "*res://audio.gd"',
    "; a comment",
    "[display]",
    "window/size=1",
  ].join("\n");
  assert.deepEqual(parseAutoloads(text), ["GameState", "Audio"]);
  assert.deepEqual(parseAutoloads("[application]\nx=1\n"), []);
});

test("readAutoloads finds the nearest ancestor project.godot, else null", () => {
  const root = makeTempDir("gdr-proj-");
  mkdirSync(join(root, "scripts", "deep"), { recursive: true });
  writeFileSync(join(root, "project.godot"), '[autoload]\nGameState="*res://g.gd"\n');
  assert.deepEqual([...readAutoloads(join(root, "scripts", "deep", "a.gd"))], ["GameState"]);
  const bare = makeTempDir("gdr-bare-");
  assert.equal(readAutoloads(join(bare, "a.gd"), { stopAt: bare }), null);
  const failing = {
    existsSync: () => true,
    readFileSync: () => {
      throw new Error("EACCES");
    },
  };
  assert.equal(readAutoloads(join(root, "a.gd"), { fs: failing }), null, "unreadable -> null");
});

test("ignoreAcks reports what an acknowledgement would hide", () => {
  const code =
    '# validate-allow: security/os-kill\nfunc f():\n\tOS.execute("a", [])  # validate-allow: security/os-execute\n\tOS.kill(1)\n';
  assert.deepEqual(errors(code), []);
  assert.deepEqual(errors(code, { ignoreAcks: true }).sort(), [
    "security/os-execute",
    "security/os-kill",
  ]);
});

test("a # inside a string starts no comment; one after it does", () => {
  const code = (line) => ids(`func f():\n\t${line}\n`).filter((id) => id.startsWith("security/"));
  for (const line of [
    'var s = "#"; OS.execute("a", [])',
    "var s = '#fff'; OS.execute(\"a\", [])",
    'var s = "\\"#"; OS.execute("a", [])',
    'var s = r"\\#"; OS.execute("a", [])',
    'var s = """a\n# b"""; OS.execute("a", [])',
  ])
    assert.ok(code(line).includes("security/os-execute"), line);
  for (const line of [
    '# OS.execute("a", [])',
    'var s = "a" # OS.execute("a", [])',
    'pass # it\'s here; OS.execute("a", [])',
    'var s = "#" # OS.execute("a", [])',
  ])
    assert.deepEqual(code(line), [], line);
});
