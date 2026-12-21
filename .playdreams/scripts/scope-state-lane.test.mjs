import assert from "node:assert/strict";
import test from "node:test";
import {
  GateError,
  initState,
  resolveEngineGate,
  setLane,
  setStage,
  summarizeState,
} from "./scope-state.mjs";

test("initState defaults to the production lane; prototype is honored", () => {
  assert.equal(initState().lane, "production");
  assert.equal(initState({ lane: "prototype" }).lane, "prototype");
  assert.equal(initState({ lane: "bogus" }).lane, "production");
});

test("setLane validates and flips (the /promote transition)", () => {
  const s = initState({ lane: "prototype" });
  assert.equal(setLane(s, "production").lane, "production");
  assert.throws(() => setLane(s, "demo"), GateError);
});

test("prototype lane: engine resolves without Gate B, implementation enters without Gate C", () => {
  let s = initState({ lane: "prototype" });
  s = resolveEngineGate(s, "godot", "4.6");
  assert.equal(s.engine.engineGate, "resolved");
  s = setStage(s, "implementation");
  assert.equal(s.stage, "implementation");
});

test("production lane: gate order still enforced (incl. legacy states with no lane field)", () => {
  const s = initState();
  assert.throws(() => resolveEngineGate(s, "godot", "4.6"), GateError);
  assert.throws(() => setStage(s, "implementation"), GateError);
  const legacy = initState();
  delete legacy.lane; // state written before the lane field existed
  assert.throws(() => setStage(legacy, "implementation"), GateError);
});

test("summarizeState shows the lane; prototype shows gates n/a", () => {
  assert.match(summarizeState(initState()), /lane=production \| stage=intake \| gates A=/);
  assert.match(
    summarizeState(initState({ lane: "prototype" })),
    /lane=prototype .*gates n\/a \(prototype/,
  );
});
