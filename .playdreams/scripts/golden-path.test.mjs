import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "../hooks/engine-gate.mjs";
import { makeEntry, summarize } from "./run-log.mjs";
import { initState, resolveEngineGate, setStage, stampGate } from "./scope-state.mjs";

test("golden path: intake -> A -> B -> engine -> C -> implementation, with gate enforcement", () => {
  const now = () => "2026-06-01T00:00:00.000Z";
  let s = initState({ name: "Frog Jump", mode: "scratch" }, now);

  // technical-design.md write is blocked before the engine gate resolves
  assert.equal(
    decide({ tool_input: { file_path: "docs/technical-design.md" } }, () => s).block,
    true,
  );

  s = setStage(s, "discovery");
  s = setStage(s, "visual-direction");
  s = stampGate(s, "A_artDirection", now); // Gate A
  s = setStage(s, "gdd");
  s = stampGate(s, "B_gdd", now); // Gate B
  s = setStage(s, "engine-select");
  s = resolveEngineGate(s, "godot", "4.6", now); // engine gate

  // now technical-design.md write is allowed
  assert.equal(
    decide({ tool_input: { file_path: "docs/technical-design.md" } }, () => s).block,
    false,
  );

  s = setStage(s, "tech-design");
  s = stampGate(s, "C_readiness", now); // Gate C
  s = setStage(s, "implementation");
  assert.equal(s.stage, "implementation");
});

test("golden path: run-log captures one dispatch per role and a clean summary", () => {
  const rows = ["game-designer", "art-director", "architect", "dev-worker"].map((role) =>
    makeEntry(
      { role, model: "opus", taskType: "implement", task: "t", outcome: "pass" },
      () => "T",
    ),
  );
  const sum = summarize(rows);
  assert.equal(sum.byModel.opus.total, 4);
  assert.equal(sum.byModel.opus.passRate, 1);
});
