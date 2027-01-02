#!/usr/bin/env node
// PHASE 1 of "onboard the harness into an EXISTING game project" — run from a fresh harness clone,
// targeting the game path:  node .playdreams/scripts/onboard.mjs <game-path> [--engine X] [--game-dir <sub>] [--yes] [--dry-run]
// The game is LOCATED first (engine-detect locateGame): root marker = repo-root; one project 1-2 levels
// down = gameDir <sub> (subdir); several are never guessed — candidates + the --game-dir command print.
// Pre-flight is READ-ONLY: detect the engine, verify it's a game, scan for a GDD, rough-stage it. If the
// engine is unsupported (Unreal/unknown) or it doesn't look like a game, WARN and require --yes before any
// copy. Then reuse install-into.mjs (the safe, non-destructive installer) to place the harness, write an
// onboarding report into the project, and print the in-project step (`cd <game> && codex` → /setup-game).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ambiguousGameMessage,
  detectEngine,
  isSupportedEngine,
  locateGame,
} from "./engine-detect.mjs";
import { classifyVersion, FLOOR, untestedNote } from "./lib/engine-version.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { doneLines, installArgs, renderReportMd } from "./lib/onboard-output.mjs";
import { ONBOARDING_REPORT, ONBOARDING_REPORT_MD, STATE_DIR } from "./paths.mjs";

const GAME_DIR_SIGNALS = [
  "Assets",
  "scenes",
  "scripts",
  "src",
  "addons",
  "autoloads",
  "art",
  "assets",
  "Source",
];
const GDD_FILES = [
  "docs/GDD.md",
  "docs/gdd.md",
  "docs/game-brief.md",
  "docs/game-design.md",
  "docs/game-design-document.md",
  "docs/design.md",
  "Docs/GDD.md",
  "Docs/game-brief.md",
  "GDD.md",
  "DESIGN.md",
  "design.md",
];
const GDD_DIRS = ["docs/features", ".playdreams/gdds", "docs/gdds"];

// Is `dir` a game? A known engine settles it; an unknown engine needs >=2 game-dir signals.
export function verifyIsGame(fsLike, dir, engine) {
  const base = String(dir).replace(/[\\/]+$/, "");
  const signals = [];
  if (engine && engine !== "unknown") signals.push(`engine:${engine}`);
  for (const d of GAME_DIR_SIGNALS) {
    try {
      if (fsLike.existsSync(`${base}/${d}`)) signals.push(`dir:${d}`);
    } catch {
      /* ignore */
    }
  }
  const dirSignals = signals.filter((s) => s.startsWith("dir:")).length;
  return { isGame: engine !== "unknown" || dirSignals >= 2, signals };
}

// Existing GDD-like docs in the project (canonical first). Empty array = no design found.
export function findGddCandidates(fsLike, dir) {
  const base = String(dir).replace(/[\\/]+$/, "");
  const found = [];
  for (const f of GDD_FILES) {
    try {
      if (fsLike.existsSync(`${base}/${f}`)) found.push(f);
    } catch {
      /* */
    }
  }
  for (const d of GDD_DIRS) {
    try {
      if (fsLike.existsSync(`${base}/${d}`)) found.push(d + "/");
    } catch {
      /* */
    }
  }
  return found;
}

// Rough, advisory stage from code/scene counts (Phase 2 refines via get_project_index).
export function coarseStage({ scriptCount = 0, sceneCount = 0 } = {}) {
  if (scriptCount === 0 && sceneCount === 0) return "conception";
  if (scriptCount < 10) return "prototype";
  if (scriptCount < 50) return "in-development";
  return "polish";
}

// The detected version's class against the harness floor: "tested" | "untested-forward" |
// "below-floor" | "unknown". The shared classifier knows the legacy shapes (Godot "3.x" from
// config_version=4, Unity "5.6.7f1"); a forced or unparseable version ("4.x", "(forced)", an unknown
// engine) is "unknown".
export function versionClassOf(detection) {
  if (!detection || detection.confidence === "forced") return "unknown";
  const c = classifyVersion(detection.engine, detection.version);
  return c === "invalid" ? "unknown" : c;
}

export function buildReport({
  dir,
  gameDir = ".",
  detection,
  supported,
  isGame,
  isGameSignals,
  gddCandidates,
  stage,
}) {
  return {
    target: dir,
    gameDir,
    engine: detection.engine,
    engineVersion: detection.version,
    engineVersionClass: versionClassOf(detection),
    ...(detection.editorVersion ? { engineEditorVersion: detection.editorVersion } : {}),
    ...(detection.minor ? { engineMinor: detection.minor } : {}),
    engineConfidence: detection.confidence,
    engineSupported: supported,
    engineMarkers: detection.markers,
    isGame,
    isGameSignals,
    gdd: { found: gddCandidates.length > 0, candidates: gddCandidates },
    stage,
  };
}

// --- CLI helpers (real fs; not unit-tested) ---

function countCode(dir, exts, cap = 3000) {
  let n = 0;
  const SKIP = new Set([
    "node_modules",
    ".git",
    ".godot",
    "Library",
    "Temp",
    "obj",
    "Build",
    "_bmad",
    ".playdreams",
  ]);
  const walk = (d, depth) => {
    if (n >= cap || depth > 7) return;
    let entries;
    try {
      entries = nodeFs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (n >= cap) return;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(nodePath.join(d, e.name), depth + 1);
      } else if (exts.some((x) => e.name.endsWith(x))) n++;
    }
  };
  walk(dir, 0);
  return n;
}

