import assert from "node:assert/strict";
import { test } from "node:test";
import { binderEngine, unsupportedRefusal } from "./art-wired-cli.mjs";
import { EngineUnknownError } from "./reference-engine-adapter.mjs";
import { initState } from "./scope-state.mjs";

// ── Arc 2 Task 2.4: a binder reporting unsupported (binary) scenes is UNVERIFIABLE, not clean. The CLI
// exits 2 naming them; this is the message it prints on that path. ─────────────────────────────────
test("unsupportedRefusal names binary scenes; nothing to refuse -> null", () => {
  assert.equal(unsupportedRefusal([]), null);
  assert.equal(unsupportedRefusal(undefined), null);
  const note = unsupportedRefusal(["Assets/Scenes/Loading.unity", "Assets/Scenes/pet_grid.unity"]);
  assert.match(note, /ENGINE BINDING NOT CHECKED/);
  assert.match(note, /Assets\/Scenes\/Loading\.unity, Assets\/Scenes\/pet_grid\.unity/);
});

// A reference ledger advanced (or not) past the engine gate.
function refState({ gate = "resolved", engine = "godot" } = {}) {
  const s = initState({ name: "R", mode: "reference", lane: "production" });
  s.engine = { engineGate: gate, engine };
  return s;
}

// ── terra R4: art-wired resolves its binder engine STRICTLY on a reference project — never the
// projectEngine pre-seeded Godot fallback. ────────────────────────────────────────────────────────
test("binderEngine refuses a reference project whose engine gate is still pending (no Godot fallback)", () => {
  // initState pre-seeds engine "godot"; the OLD `projectEngine(...)` returned "godot" and the Godot
  // binder was silently selected. It must throw instead.
  assert.throws(
    () => binderEngine({ cfg: { engine: "godot" }, state: refState({ gate: "pending" }) }),
    EngineUnknownError,
  );
});

test("binderEngine returns the resolved reference engine, and refuses an unsupported one", () => {
  assert.equal(
    binderEngine({
      cfg: { engine: "godot" },
      state: refState({ gate: "resolved", engine: "godot" }),
    }),
    "godot",
  );
  // Resolved gate but an unsupported CONFIG engine still throws (adapterFor refuses it by name).
  assert.throws(
    () =>
      binderEngine({
        cfg: { engine: "unreal" },
        state: refState({ gate: "resolved", engine: "unreal" }),
      }),
    EngineUnknownError,
  );
});

test("binderEngine keeps the legacy projectEngine resolution for a non-reference project", () => {
  const s = initState({ name: "G", mode: "new", lane: "production" });
  assert.equal(binderEngine({ cfg: { engine: "godot" }, state: s }), "godot");
  // The projectEngine state fallback is intentional OFF the reference lane.
  assert.equal(
    binderEngine({ cfg: {}, state: { engine: { engine: "unity" } } }),
    "unity",
    "an ordinary project may still resolve its engine from the ledger",
  );
});
