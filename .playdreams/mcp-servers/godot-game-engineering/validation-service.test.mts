// Tests for validation-service — the engine behind the validate_gdscript MCP tool.
// TypeScript, run by Node's own type stripping (Node 22.18+; NOT node --run test, which is plain
// node over *.test.mjs):
//   node --test .playdreams/mcp-servers/godot-game-engineering/validation-service.test.mts
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  FileValidationError,
  resolveProjectTargets,
  ruleAppliesForTargets,
  validateGdscript,
  validateGdscriptFile,
} from "./validation-service.ts";

// --- idx59: target-aware web-security rule scoping -------------------------------

test("resource-load-variable (a general risk) fires on load(var) for EVERY target", () => {
  const code = "func f():\n\tvar res = load(some_path)\n";
  for (const targets of [["web"], ["android", "ios"], undefined]) {
    const r = validateGdscript(code, "res://scripts/a.gd", { targets });
    assert.ok(
      r.issues.some((i) => i.rule_id === "security/resource-load-variable"),
      `variable-path load must flag for targets=${JSON.stringify(targets)} (not web-scoped)`,
    );
  }
});

test("OS.execute is a native/mobile risk too — STILL flagged on an android-only project", () => {
  const code = 'func f():\n\tOS.execute("sh", ["-c", untrusted])\n';
  const r = validateGdscript(code, "res://a.gd", { targets: ["android"] });
  assert.ok(
    r.issues.some((i) => i.rule_id === "security/os-execute"),
    "os-execute must not be web-scoped — it runs on Android/iOS/desktop",
  );
});

test("js-eval-dynamic IS web-scoped: suppressed on android, fires on web/unknown", () => {
  const code = "func f(u):\n\tJavaScriptBridge.eval(u)\n";
  const android = validateGdscript(code, "res://a.gd", { targets: ["android"] });
  const web = validateGdscript(code, "res://a.gd", { targets: ["web"] });
  const unknown = validateGdscript(code, "res://a.gd");
  assert.ok(
    !android.issues.some((i) => i.rule_id === "security/js-eval-dynamic"),
    "JavaScriptBridge is web-export-only — suppressed on a non-web project",
  );
  assert.ok(web.issues.some((i) => i.rule_id === "security/js-eval-dynamic"));
  assert.ok(unknown.issues.some((i) => i.rule_id === "security/js-eval-dynamic"));
});

test("a general security rule (path-traversal) fires regardless of target", () => {
  const code = 'func f():\n\tFileAccess.open("res://../../etc/passwd", FileAccess.READ)\n';
  const r = validateGdscript(code, "res://a.gd", { targets: ["android"] });
  assert.ok(r.issues.some((i) => i.rule_id === "security/path-traversal"));
});

test("load(CONST_PATH) is NOT flagged (const string path, target-independent)", () => {
  const code = 'const LEVEL_PATH := "res://levels/one.tscn"\nfunc f():\n\tvar s = load(LEVEL_PATH)\n';
  for (const targets of [["web"], ["android"], undefined]) {
    const r = validateGdscript(code, "res://a.gd", { targets });
    assert.ok(
      !r.issues.some((i) => i.rule_id === "security/resource-load-variable"),
      "a load() of a whole const string path is a compile-time literal",
    );
  }
});

test("load(CONST + suffix) IS still flagged — a const prefix is not the whole argument", () => {
  const code =
    'const BASE := "res://assets/"\nfunc f(suffix):\n\tvar s = load(BASE + suffix)\n';
  const r = validateGdscript(code, "res://a.gd", { targets: ["web"] });
  assert.ok(
    r.issues.some((i) => i.rule_id === "security/resource-load-variable"),
    "a concatenated/computed path must not be skipped just because it starts with a const",
  );
});

test("load(runtime_var) IS still flagged even when a const string exists elsewhere", () => {
  const code =
    'const LEVEL_PATH := "res://levels/one.tscn"\nfunc f(chosen):\n\tvar s = load(chosen)\n';
  const r = validateGdscript(code, "res://a.gd", { targets: ["web"] });
  assert.ok(r.issues.some((i) => i.rule_id === "security/resource-load-variable"));
});

