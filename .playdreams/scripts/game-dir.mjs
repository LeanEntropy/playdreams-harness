// The compileable game / engine project can live in a SUBDIRECTORY of the repo
// (e.g. `Game/`), so harness files (.playdreams/, .claude/, docs/, screenshots)
// never bleed into the project an editor opens. `config.gameDir` (relative,
// default ".") names that subdir:
//
//   - ABSENT / "."  → the game is at the repo root (the pre-existing layout;
//                     every already-installed project keeps working unchanged).
//   - "Game"        → the default for NEW games (/new-game sets it) — the engine
//                     project (project.godot, or Assets/+ProjectSettings/) sits
//                     under repo/Game/, a clean standalone tree.
//
// `unityProjectDir` is the pre-existing Unity-only field; it is honored as a
// legacy alias so Unity projects nested before this existed keep resolving.
//
// `config.gameDirMode` records that the value above was CHOSEN. It exists because
// `"."` used to mean two different things at once — "this repo IS the game, chosen
// deliberately at onboarding" and "nobody ever set this" — and a gate cannot tell
// a legitimate layout from an unset one when both read identically. The mode makes
// the choice a first-class value:
//
//   - "subdir"               → the game lives under `gameDir` (new games: "Game").
//   - "repo-root"            → the engine project IS the repo root, deliberately
//                              (an existing game onboarded via /install-to-existing-game).
//   - "prototypes-workspace" → a web workspace holding MANY prototypes under
//                              `prototypes/<id>/`; there is no single game dir.
//   - absent                 → "unset": a project written before the field existed.
//                              Callers must NOT read this as permission; the
//                              placement gate resolves it from on-disk evidence
//                              instead (game-containment-gate.mjs).
//
// This module is SELF-CONTAINED (only node builtins) so any script or hook can
// import the resolver without pulling in the wider harness.

import "./lib/script-run.mjs";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The pure resolvers live in lib/game-dir-config.mjs (builtins only) so library callers can use
// them without this file's CLI graph; re-exported here so the public API is unchanged.
import {
  CONFIG_PATH,
  ENGINES,
  GAME_DIR_DEFAULT,
  GAME_DIR_MODE_UNSET,
  GAME_DIR_MODES,
  gameDirMode,
  gameDirRel,
  modeForDir,
  normalizeDir,
  PLACEMENT_DECLINED,
  placementAction,
  projectEngine,
  readConfig,
  readScopeState,
  resolveGameRoot,
  resolveProjectEngine,
  SCOPE_STATE_PATH,
} from "./lib/game-dir-config.mjs";

export {
  CONFIG_PATH,
  ENGINES,
  GAME_DIR_DEFAULT,
  GAME_DIR_MODE_UNSET,
  GAME_DIR_MODES,
  gameDirMode,
  gameDirRel,
  modeForDir,
  normalizeDir,
  PLACEMENT_DECLINED,
  placementAction,
  projectEngine,
  readConfig,
  readScopeState,
  resolveGameRoot,
  resolveProjectEngine,
  SCOPE_STATE_PATH,
};

// Directories that can NEVER be the game: the harness's own installation and the repo's
// infrastructure. Setting gameDir to one of these points every runner, every gate and the
// migration at the harness itself.
const NEVER_GAME_DIR = new Set([
  ".playdreams",
  ".claude",
  "_bmad",
  "harness-dev",
  ".git",
  ".github",
  ".githooks",
  "node_modules",
  "docs",
  "screenshots",
]);

