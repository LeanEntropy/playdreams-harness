import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./engine-gate.mjs";

const resolved = { engine: { engineGate: "resolved" } };
const pending = { engine: { engineGate: "pending" } };

test("blocks technical-design.md write when engineGate pending", () => {
  const d = decide(
    { tool_name: "Write", tool_input: { file_path: "docs/technical-design.md" } },
    () => pending,
  );
  assert.equal(d.block, true);
});

test("allows technical-design.md write when engineGate resolved", () => {
  const d = decide(
    { tool_name: "Write", tool_input: { file_path: "docs/technical-design.md" } },
    () => resolved,
  );
  assert.equal(d.block, false);
});

test("ignores writes to other files", () => {
  const d = decide(
    { tool_name: "Write", tool_input: { file_path: "scripts/player.gd" } },
    () => pending,
  );
  assert.equal(d.block, false);
});

test("allows when no scope-state exists yet (gate not engaged)", () => {
  const d = decide(
    { tool_name: "Edit", tool_input: { file_path: "docs/technical-design.md" } },
    () => null,
  );
  assert.equal(d.block, false);
});
