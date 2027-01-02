import assert from "node:assert/strict";
import { relative } from "node:path";
import { test } from "node:test";
import { ASSET_ROOT, canonicalAssetRoot, ENGINE_ARTIFACTS } from "./materiality-engines.mjs";
import {
  adapterFor,
  COMMON_SKIP_DIRS,
  codeExtFor,
  ENGINE_ADAPTERS,
  EngineUnknownError,
  producersFor,
  resolvedReferenceAdapter,
  routeRootsFor,
  routeTemplateFor,
  skipDirRe,
  tryAdapterFor,
} from "./reference-engine-adapter.mjs";

test("one entry per supported engine; markers come from the materiality table, never a copy", () => {
  assert.deepEqual(Object.keys(ENGINE_ADAPTERS).sort(), ["godot", "unity", "web"]);
  for (const e of Object.keys(ENGINE_ADAPTERS))
    assert.equal(ENGINE_ADAPTERS[e].markers, ENGINE_ARTIFACTS[e].markers, e);
});

test("an unknown engine is REFUSED, not defaulted to Godot", () => {
  assert.throws(() => adapterFor("unreal"), EngineUnknownError);
  assert.throws(() => adapterFor(undefined), EngineUnknownError);
  assert.throws(() => routeTemplateFor({ engine: null, gameDir: "Game" }), EngineUnknownError);
  assert.throws(() => codeExtFor("unreal"), EngineUnknownError);
  assert.equal(tryAdapterFor("unreal"), null);
});

test("skip dirs exclude build/capture output and harness dirs on every engine, caches per engine", () => {
  const g = skipDirRe(adapterFor("godot"));
  for (const d of [
    "dist",
    "Library",
    "screenshots",
    ".godot",
    "node_modules",
    "results",
    ".playdreams",
    "harness-dev",
  ])
    assert.ok(g.test(d), d);
  for (const d of ["src", "art", "docs", "Assets", "public"]) assert.ok(!g.test(d), d);
  assert.ok(skipDirRe(adapterFor("unity")).test("Temp"));
  assert.ok(skipDirRe(adapterFor("web")).test(".vite"));
  assert.ok(COMMON_SKIP_DIRS.includes("screenshots"));
});

test("route roots: the WHOLE game dir is the manifest; the assets root is DERIVED from the materiality table", () => {
  for (const [engine, gameDir] of [
    ["godot", "Game"],
    ["unity", "Game"],
    ["web", "game"],
    ["godot", "."],
  ]) {
    const r = routeRootsFor({ engine, gameDir });
    assert.deepEqual(r.buildManifest, gameDir === "." ? ["."] : [gameDir, "docs"]);
    assert.equal(r.buildRoot, gameDir);
    assert.equal(
      r.assetsRoot,
      relative(".", canonicalAssetRoot(ENGINE_ARTIFACTS[engine], gameDir)).replaceAll("\\", "/"),
      `${engine} derives, never restates`,
    );
  }
  assert.equal(
    routeRootsFor({ engine: "unity", gameDir: "Game" }).assetsRoot,
    `Game/Assets/${ASSET_ROOT}`,
  );
  const t = routeTemplateFor({ engine: "godot", gameDir: "Game" });
  for (const k of [
    "slots",
    "provenance",
    "measurements",
    "absenceList",
    "docs",
    "capture",
    "contentRoles",
    "pinnedFrames",
    "screen",
    "playerDrivenArgs",
    "dimension",
    "roleBindings",
    "identityManifest",
    "schemaVersion",
  ])
    assert.ok(k in t, k);
});

test("codeExt per engine; producers say what exists and with what provenance", () => {
  assert.ok(codeExtFor("godot").test("a/b.gd") && !codeExtFor("godot").test("a/b.cs"));
  assert.ok(codeExtFor("unity").test("Assets/X.prefab"));
  assert.ok(codeExtFor("web").test("src/main.ts"));
  assert.deepEqual(producersFor("godot"), {
    playerDriven: { static: "godot", behavioural: "run-capture" },
    sceneBinding: "godot",
    controlsWitness: "godot", // Task 1.12 landed the Godot producer
    capture: "run-capture.mjs",
    captureProvenance: "runner",
  });
  assert.equal(producersFor("unity").captureProvenance, "agent-mediated");
  // Arc 2 Task 2.3: Unity gained a static player-driven audit (auditUnityProject over startup scripts).
  assert.equal(producersFor("unity").playerDriven.static, "unity");
  assert.equal(producersFor("unity").playerDriven.behavioural, "frames");
  assert.equal(producersFor("unity").sceneBinding, "unity"); // Arc 2 Task 2.4 filled it
  assert.equal(producersFor("web").sceneBinding, null); // Arc 3 fills it
  // D10: Godot has a runner-bound controls-witness producer (Task 1.12); web is Task 3.6, Unity stays
  // agent-mediated.
  assert.equal(producersFor("godot").controlsWitness, "godot");
  for (const e of ["unity", "web"]) assert.equal(producersFor(e).controlsWitness, null, e);
});

// ── Arc 2 Task 2.1: Unity route-roots regression pin (LITERAL, mirrors the Godot derivation) ──
// The engine-neutral routeRootsFor already derives this; this pin freezes the exact Unity strings so
// a change to canonicalAssetRoot or the Unity assetParent (Assets/) can't silently move them.
test("unity route roots pin: assetsRoot is the literal Game/Assets/art; whole game dir is the manifest", () => {
  const r = routeRootsFor({ engine: "unity", gameDir: "Game" });
  assert.equal(r.assetsRoot, "Game/Assets/art");
  assert.equal(r.buildRoot, "Game");
  assert.deepEqual(r.buildManifest, ["Game", "docs"]);
});

test("resolvedReferenceAdapter: REFUSES a pending gate or an unsupported config engine (terra C1)", () => {
  const godot = { engine: "godot" };
  const resolved = { engine: { engineGate: "resolved", engine: "godot" } };
  assert.equal(resolvedReferenceAdapter({ cfg: godot, state: resolved }), adapterFor("godot"));
  // gate not resolved -> refuse (never the pre-seeded default)
  assert.throws(
    () =>
      resolvedReferenceAdapter({
        cfg: godot,
        state: { engine: { engineGate: "pending", engine: "godot" } },
      }),
    EngineUnknownError,
  );
  assert.throws(() => resolvedReferenceAdapter({ cfg: godot, state: {} }), /not "resolved"/);
  // gate resolved but config engine unsupported/absent -> refuse by name
  assert.throws(
    () => resolvedReferenceAdapter({ cfg: { engine: "unreal" }, state: resolved }),
    /select-engine/,
  );
  assert.throws(() => resolvedReferenceAdapter({ cfg: {}, state: resolved }), EngineUnknownError);
});
