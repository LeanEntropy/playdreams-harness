// reference-engine-adapter — the ONE place the reference route learns what an engine's artifacts,
// source files, skip dirs, capture path and producers are. Every per-engine literal the route used
// to hard-code for Godot lives here as a table keyed on engine; markers are READ from the materiality
// table (materiality-engines.mjs), never copied, so one edit changes both.
//
// FAIL CLOSED: an unknown or absent engine is REFUSED (EngineUnknownError), never defaulted to Godot
// — one engine's producers reaching another's project is the exact cross-contamination this route
// exists to refuse. `tryAdapterFor` is the only non-throwing reader, for the CLI marker fallback.
import { relative } from "node:path";
import { canonicalAssetRoot, ENGINE_ARTIFACTS } from "./materiality-engines.mjs";

export class EngineUnknownError extends Error {}

// Skipped on EVERY engine: VCS, deps, build/capture output, and the harness's own directories. A
// per-engine `skipDirs` adds the engine's caches (.godot, Library, .vite). None of these is a source
// or an asset, so none may enter the fingerprint or the discovery walk.
export const COMMON_SKIP_DIRS = [
  ".git",
  "node_modules",
  "results",
  "var",
  "dist",
  "build",
  "out",
  "coverage",
  ".vite",
  "playwright-report",
  "test-results",
  "Library",
  "Temp",
  "Logs",
  "obj",
  "UserSettings",
  "screenshots",
  ".playdreams",
  ".claude",
  "_bmad",
  "harness-dev",
  ".worktrees",
];

export const ENGINE_ADAPTERS = {
  godot: {
    engine: "godot",
    markers: ENGINE_ARTIFACTS.godot.markers,
    skipDirs: [".godot", ".import", ".export"],
    codeExt: /\.(gd|tscn)$/i,
    bundledCorpora: [
      ".playdreams/mcp-servers/godot-game-engineering/resources",
      ".playdreams/code-templates",
    ],
    playerDriven: { static: "godot", behavioural: "run-capture" },
    sceneBinding: "godot",
    capture: "run-capture.mjs",
    captureProvenance: "runner",
    // D10: the controls-witness PRODUCER for this engine. Godot landed it (Task 1.12,
    // controls-witness-godot.mjs); web is Task 3.6. When set, the route's controls-witness row runs
    // for real (a declared play-witness.json + a passing record); until a project declares one it is
    // still UNVERIFIED [cannot-judge] — a producer existing is not a witness having been measured.
    controlsWitness: "godot",
  },
  unity: {
    engine: "unity",
    markers: ENGINE_ARTIFACTS.unity.markers,
    skipDirs: [".vs", ".idea"],
    codeExt: /\.(cs|unity|prefab)$/i,
    bundledCorpora: [
      ".playdreams/engines/unity/templates",
      ".playdreams/engines/unity/mcp-wrap/templates",
    ],
    playerDriven: { static: "unity", behavioural: "frames" },
    // Arc 2 Task 2.4: the Unity scene binder (art-scene-binding-unity.mjs) — a slot binds through its
    // own script's GUID + object fileID + field; a binary-serialized scene is unsupported/unverifiable.
    sceneBinding: "unity",
    capture: "unity-capture (MCP) -> unity-verify-record.mjs --png",
    captureProvenance: "agent-mediated",
    controlsWitness: null,
  },
  web: {
    engine: "web",
    markers: ENGINE_ARTIFACTS.web.markers,
    skipDirs: [".cache"],
    codeExt: /\.(ts|tsx|js|mjs|html)$/i,
    bundledCorpora: [
      ".playdreams/engines/web/templates",
      ".playdreams/engines/web/agent-extensions/phaser-skills",
    ],
    playerDriven: { static: null, behavioural: null },
    // Arc 3 fills sceneBinding.
    sceneBinding: null,
    capture: "run-web-capture.mjs --shot",
    captureProvenance: "runner",
    controlsWitness: null,
  },
};

export function adapterFor(engine) {
  const a = ENGINE_ADAPTERS[engine ?? ""];
  if (!a)
    throw new EngineUnknownError(
      `unknown engine ${JSON.stringify(engine ?? null)} — resolve it with /select-engine (godot | unity | web); nothing here defaults`,
    );
  return a;
}

export const tryAdapterFor = (engine) => ENGINE_ADAPTERS[engine ?? ""] ?? null;