test("issue objects carry only rule metadata + line — never the file's source content", () => {
  const code = "func f():\n\tvar res = load(super_secret_local_variable_name)\n";
  const r = validateGdscript(code, "res://a.gd", { targets: ["web"] });
  const issue = r.issues.find((i) => i.rule_id === "security/resource-load-variable");
  assert.ok(issue);
  const serialized = JSON.stringify(issue);
  assert.ok(
    !serialized.includes("super_secret_local_variable_name"),
    "the matched source line must not leak into the issue object",
  );
  assert.deepEqual(Object.keys(issue).sort(), [
    "correct",
    "line",
    "message",
    "rule_id",
    "severity",
    "wrong",
  ]);
});

test("ruleAppliesForTargets: web rule off only for known non-web set", () => {
  const webRule = { scope: "web" } as import("./types").ValidationRule;
  const plainRule = {} as import("./types").ValidationRule;
  assert.equal(ruleAppliesForTargets(webRule, undefined), true);
  assert.equal(ruleAppliesForTargets(webRule, []), true);
  assert.equal(ruleAppliesForTargets(webRule, ["web"]), true);
  assert.equal(ruleAppliesForTargets(webRule, ["web", "android"]), true);
  assert.equal(ruleAppliesForTargets(webRule, ["android"]), false);
  assert.equal(ruleAppliesForTargets(plainRule, ["android"]), true);
});

// --- I019/I322: rule scoping (exclude_path_pattern + inline acknowledgement) ------

const SIX_ADD_CHILD = `extends Node\nfunc _ready():\n${"\tadd_child(Node.new())\n".repeat(6)}`;
const DRAW_RULE = "gdscript/draw-replacing-sprites";
const NODES_RULE = "gdscript/excessive-programmatic-nodes";

test("excessive-programmatic-nodes is skipped for a tests/ file (posix and windows paths)", () => {
  for (const p of ["res://tests/test_board.gd", "C:\\proj\\Game\\tests\\unit\\test_board.gd"]) {
    const r = validateGdscript(SIX_ADD_CHILD, p);
    assert.ok(!r.issues.some((i) => i.rule_id === NODES_RULE), `must not flag ${p}`);
  }
});

test("excessive-programmatic-nodes still fires outside tests/", () => {
  for (const p of ["res://scripts/board.gd", "res://scripts/contests/board.gd", undefined]) {
    const r = validateGdscript(SIX_ADD_CHILD, p);
    assert.ok(r.issues.some((i) => i.rule_id === NODES_RULE), `must flag ${p}`);
  }
});

test("an unacknowledged _draw still warns", () => {
  const r = validateGdscript("extends Node2D\nfunc _draw():\n\tdraw_circle(Vector2.ZERO, 4, Color.RED)\n");
  assert.ok(r.issues.some((i) => i.rule_id === DRAW_RULE));
});

test("a _draw acknowledged on its own line produces no finding", () => {
  const code = `extends Node2D\nfunc _draw():  # validate-allow: ${DRAW_RULE}\n\tpass\n`;
  const r = validateGdscript(code);
  assert.ok(!r.issues.some((i) => i.rule_id === DRAW_RULE));
});

test("a _draw acknowledged in the file header produces no finding", () => {
  const code = `# Debug overlay.\n# validate-allow: ${DRAW_RULE}\nextends Node2D\nfunc _draw():\n\tpass\n`;
  const r = validateGdscript(code);
  assert.ok(!r.issues.some((i) => i.rule_id === DRAW_RULE));
});

test("an acknowledgement only covers the named rule, its line, and the header", () => {
  const otherRule = `extends Node2D\nfunc _draw():  # validate-allow: ${NODES_RULE}\n\tpass\n`;
  assert.ok(validateGdscript(otherRule).issues.some((i) => i.rule_id === DRAW_RULE));
  const notHeader = `extends Node2D\n# validate-allow: ${DRAW_RULE}\nfunc _draw():\n\tpass\n`;
  assert.ok(
    validateGdscript(notHeader).issues.some((i) => i.rule_id === DRAW_RULE),
    "a mid-file comment on another line is neither line- nor header-scoped",
  );
});

