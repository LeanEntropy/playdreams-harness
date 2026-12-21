// The pure game-dir resolvers, split out of game-dir.mjs so a library caller (the art registry,
// via jen-fetch-web) can resolve gameDir/gameDirMode without importing game-dir.mjs, whose CLI
// branch lazily imports the installer graph. Node builtins only. game-dir.mjs re-exports every
// name here, so its public API is unchanged; see its header for the gameDir/gameDirMode contract.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const GAME_DIR_DEFAULT = ".";
export const CONFIG_PATH = ".playdreams/config.json";
export const SCOPE_STATE_PATH = ".playdreams/var/state/scope-state.json";

// The engines the harness supports. Anything else (typo, unset, a future engine an
// older harness doesn't know) reads as UNKNOWN.
export const ENGINES = ["godot", "unity", "web"];

// Pure: the relative game dir from a loaded config object.
// Precedence: gameDir → unityProjectDir (legacy alias) → ".".
export function gameDirRel(config) {
  const g = config && config.gameDir;
  if (typeof g === "string" && g.trim()) return normalizeDir(g);
  const u = config && config.unityProjectDir;
  if (typeof u === "string" && u.trim()) return normalizeDir(u);
  return GAME_DIR_DEFAULT;
}

// Normalize a user-supplied dir: forward slashes, no trailing slash, "" → ".".
export function normalizeDir(dir) {
  const clean = String(dir).replace(/\\/g, "/").replace(/\/+$/, "");
  return clean || ".";
}

export function readConfig(root = ".", readFileFn = readFileSync) {
  try {
    return JSON.parse(readFileFn(join(root, CONFIG_PATH), "utf8"));
  } catch {
    return null; // missing/unreadable config → treat as "no gameDir" → repo root
  }
}

export function readScopeState(root = ".", readFileFn = readFileSync) {
  try {
    return JSON.parse(readFileFn(join(root, SCOPE_STATE_PATH), "utf8"));
  } catch {
    return null; // missing/unreadable ledger → no engine signal from it
  }
}

// Pure: the project's ENGINE. `config.json.engine` is authoritative (the installer and
// /select-engine write it); `scope-state.engine.engine` is the fallback for a project
// whose ledger resolved the engine gate before the config was rewritten.
//
// Returns null when the engine is genuinely unknown. Callers must apply the DIRECTIONAL
// fail rule: engine-specific ADVICE, warnings, reconciles and seeds are SUPPRESSED on null
// (fail closed — one engine's artifacts must never reach another's project), while file
// INSTALLATION stays open on null (withholding engines/web/** from a web project whose
// config is unreadable would break it, which is worse than shipping an unused tree).
export function projectEngine(cfg, state) {
  const fromConfig = cfg?.engine;
  if (ENGINES.includes(fromConfig)) return fromConfig;
  const fromState = state?.engine?.engine;
  if (ENGINES.includes(fromState)) return fromState;
  return null;
}

// projectEngine over a project root on disk.
export function resolveProjectEngine(root = ".", readFileFn = readFileSync) {
  return projectEngine(readConfig(root, readFileFn), readScopeState(root, readFileFn));
}

// The game / engine project root under `root`. Default "." resolves to `root`
// itself (back-compat), so a caller can always pass this to Godot's `--path`.
export function resolveGameRoot(root = ".", readFileFn = readFileSync) {
  return join(root, gameDirRel(readConfig(root, readFileFn)));
}

// The three DELIBERATE placement shapes. Anything else — absent, a typo, a mode a
// newer harness introduced — reads as GAME_DIR_MODE_UNSET, never as one of these.
export const GAME_DIR_MODES = ["subdir", "repo-root", "prototypes-workspace"];
export const GAME_DIR_MODE_UNSET = "unset";

// Pure: the recorded placement mode, or "unset". Never guesses — a caller that wants
// to act on an unset project must justify it from evidence, not from this function.
export function gameDirMode(config) {
  const m = config?.gameDirMode;
  return GAME_DIR_MODES.includes(m) ? m : GAME_DIR_MODE_UNSET;
}

// The mode a bare directory implies when the caller did not name one. "." is a
// deliberate repo-root project; anything else is a subdir. `prototypes-workspace`
// is never inferred — a workspace has to say so, because its shape is a choice
// about the PROJECT (many prototypes, no single game), not about a path.
export function modeForDir(dir) {
  return normalizeDir(dir) === "." ? "repo-root" : "subdir";
}

// The recorded answer to "move the game into its own folder?" — today only "declined-move".
export const PLACEMENT_DECLINED = "declined-move";

// Pure: what a placement check (/setup-game step 0) must do, decided from the config alone.
//   "record"     — no recorded mode: record it before anything adopts the project.
//   "offer-move" — a repo-root game whose owner was never asked: offer the move once.
//   "none"       — recorded, and either nested or a recorded decline: never ask again.
export function placementAction(config) {
  const mode = gameDirMode(config);
  if (mode === GAME_DIR_MODE_UNSET) return "record";
  if (mode === "repo-root" && config?.placement?.decision !== PLACEMENT_DECLINED)
    return "offer-move";
  return "none";
}