// THE SET-TIME VALIDATOR. `--set` used to accept anything — `../../elsewhere`, `C:/somewhere`,
// `.playdreams`, `docs` — which is how the recorded config drifts from reality: a value that
// cannot hold an engine project is still written, and every reader downstream then resolves
// against a lie. Splitting what is decidable WHEN:
//
//   AT SET TIME (errors — refused outright): the path must be inside the repo (no `..`, no
//     absolute/drive path), must not be a harness or infrastructure directory, and must not
//     already contain a DIFFERENT engine's project.
//   AT SET TIME (warnings — printed, overridable with --force): an engine project marker
//     already exists somewhere else, so the new value disagrees with what is on disk; the
//     directory name is not the preferred one; `repo-root` cannot be portable.
//   ONLY LATER (the gate and the doctor): whether the tree stays free of escaping references,
//     and whether the game actually boots standalone. No set-time check can know those — which
//     is why the validator does not pretend to be the whole answer.
//
// `markersFor` is injected (engine-detect owns the marker list; this module stays dependency-free
// so hooks can import it). Returns { ok, errors, warnings }.
export function validateGameDir(
  dir,
  {
    // No `root`: every check here is either pure-syntactic or asks the injected `exists`,
    // which the caller has already bound to the project root. A second, unused root
    // parameter would just be a way to disagree with it.
    mode,
    engine = null,
    exists = null,
    markersFor = () => [],
    preferredName = null,
  } = {},
) {
  const errors = [];
  const warnings = [];
  const raw = String(dir ?? "");
  const d = normalizeDir(raw);
  const resolvedMode = mode ?? modeForDir(d);

  if (/^[a-zA-Z]:/.test(raw) || raw.startsWith("/") || raw.startsWith("\\"))
    errors.push(`"${raw}" is an absolute path — gameDir is relative to the repo root.`);
  else if (d === ".." || d.startsWith("../") || d.split("/").includes(".."))
    errors.push(`"${raw}" escapes the repo — the game directory must be inside the project.`);

  const head = d.split("/")[0];
  if (d !== "." && NEVER_GAME_DIR.has(head))
    errors.push(
      `"${head}" is a harness/infrastructure directory and can never hold the game. Pick a directory of the game's own (e.g. "Game").`,
    );

  if (errors.length) return { ok: false, errors, warnings };

  // Does the recorded value agree with what is actually on disk?
  if (exists && engine) {
    const markers = markersFor(engine);
    const inNew = markers.some((m) => exists(`${d === "." ? "" : `${d}/`}${m}`));
    const atRoot = d !== "." && markers.some((m) => exists(m));
    if (atRoot && !inNew)
      warnings.push(
        `an engine project already exists at the repo root, not under "${d}/" — the config would disagree with the tree. Relocate it: node .playdreams/scripts/game-dir-doctor.mjs --fix --to ${d}`,
      );
  }

  if (resolvedMode === "repo-root")
    warnings.push(
      'gameDir "." means the game root IS the repo root, which contains the harness — the game cannot be copied out on its own, so it can never be portable. Grandfathered, but not portable.',
    );

  if (preferredName && d !== "." && d !== preferredName)
    warnings.push(
      `"${d}/" is not the preferred name "${preferredName}/" for this engine — a preference, not a requirement: what matters is that the directory is self-contained.`,
    );

  return { ok: true, errors, warnings };
}

// Pure: an updated config object with gameDir AND gameDirMode set (normalized).
// Returns a copy. `mode` defaults to modeForDir(dir); an unknown mode throws rather
// than being written, so a typo can never masquerade as a recorded decision.
// `prototypes-workspace` pins gameDir to "." — the workspace root holds `prototypes/`,
// and any other value would be a second, contradictory answer.
// `declinedMove` records the owner's "keep the game at the root" answer (repo-root only); any
// other placement drops a stale decline, which would otherwise describe a layout that is gone.
export function setGameDir(config, dir, { mode, declinedMove = false } = {}) {
  const resolved = mode ?? modeForDir(dir);
  if (!GAME_DIR_MODES.includes(resolved))
    throw new Error(`Unknown gameDirMode: ${resolved} (allowed: ${GAME_DIR_MODES.join(", ")})`);
  if (declinedMove && resolved !== "repo-root")
    throw new Error(
      `--declined-move records a kept repo-root game; it cannot go with mode ${resolved}`,
    );
  const gameDir = resolved === "prototypes-workspace" ? "." : normalizeDir(dir);
  const { placement: _stale, ...rest } = config || {};
  const next = { ...rest, gameDir, gameDirMode: resolved };
  if (declinedMove) next.placement = { decision: PLACEMENT_DECLINED };
  else if (resolved === "repo-root" && _stale) next.placement = _stale;
  return next;
}

// Writes the config and READS IT BACK: true only when the file now holds exactly `next`. A
// placement that silently failed to persist is how a decline gets asked again forever.
export function persistConfig(root, next, { fsLike = nodeFs } = {}) {
  const path = join(root, CONFIG_PATH);
  fsLike.writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
  try {
    return JSON.stringify(JSON.parse(fsLike.readFileSync(path, "utf8"))) === JSON.stringify(next);
  } catch {
    return false;
  }
}

