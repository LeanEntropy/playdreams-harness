// M6.7: the "gdscript rules" telemetry block, over the write-time hook's hookgate events (gate
// "gdscript-rules", action block|warn|pass|not-evaluated, rules on all but not-evaluated).
import assert from "node:assert/strict";
import { test } from "node:test";
import { GATE, renderGdscriptRules, tallyGdscriptRules } from "./gdscript-rules-report.mjs";

const ev = (action, rules, extra = {}) => ({
  kind: "hookgate",
  gate: GATE,
  action,
  rules,
  ...extra,
});
const EVENTS = [
  ev("pass", []),
  ev("pass", []),
  ev("warn", ["gdscript/emit-signal-old"]),
  ev("warn", ["gdscript/class-name-autoload:unresolved"]),
  ev("block", ["gdscript/yield-to-await", "security/os-execute"], { file: "a.gd" }),
  ev("block", ["security/os-execute", "security/os-execute"], { file: "b.gd" }),
  ev("pass", [], { waived: ["security/os-execute"] }),
  { kind: "hookgate", gate: GATE, action: "not-evaluated", reason: "no rule file", file: "c.gd" },
  { kind: "hookgate", gate: "engine", action: "block" },
  { kind: "mcp", server: "x" },
];

test("tally: writes checked, blocked, warned, unresolved, per-rule hits and waivers", () => {
  const t = tallyGdscriptRules(EVENTS);
  assert.equal(t.checked, 7);
  assert.equal(t.notEvaluated, 1);
  assert.equal(t.blocked, 2);
  assert.equal(t.warned, 2);
  assert.equal(t.passed, 3);
  assert.equal(t.unresolved, 1);
  assert.deepEqual(t.rules.get("security/os-execute"), { writes: 2, blocked: 2, waived: 1 });
  assert.deepEqual(t.rules.get("gdscript/yield-to-await"), { writes: 1, blocked: 1, waived: 0 });
  assert.deepEqual(t.rules.get("gdscript/emit-signal-old"), { writes: 1, blocked: 0, waived: 0 });
  assert.equal(t.rules.has("gdscript/class-name-autoload:unresolved"), false);
});

test("render: the counts and one row per rule, most hits first", () => {
  const out = renderGdscriptRules(EVENTS);
  assert.match(out, /gdscript rules \(write-time hook\)/);
  assert.match(out, /writes checked\s+7/);
  assert.match(out, /blocked\s+2/);
  assert.match(out, /warned\s+2/);
  assert.match(out, /not evaluated\s+1/);
  assert.match(out, /unresolved class_name\s+1/);
  assert.match(out, /waived\s+1/);
  const rows = out.split("\n").filter((l) => /^(security|gdscript)\//.test(l));
  assert.match(rows[0], /^security\/os-execute\s+2\s+2\s+1/);
  assert.equal(rows.length, 3);
});

test("render: no events reads as absence of data, never as clean", () => {
  assert.match(renderGdscriptRules([]), /no gdscript-rules events recorded/);
});
