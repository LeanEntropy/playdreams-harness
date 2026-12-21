import assert from "node:assert/strict";
import { test } from "node:test";
import { pushInputVerdict } from "./push-input-lint.mjs";

const file = (content) => [{ path: "check.gd", content }];

test("flags a single-argument push_input (missing in_local_coords)", () => {
  const v = pushInputVerdict(file("func _run():\n\tget_viewport().push_input(click)\n"));
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "push-input-local-coords");
  assert.equal(v.violations[0].line, 2);
});

test("flags push_input(ev, false) explicitly", () => {
  const v = pushInputVerdict(file("\tvp.push_input(ev, false)\n"));
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "push-input-local-coords");
});

test("accepts push_input(ev, true)", () => {
  const v = pushInputVerdict(file("\tvp.push_input(ev, true)\n"));
  assert.equal(v.ok, true);
});

test("accepts a call whose event is a nested expression, second arg true", () => {
  const v = pushInputVerdict(file("\tvp.push_input(make_event(x, y), true)\n"));
  assert.equal(v.ok, true);
});

test("flags parse_input_event use", () => {
  const v = pushInputVerdict(file("\tInput.parse_input_event(ev)\n"));
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "parse-input-event-headless");
});

test("a mention in a comment or string never fires", () => {
  const v = pushInputVerdict(
    file('# always push_input(ev) needs coords\nvar note = "call parse_input_event first"\n'),
  );
  assert.equal(v.ok, true);
});

test("good fixture with correct usage stays green", () => {
  const good = [
    "func _run():",
    "\tvar ev = InputEventMouseButton.new()",
    "\tget_viewport().push_input(ev, true)",
    "\tbutton._gui_input(ev)",
  ].join("\n");
  assert.equal(pushInputVerdict(file(good)).ok, true);
});