test("a header acknowledgement suppresses a threshold rule", () => {
  const code = `# validate-allow: ${NODES_RULE}\n${SIX_ADD_CHILD}`;
  const r = validateGdscript(code, "res://scripts/board.gd");
  assert.ok(!r.issues.some((i) => i.rule_id === NODES_RULE));
});

// --- idx57: path-mode (read file server-side), constrained -----------------------

function mkProject(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vgs-proj-")));
}

test("validateGdscriptFile reads and validates a whole in-project .gd", () => {
  const root = mkProject();
  const file = path.join(root, "scripts", "big.gd");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "extends Node\nfunc _ready():\n\texport var x = 1\n"); // 3.x syntax
  try {
    const r = validateGdscriptFile(file, { root });
    assert.equal(r.valid, false, "the 3.x `export var` in the file must be caught");
    assert.ok(r.issues.some((i) => i.rule_id === "gdscript/export-annotation"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("path-mode REJECTS a file that resolves outside the project root", () => {
  const root = mkProject();
  const outside = path.join(os.tmpdir(), `vgs-outside-${process.pid}.gd`);
  fs.writeFileSync(outside, "extends Node\n");
  try {
    assert.throws(() => validateGdscriptFile(outside, { root }), FileValidationError);
    assert.throws(() => validateGdscriptFile("../escape.gd", { root }), FileValidationError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test("path-mode ACCEPTS a file under a `..name` dir (a child, not an escape)", () => {
  const root = mkProject();
  const file = path.join(root, "..addons", "ok.gd");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "extends Node\n");
  try {
    assert.doesNotThrow(() => validateGdscriptFile(file, { root }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("path-mode REJECTS a non-.gd file", () => {
  const root = mkProject();
  const txt = path.join(root, "notes.txt");
  fs.writeFileSync(txt, "extends Node\n");
  try {
    assert.throws(() => validateGdscriptFile(txt, { root }), FileValidationError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("path-mode REJECTS a directory (even named *.gd) — no read on a non-regular file", () => {
  const root = mkProject();
  const dirGd = path.join(root, "weird.gd");
  fs.mkdirSync(dirGd);
  try {
    assert.throws(() => validateGdscriptFile(dirGd, { root }), FileValidationError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("path-mode REJECTS a file over the size cap BEFORE reading it", () => {
  const root = mkProject();
  const big = path.join(root, "huge.gd");
  fs.writeFileSync(big, Buffer.alloc(8 * 1024 * 1024 + 1, 0x61)); // 8 MiB + 1
  try {
    assert.throws(() => validateGdscriptFile(big, { root }), FileValidationError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validateGdscriptFile throws on a missing path (caller reports it)", () => {
  const root = mkProject();
  try {
    assert.throws(() => validateGdscriptFile("scripts/nope.gd", { root }), FileValidationError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// --- resolveProjectTargets -------------------------------------------------------

test("resolveProjectTargets reads scope-state targets, else undefined", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vgs-state-"));
  const stateDir = path.join(dir, ".playdreams", "var", "state");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "scope-state.json"),
    JSON.stringify({ targets: ["android"] }),
  );
  try {
    assert.deepEqual(resolveProjectTargets(dir), ["android"]);
    assert.equal(resolveProjectTargets(path.join(dir, "nope")), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- M6.1: the wrapper runs the shared engine ------------------------------------

test("class_name is an error only against known autoload names; unknown advises", () => {
  const code = "extends Node\nclass_name GameState\n";
  const RULE = "gdscript/class-name-autoload";
  const hit = validateGdscript(code, "res://scripts/g.gd", { autoloads: ["GameState"] });
  assert.equal(hit.valid, false);
  assert.ok(hit.issues.some((i) => i.rule_id === RULE && i.severity === "error"));
  const clean = validateGdscript(code, "res://autoload/g.gd", { autoloads: ["Audio"] });
  assert.ok(!clean.issues.some((i) => i.rule_id === RULE));
  const unknown = validateGdscript(code, "res://autoload/g.gd");
  assert.equal(unknown.valid, true);
  assert.ok(unknown.issues.some((i) => i.rule_id === RULE && i.severity === "warning"));
});

test("Godot 4 connect and emit_signal are not errors", () => {
  const r = validateGdscript('func f():\n\tobj.connect("sig", cb)\n\temit_signal("x")\n');
  assert.equal(r.valid, true);
});