// STRICT resolver for the reference lane (terra C1). A reference project may NOT run against the
// engine `initState` pre-seeds (`{engineGate:"pending", engine:"godot"}`): the whole route — the skip
// set, the fingerprint, the producers, the containment — depends on the engine actually being chosen.
// So the ledger's engine gate must be RESOLVED and the CONFIG engine must be a supported one; anything
// else THROWS (EngineUnknownError, naming /select-engine). Callers on a reference path use this instead
// of `projectEngine`, whose state fallback re-introduces exactly the pre-seeded Godot this refuses.
export function resolvedReferenceAdapter({ cfg, state } = {}) {
  const gate = state?.engine?.engineGate;
  if (gate !== "resolved")
    throw new EngineUnknownError(
      `the engine gate is ${JSON.stringify(gate ?? null)}, not "resolved" — a reference project may not run against the pre-seeded default; resolve it with /select-engine first`,
    );
  return adapterFor(cfg?.engine); // throws on an unsupported/absent CONFIG engine (no state fallback)
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const skipDirRe = (a) =>
  new RegExp(`^(${[...new Set([...COMMON_SKIP_DIRS, ...a.skipDirs])].map(esc).join("|")})$`);

export const codeExtFor = (e) => adapterFor(e).codeExt;

// The RUNTIME-SOURCE extensions per engine: hand-editable code and style/shader sources the
// materiality artifact TABLE does not list (it enumerates scenes, objects, levels and images). Kept
// beside the adapters so the protected source set is ONE union, never two lists that drift.
const RUNTIME_SOURCE_EXT = {
  godot: [".gd", ".cs", ".gdshader", ".gdshaderinc"],
  unity: [".cs"],
  web: [".ts", ".tsx", ".js", ".mjs", ".css"],
};

// The editable STRUCTURAL artifacts the materiality table declares — an engine's serialized scenes
// and object/data resources (scene ∪ object). Every one is an engine-distinctive, hand-editable
// source, so a production write to it must be gated exactly like code.
//
// The `level` row is deliberately NOT unioned in: its generic data formats (`.json`, `.csv`) collide
// with ubiquitous non-game config — `package.json`, `tsconfig.json`, a repo lockfile — and gating
// those by bare extension over-blocks an ordinary write the build never made. Where a level format IS
// engine-distinctive (Godot `.tres`/`.res`) it already appears in `object`; where `.json` is the
// engine's SCENE format (web), it appears in `scene` and is covered. So nothing the finding names is
// lost, and no config file is falsely gated.
export function artifactSourceExt(engine) {
  const spec = ENGINE_ARTIFACTS[engine];
  if (!spec) return [];
  const img = new Set((spec.image ?? []).map((e) => e.toLowerCase()));
  return [...new Set([...spec.scene, ...spec.object])].filter((e) => !img.has(e.toLowerCase()));
}

// THE PROTECTED SOURCE SET (terra R2). Every engine source artifact a reference-lane production write
// is gated on: the runtime code/style sources UNION the materiality table's structural artifacts. One
// derivation from the table, so a scene/resource kind the table already declares editable — Godot
// `.scn`/`.res`/`.gdshaderinc`, a web `.html`/`.json` scene, `.css` — can never again bypass the gate
// as "neither code nor art". An unknown engine is REFUSED (adapterFor throws).
export function sourceExtFor(engine) {
  adapterFor(engine);
  return [...new Set([...(RUNTIME_SOURCE_EXT[engine] ?? []), ...artifactSourceExt(engine)])];
}
export const bundledCorporaFor = (e) => adapterFor(e).bundledCorpora;
export function producersFor(e) {
  const a = adapterFor(e);
  return {
    playerDriven: { ...a.playerDriven },
    sceneBinding: a.sceneBinding,
    controlsWitness: a.controlsWitness ?? null,
    capture: a.capture,
    captureProvenance: a.captureProvenance,
  };
}

// THE WHOLE game dir is the build manifest; the assets root is DERIVED from the materiality table
// (canonicalAssetRoot), never restated here. `gameDir === "."` is a repo-root project.
export function routeRootsFor({ engine, gameDir = "." } = {}) {
  adapterFor(engine); // refuse an unknown engine before deriving anything
  const g = String(gameDir).replace(/\\/g, "/").replace(/\/+$/, "") || ".";
  const assetsRoot = relative(".", canonicalAssetRoot(ENGINE_ARTIFACTS[engine], g)).replaceAll(
    "\\",
    "/",
  );
  return { buildManifest: g === "." ? ["."] : [g, "docs"], buildRoot: g, assetsRoot };
}

// terra R5: the problems a declared route.buildManifest has BEFORE it can state a completion. An
// empty manifest names no tree; a manifest that omits the resolved game root (routeRootsFor's
// required roots — the game dir + docs) fingerprints a SUBSET, so later edits to the omitted files
// never invalidate a passing result — stale completion evidence. The required roots are DERIVED from
// the engine + gameDir, never trusted from the route. Returns [] when the manifest covers them.
export function manifestProblems(declared, { engine, gameDir = "." } = {}) {
  const roots = Array.isArray(declared) ? declared : [];
  if (!roots.length)
    return [
      "route.buildManifest is empty — a result that names no tree is a statement about nothing",
    ];
  const norm = (p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "") || ".";
  const have = new Set(roots.map(norm));
  const missing = routeRootsFor({ engine, gameDir }).buildManifest.filter(
    (r) => !have.has(norm(r)),
  );
  return missing.length
    ? [
        `route.buildManifest does not cover the resolved game root — it omits ${missing.join(", ")}. A manifest that leaves out the game tree fingerprints a subset, so later edits to the omitted files never invalidate a passing result (stale completion evidence). Derive it from the engine and gameDir: reference-route.mjs --template.`,
      ]
    : [];
}

export function routeTemplateFor({ engine, gameDir = "." } = {}) {
  const roots = routeRootsFor({ engine, gameDir });
  return {
    schemaVersion: 1,
    ...roots,
    slots: "slots.json",
    provenance: "art-provenance.json",
    identityManifest: null,
    roleBindings: "icon-role-bindings.json",
    measurements: ".playdreams/var/reference/measurements.json",
    absenceList: ".playdreams/var/reference/absence-list.json",
    docs: "docs",
    capture: null,
    contentRoles: "content-roles.json",
    pinnedFrames: null,
    screen: "gameplay",
    playerDrivenArgs: ["--run"],
    dimension: "2d",
  };
}