// CLI: game-dir.mjs --get | --get-mode | --set <dir> [--mode <m>] [--declined-move]
const entry = process.argv[1];
// The CLI body runs in an async IIFE rather than under a TOP-LEVEL await, deliberately.
// `--set` dynamically imports game-dir-doctor.mjs, which reaches install-into.mjs, which
// imports THIS module — a legal ESM cycle that deadlocks only if this module is still
// mid-evaluation when it is re-entered. A top-level await kept it pending forever: node
// printed "Detected unsettled top-level await" and the re-homing silently never ran. Letting
// module evaluation complete first makes the cycle resolve normally.
if (entry && import.meta.url === pathToFileURL(entry).href) {
  void (async () => {
    const argv = process.argv.slice(2);
    const cmd = argv[0];
    const val = argv[1] && !argv[1].startsWith("--") ? argv[1] : undefined;
    const modeIdx = argv.indexOf("--mode");
    const mode = modeIdx >= 0 ? argv[modeIdx + 1] : undefined;
    if (cmd === "--get") {
      console.log(resolveGameRoot("."));
    } else if (cmd === "--get-mode") {
      console.log(gameDirMode(readConfig(".")));
    } else if (cmd === "--set" && (val || mode)) {
      try {
        const cfg = readConfig(".") || {};
        const previous = gameDirRel(cfg);
        const { ENGINE_MARKERS } = await import("./engine-detect.mjs");
        const { GAME_DIR_NAME_PREFERENCE } = await import("./game-containment.mjs");
        const engine = projectEngine(cfg, readScopeState("."));
        const v = validateGameDir(val ?? ".", {
          mode,
          engine,
          exists: (rel) => nodeFs.existsSync(join(".", ...rel.split("/"))),
          markersFor: (e) => ENGINE_MARKERS[e] ?? [],
          preferredName: GAME_DIR_NAME_PREFERENCE[engine] ?? null,
        });
        // Errors are refusals, not warnings: a gameDir that cannot hold the game is how the
        // config silently drifts from the tree, and every reader downstream inherits the lie.
        for (const e of v.errors) console.error(`[game-dir] REFUSED: ${e}`);
        if (!v.ok) process.exit(2);
        for (const w of v.warnings) console.error(`[game-dir] warning: ${w}`);

        const declinedMove = argv.includes("--declined-move");
        const next = setGameDir(cfg, val ?? ".", { mode, declinedMove });
        if (!persistConfig(".", next)) {
          console.error(
            `[game-dir] the write to ${CONFIG_PATH} did not stick — placement NOT recorded.`,
          );
          process.exit(3);
        }
        const declined = next.placement?.decision ? `, ${next.placement.decision}` : "";
        console.log(
          `[game-dir] config.gameDir = ${next.gameDir} (mode: ${next.gameDirMode}${declined})`,
        );

        // THE WRITER FIX. The harness installs game-facing seeds (the capture autoload) BEFORE
        // /new-game records the game dir, so on a fresh project they land at the repo root —
        // a file the game needs, outside the game directory, put there by the harness itself.
        // Changing the game dir is exactly the moment to re-home them, so the stranding cannot
        // survive the step that causes it.
        if (next.gameDir !== previous) {
          const { rehomeGameFacingSeeds } = await import("./game-dir-doctor.mjs");
          const moved = rehomeGameFacingSeeds(".", previous, next.gameDir);
          for (const m of moved.moved)
            console.log(`[game-dir] re-homed game-facing seed: ${m.from} -> ${m.to}`);
          for (const m of moved.failed)
            console.error(`[game-dir] could NOT re-home ${m.from}: ${m.why}`);
          // A project.godot already in the new game dir gets the re-homed autoloads registered.
          const { ensureSeedAutoloads } = await import("./install-into.mjs");
          for (const name of ensureSeedAutoloads({ root: ".", gameDir: next.gameDir }))
            console.log(`[game-dir] registered the ${name} autoload in project.godot`);
        }
      } catch (err) {
        console.error(`[game-dir] ${err.message}`);
        process.exit(2);
      }
    } else {
      console.error(
        "usage: game-dir.mjs --get | --get-mode | --set <dir> [--mode subdir|repo-root|prototypes-workspace] [--declined-move]",
      );
      process.exit(2);
    }
  })();
}
