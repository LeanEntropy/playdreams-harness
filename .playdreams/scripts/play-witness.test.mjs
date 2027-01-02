import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  loadWitnesses,
  validateWitnesses,
  verifyRecordDoc,
  WITNESS_FILE,
  witnessRecord,
  witnessVerdict,
} from "./play-witness.mjs";

test("witnessVerdict compares a gameplay consequence, never a clock", () => {
  assert.equal(
    witnessVerdict({
      before: { player: { x: 100 } },
      after: { player: { x: 60 } },
      expect: { path: "player.x", op: "lt" },
    }).ok,
    true,
  );
  assert.equal(
    witnessVerdict({
      before: { player: { x: 100 } },
      after: { player: { x: 100 } },
      expect: { path: "player.x", op: "lt" },
    }).ok,
    false,
  );
  assert.equal(
    validateWitnesses({
      schemaVersion: 1,
      witnesses: [
        {
          id: "w",
          action: { type: "key", key: "ArrowLeft", holdMs: 400 },
          expect: { path: "frame", op: "gt" },
        },
      ],
    }).errors.length,
    1,
    "frame is a clock",
  );
  assert.equal(loadWitnesses(makeTempDir("pw-none-")).status, "absent");
});

test("a well-formed suite validates and loads; an absolute value comparison uses expect.value", () => {
  const doc = {
    schemaVersion: 1,
    witnesses: [
      {
        id: "move-left",
        action: { type: "key", key: "ArrowLeft", holdMs: 400 },
        expect: { path: "player.x", op: "lt" },
      },
      {
        id: "score",
        action: { type: "click", x: 0.5, y: 0.5 },
        expect: { path: "score", op: "eq", value: 10 },
      },
    ],
  };
  assert.equal(validateWitnesses(doc).ok, true);
  const dir = makeTempDir("pw-ok-");
  writeFileSync(join(dir, WITNESS_FILE), JSON.stringify(doc));
  assert.equal(loadWitnesses(dir).status, "ok");
  assert.equal(
    witnessVerdict({
      before: {},
      after: { score: 10 },
      expect: { path: "score", op: "eq", value: 10 },
    }).ok,
    true,
  );
  assert.equal(
    witnessVerdict({
      before: {},
      after: { score: 9 },
      expect: { path: "score", op: "eq", value: 10 },
    }).ok,
    false,
  );
});

test("witnessRecord is ok only when every result passed; absent when nothing was declared", () => {
  assert.equal(witnessRecord({ results: [{ ok: true }, { ok: true }], engine: "godot" }).ok, true);
  assert.equal(
    witnessRecord({ results: [{ ok: true }, { ok: false }], engine: "godot" }).ok,
    false,
  );
  const none = witnessRecord({ results: [], engine: "godot" });
  assert.equal(none.status, "absent");
  assert.equal(none.ok, false);
});

test("verifyRecordDoc: the completion verdict passes only a measured, all-passing record", () => {
  // A passing producer record.
  assert.equal(
    verifyRecordDoc({
      controlsWitness: {
        status: "ok",
        ok: true,
        engine: "godot",
        results: [{ id: "w", ok: true }],
      },
    }).ok,
    true,
  );
  // No record at all, an "absent" (measured nothing) record, an unverifiable run, and a failing
  // witness are all FAIL — a build that never proved a real input reached the game is not done.
  assert.equal(verifyRecordDoc({}).ok, false);
  assert.equal(verifyRecordDoc(null).ok, false);
  assert.equal(
    verifyRecordDoc({ controlsWitness: { status: "absent", ok: false, results: [] } }).ok,
    false,
  );
  assert.equal(
    verifyRecordDoc({ controlsWitness: { status: "unverifiable", ok: false, results: [] } }).ok,
    false,
  );
  assert.equal(
    verifyRecordDoc({
      controlsWitness: { status: "ok", ok: false, results: [{ id: "w", ok: false }] },
    }).ok,
    false,
  );
});
