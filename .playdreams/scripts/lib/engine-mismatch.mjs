// THE GAME'S ENGINE VERSION NEVER CHANGES BY ITSELF. When this computer has another Godot than the
// game, the harness says so and the user decides: stay, or /upgrade-engine. Read-only,
// except alignNewGame, which gives a game that is only just being made the version chosen for it.
// Only major.minor counts: 4.8 and 4.8.1 are the same version here.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { isNewGameSeed } from "../engine-detect.mjs";
import { projectGodotVersion, rewriteProjectFeatures } from "../engine-reconcile.mjs";
import { resolveEngineVersion } from "../engine-version.mjs";
import { resolveGameRoot } from "../game-dir.mjs";
import { classifyVersion, compareEngineVersions } from "./engine-version.mjs";

// The "already said" record: the same file the untested-version notice keeps its pairs in.
export const SEEN_REL = ".playdreams/var/state/engine-untested-seen.json";
const ENGINE_MAP = ".playdreams/engine-maps/godot.json";

/** { game, computer } (major.minor) when they differ, else null (equal, or either one unknown). */
export function godotMismatch({ root, installed, fsLike = nodeFs }) {
  const game = projectGodotVersion(root, fsLike);
  return game && installed && game !== installed ? { game, computer: installed } : null;
}

function choices({ game, computer }) {
  const stay = `stay on ${game} (set GODOT_BIN in .env to a Godot ${game} program, then restart Claude Code)`;
  if (classifyVersion("godot", computer) === "below-floor") return `To work on it, ${stay}.`;
  const back = compareEngineVersions("godot", computer, game) < 0 ? " --downgrade" : "";
  return `You choose: ${stay}, or move to ${computer} (run /upgrade-engine ${computer}${back}, then test the game).`;
}

/** The message for the user, in plain words. */
export const mismatchText = (m) =>
  `This game is on Godot ${m.game}, but this computer has Godot ${m.computer}. Nothing was changed. ${choices(m)}`;

/** The same message for Claude, with what to do about it. */
export const mismatchContext = (m) =>
  `[engine] ${mismatchText(m)} Claude: ask the user which one; never decide it or change the version yourself. To stay, ask for the path and run node .playdreams/scripts/set-godot-bin.mjs "<path>". This is shown once; /game-status keeps showing the difference.`;

/** The /game-status line, or "" when the versions agree. */
export const mismatchStatusLine = (m) =>
  m
    ? `engine version: the game is on Godot ${m.game}, this computer has Godot ${m.computer}. ${choices(m)}`
    : "";

/** True the first time a pair of versions (or `key`) is seen in this project; records it. */
export function firstSighting({
  root,
  mismatch,
  key = `godot@${mismatch.game}->${mismatch.computer}`,
  fsLike = nodeFs,
}) {
  const file = join(root, SEEN_REL);
  let seen = {};
  try {
    const v = JSON.parse(fsLike.readFileSync(file, "utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) seen = v;
  } catch {
    /* absent or unparseable: nothing was said yet */
  }
  if (key in seen) return false;
  seen[key] = new Date().toISOString();
  try {
    fsLike.mkdirSync(dirname(file), { recursive: true });
    fsLike.writeFileSync(file, `${JSON.stringify(seen, null, 2)}\n`);
  } catch {
    /* not recorded: said again next session rather than never */
  }
  return true;
}

/** Set project.godot at `version`; false when it already is, or names no version. */
function setFeatures(pg, version, fsLike) {
  const r = rewriteProjectFeatures(String(fsLike.readFileSync(pg, "utf8")), version);
  if (r.changed) fsLike.writeFileSync(pg, r.text);
  return r.changed;
}

/**
 * The engine gate chose `version` for a NEW game: the harness's empty starter project.godot and the
 * engine map take it. A game that exists already (any other project.godot) is never touched.
 * → the files written.
 */
export function alignNewGame({ root, version, fsLike = nodeFs }) {
  const pg = join(resolveGameRoot(root), "project.godot");
  const has = fsLike.existsSync(pg);
  if (!version || (has && !isNewGameSeed(String(fsLike.readFileSync(pg, "utf8"))))) return [];
  const wrote = has && setFeatures(pg, version, fsLike) ? ["project.godot"] : [];
  const map = join(root, ENGINE_MAP);
  if (fsLike.existsSync(map)) {
    const m = JSON.parse(String(fsLike.readFileSync(map, "utf8")));
    if (m.engineVersion !== version) {
      fsLike.writeFileSync(map, `${JSON.stringify({ ...m, engineVersion: version }, null, 2)}\n`);
      wrote.push(ENGINE_MAP);
    }
  }
  return wrote;
}

/**
 * A template just created this project's project.godot: an older template takes the project's
 * version (none recorded yet: the installed one). A newer template is left alone (its advisory says
 * so). → true when written.
 */
export function alignTemplateClone({
  root,
  version,
  fsLike = nodeFs,
  installed = () => resolveEngineVersion({ root })?.majorMinor,
}) {
  const pg = join(resolveGameRoot(root), "project.godot");
  const from = projectGodotVersion(root, fsLike);
  const to = version ?? installed();
  if (!to || !from || compareEngineVersions("godot", to, from) <= 0) return false;
  return setFeatures(pg, to, fsLike);
}

/** The warning before the visible editor opens a game of another version, or "". */
export const editorWarning = (m) =>
  m
    ? `This game is on Godot ${m.game}, but the editor that opens is Godot ${m.computer}. Saving there can convert files to ${m.computer}. To stay on ${m.game}, close it without saving and set GODOT_BIN in .env to a Godot ${m.game} program.`
    : "";