function main() {
  const argv = process.argv.slice(2);
  const target = argv.find((a) => !a.startsWith("--"));
  const flag = (k) => argv.includes(k);
  const opt = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!target) {
    console.error(
      "usage: onboard.mjs <game-path> [--engine godot|unity|web] [--game-dir <sub>] [--yes] [--dry-run]",
    );
    process.exit(2);
  }
  const targetRoot = nodePath.resolve(target);
  if (!nodeFs.existsSync(targetRoot)) {
    console.error(`[onboard] target does not exist: ${targetRoot}`);
    process.exit(2);
  }

  // --- LOCATE the game (read-only): root marker wins; else ONE nested project; several → ask ---
  let gameDir = opt("--game-dir");
  if (!gameDir) {
    const loc = locateGame(nodeFs, targetRoot, { engine: opt("--engine") });
    if (loc.mode === "ambiguous") {
      for (const line of ambiguousGameMessage(target, loc.candidates)) console.error(line);
      process.exit(3);
    }
    if (loc.mode === "subdir") gameDir = loc.gameDir;
  }
  const gameRoot = nodePath.join(targetRoot, gameDir || ".");

  // --- PRE-FLIGHT (read-only) ---
  const detection = opt("--engine")
    ? { engine: opt("--engine"), version: "(forced)", confidence: "forced", markers: ["--engine"] }
    : detectEngine(nodeFs, gameRoot);
  const supported = isSupportedEngine(detection.engine);
  const game = verifyIsGame(nodeFs, gameRoot, detection.engine);
  const gddCandidates = [
    ...findGddCandidates(nodeFs, targetRoot),
    ...(gameDir ? findGddCandidates(nodeFs, gameRoot).map((c) => `${gameDir}/${c}`) : []),
  ];
  const scriptExts = detection.engine === "unity" ? [".cs"] : [".gd"];
  const sceneExts = detection.engine === "unity" ? [".unity"] : [".tscn"];
  const stage = coarseStage({
    scriptCount: countCode(gameRoot, scriptExts),
    sceneCount: countCode(gameRoot, sceneExts),
  });
  const report = buildReport({
    dir: targetRoot,
    gameDir: gameDir || ".",
    detection,
    supported,
    isGame: game.isGame,
    isGameSignals: game.signals,
    gddCandidates,
    stage,
  });

  console.log(renderReportMd(report));

  // --- GATES before any copy ---
  const proceed = flag("--yes");
  if (!supported) {
    console.error(
      `[onboard] The harness supports **Godot**, **Unity** and **web** only — detected: ${detection.engine}.` +
        (detection.engine === "unreal" ? " Unreal Engine is NOT supported." : ""),
    );
    // --yes cannot override this: the installer needs an explicit supported engine and would
    // otherwise refuse (exit 2) after the pre-flight already said yes.
    console.error("[onboard] Re-run with --engine godot|unity|web (if mis-detected).");
    process.exit(3);
  }
  // The floor: --yes cannot override it, the same rule as the engine gate above.
  if (report.engineVersionClass === "below-floor") {
    console.error(
      `[onboard] ${detection.engine} ${detection.version} is below the harness minimum ${FLOOR[detection.engine]} — upgrade the project first.`,
    );
    process.exit(3);
  }
  if (report.engineVersionClass === "untested-forward")
    console.error(`[onboard] (warning) ${untestedNote(detection.engine, detection.version)}`);
  if (!game.isGame && !proceed) {
    console.error(
      "[onboard] This doesn't look like a game project (no engine markers / too few game dirs). Re-run with --yes to proceed.",
    );
    process.exit(3);
  }
  if (flag("--dry-run")) {
    console.log("[onboard] DRY RUN — analysis only; nothing written.");
    return;
  }

  // --- INSTALL (reuse install-into.mjs CLI: safe copy + engine-set + bootstrap + projection-build) ---
  const here = nodePath.dirname(fileURLToPath(import.meta.url));
  const installInto = nodePath.join(here, "install-into.mjs");
  const host = opt("--host");
  const passThrough = ["--no-tools", "--no-trial"].filter(flag);
  const args = installArgs({
    installInto,
    targetRoot,
    engine: detection.engine,
    gameDir,
    passThrough: host ? [...passThrough, "--host", host] : passThrough,
  });
  console.log(`[onboard] installing harness into ${targetRoot} ...`);
  try {
    execFileSync("node", args, { stdio: "inherit" });
  } catch (e) {
    console.error("[onboard] install-into failed: " + e.message);
    process.exit(1);
  }

  // --- WRITE the onboarding report into the project's state dir (Phase 2 reads it) ---
  // Both copies sit under .playdreams/var/state/, outside the game's tree: never in docs/,
  // which is inside res:// for a repo-root Godot game.
  try {
    nodeFs.mkdirSync(nodePath.join(targetRoot, STATE_DIR), { recursive: true });
    nodeFs.writeFileSync(
      nodePath.join(targetRoot, ONBOARDING_REPORT),
      JSON.stringify(report, null, 2) + "\n",
    );
    nodeFs.writeFileSync(nodePath.join(targetRoot, ONBOARDING_REPORT_MD), renderReportMd(report));
  } catch (e) {
    console.error("[onboard] (warning) could not write the report: " + e.message);
  }

  console.log(doneLines(detection.engine, targetRoot).join("\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
