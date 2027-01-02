import assert from "node:assert/strict";
import { test } from "node:test";
import {
  controlsWitnessGodot,
  judgeWitness,
  parseWitnessOutput,
} from "./controls-witness-godot.mjs";

// A capture double: returns a fixed status and stdout, ignoring the launch. `emit(before, after)`
// builds the two [WITNESS] lines the Godot autoload prints; other lines around them are noise the
// parser must skip.
const cap = (status, stdout) => async () => ({ status, stdout });
const emit = (before, after) =>
  `Godot Engine v4.6.2\n[WITNESS] before=${JSON.stringify(before)}\n[WITNESS] after=${JSON.stringify(after)}\n`;

const clickLt = { id: "w1", action: { type: "click" }, expect: { path: "player.x", op: "lt" } };

// ── parseWitnessOutput ──────────────────────────────────────────────────────
test("parseWitnessOutput pulls before and after out of the marker lines", () => {
  const p = parseWitnessOutput(
    '[WITNESS] before={"player":{"x":100}}\n[WITNESS] after={"player":{"x":60}}',
  );
  assert.deepEqual(p, { before: { player: { x: 100 } }, after: { player: { x: 60 } } });
});

test("parseWitnessOutput returns null when after is missing — an unfinished run is never a pass", () => {
  assert.equal(parseWitnessOutput('[WITNESS] before={"player":{"x":100}}'), null);
  assert.equal(parseWitnessOutput(""), null);
  assert.equal(parseWitnessOutput("[WITNESS] before={bad json}\n[WITNESS] after={also bad}"), null);
});

// ── judgeWitness: the null-guard (spike finding #3) ─────────────────────────
test("judgeWitness treats a null observed as unresolved, never a pass — even for eq", () => {
  const eqNull = {
    id: "w",
    action: { type: "click" },
    expect: { path: "GameState.missing", op: "eq" },
  };
  const j = judgeWitness(eqNull, {
    before: { GameState: { missing: null } },
    after: { GameState: { missing: null } },
  });
  assert.equal(j.ok, false);
  assert.equal(j.unresolved, true);
  // A real boolean/zero consequence is NOT null and must still be judgeable.
  const boolW = {
    id: "b",
    action: { type: "click" },
    expect: { path: "paused", op: "eq", value: false },
  };
  assert.equal(
    judgeWitness(boolW, { before: { paused: true }, after: { paused: false } }).ok,
    true,
  );
});

// ── controlsWitnessGodot with a capture double ──────────────────────────────
test("a witness whose consequence moved as declared passes", async () => {
  const r = await controlsWitnessGodot({
    witnesses: [clickLt],
    captureFn: cap("no_marker", emit({ player: { x: 100 } }, { player: { x: 60 } })),
  });
  assert.equal(r.status, "ok");
  assert.equal(r.results[0].ok, true);
  assert.equal(r.results[0].observed, 60);
});

test("equal snapshots fail (the consequence did not move) and still report the observed value", async () => {
  const r = await controlsWitnessGodot({
    witnesses: [clickLt],
    captureFn: cap("no_marker", emit({ player: { x: 100 } }, { player: { x: 100 } })),
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].observed, 100);
});

test("a run that timed out makes the suite unverifiable — never a silent pass", async () => {
  const r = await controlsWitnessGodot({ witnesses: [clickLt], captureFn: cap("timeout", "") });
  assert.equal(r.status, "unverifiable");
  assert.equal(r.results[0].ok, false);
});

test("a run that printed no [WITNESS] markers is unverifiable, not a pass", async () => {
  const r = await controlsWitnessGodot({
    witnesses: [clickLt],
    captureFn: cap("no_marker", "Godot booted, then nothing\n"),
  });
  assert.equal(r.status, "unverifiable");
  assert.equal(r.results[0].ok, false);
});
