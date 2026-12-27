// THE INSTALLED ENGINE VERSION, DETECTED — NEVER A DEFAULT. There is no default version for any
// engine (owner's rule, 2026-12-20): a version comes from what is installed, and when nothing is
// found the result is null plus a neutral line that asks for the version or suggests installing the
// latest release. Nothing is guessed, and a declaration (a package.json range, a path string) is not
// an install.
//
// Evidence per engine (the first hit wins):
//   godot  an existing game's own x.y in gameRoot/project.godot config/features → "project.godot"
//          (a newer Godot on this computer never moves it); else GODOT_BIN, GODOT_EDITOR_PATH
//          (relative → against the target root), godot on PATH: one that EXISTS and whose
//          `--version` runs and parses → "godot-binary" (never read from its filename); else the
//          empty starter project's x.y → "project.godot".
//   unity  gameRoot/ProjectSettings/ProjectVersion.txt m_EditorVersion → "unity-project"; else a
//          UNITY_EDITOR that is an editor FILE (a directory is not) → "unity-editor"; else the newest
//          Unity Hub install (unityCandidates keeps only real editor files) → "unity-hub".
//   web    gameRoot/node_modules/phaser/package.json version → "phaser-installed". A three.js-only
//          game has no version shape, so it stays null.
// Versions come back in the harness key shape (4.8, 6, phaser-4).
//
// ONE PRECEDENCE for every writer (resolveEngineSelection): explicit → stored → detected → unset.
// engine-switch, engine-track, install-into and the engine gate all call it, so config and the
// ledger cannot disagree, and it validates whatever it returns (an unknown engine, an invalid or
// below-floor explicit/stored/DETECTED version throws EngineVersionError before anyone writes).
//
// Not a leaf: it reads env layers, runs `godot --version` and resolves the game dir. Keep
// lib/engine-version.mjs free of those imports.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { detectEngine, isNewGameSeed } from "../engine-detect.mjs";
import { parseGodotVersion, runGodotVersion } from "../engine-version.mjs";
import { resolveGameRoot } from "../game-dir.mjs";
import {
  EngineVersionError,
  invalidVersionMessage,
  isKnownEngine,
  isValidVersion,
  normalizeUnityEditorVersion,
  noVersionLine,
  storedVersionFor,
  withEngineVersion,
} from "./engine-version.mjs";
import { resolveEnv } from "./env-layers.mjs";
import { context, unityCandidates } from "./env-path-detect-editors.mjs";

const UNITY_SEGMENT = /\d{4}\.\d+\.\d+[abfp]\d+/;
const CONFIG = ".playdreams/config.json";

function readJson(fsLike, p) {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

// An editor is a FILE (existence alone also matches a directory carrying an editor's name).
function isFileAt(fsLike, p) {
  try {
    return fsLike.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The project's own version marker for `engine` at `gameRoot` → { version, source } or null. */
export function detectProjectVersion({ engine, gameRoot, fsLike = nodeFs } = {}) {
  if (engine === "godot") {
    const d = detectEngine(fsLike, gameRoot);
    return d.engine === "godot" && /^\d+\.\d+$/.test(d.version)
      ? { version: d.version, source: "project.godot" }
      : null;
  }
  if (engine === "unity") {
    let txt = "";
    try {
      txt = fsLike.readFileSync(
        nodePath.join(gameRoot, "ProjectSettings/ProjectVersion.txt"),
        "utf8",
      );
    } catch {
      /* no Unity project file */
    }
    const ed = normalizeUnityEditorVersion((/m_EditorVersion:\s*(\S+)/.exec(txt) ?? [])[1]);
    return ed ? { version: ed.key, source: "unity-project" } : null;
  }
  if (engine === "web") {
    // Only an INSTALLED package: a manifest range (">=4", "^4.2.1") is a wish, not an install.
    const pkg = readJson(fsLike, nodePath.join(gameRoot, "node_modules/phaser/package.json"));
    const m = /^(\d+)\.\d+\.\d+/.exec(String(pkg?.version ?? ""));
    return m ? { version: `phaser-${Number(m[1])}`, source: "phaser-installed" } : null;
  }
  return null;
}

function godotCandidates({ root, env, onPath }) {
  const out = [];
  for (const k of ["GODOT_BIN", "GODOT_EDITOR_PATH"]) {
    const v = env?.[k]?.trim();
    if (v) out.push(root ? nodePath.resolve(root, v) : v);
  }
  const find = onPath ?? context({ env }).onPath;
  for (const cmd of ["godot", "godot4", "godot.exe"]) {
    const hit = find(cmd);
    if (hit) out.push(hit);
  }
  return [...new Set(out)];
}

function detectGodot({ root, gameRoot, env, onPath, execFn, fsLike }) {
  const p = detectProjectVersion({ engine: "godot", gameRoot, fsLike });
  const text = p && fsLike.readFileSync(nodePath.join(gameRoot, "project.godot"), "utf8");
  if (p && !isNewGameSeed(text)) return [p.version, p.source];
  for (const bin of godotCandidates({ root, env, onPath })) {
    if (!isFileAt(fsLike, bin)) continue;
    const v = parseGodotVersion(runGodotVersion(bin, execFn));
    if (v) return [v.majorMinor, "godot-binary"];
  }
  return p ? [p.version, p.source] : null;
}

function detectUnity({ gameRoot, env, fsLike, platform, home }) {
  const p = detectProjectVersion({ engine: "unity", gameRoot, fsLike });
  if (p) return [p.version, p.source];
  const editor = env?.UNITY_EDITOR?.trim();
  const seg = editor && isFileAt(fsLike, editor) ? UNITY_SEGMENT.exec(editor) : null;
  const fromEditor = seg ? normalizeUnityEditorVersion(seg[0]) : null;
  if (fromEditor) return [fromEditor.key, "unity-editor"];
  for (const c of unityCandidates({ env, fs: fsLike, platform, home })) {
    const ed = normalizeUnityEditorVersion(c.version);
    if (ed) return [ed.key, "unity-hub"];
  }
  return null;
}

function detectWeb({ gameRoot, fsLike }) {
  const p = detectProjectVersion({ engine: "web", gameRoot, fsLike });
  return p ? [p.version, p.source] : null;
}

const DETECTORS = { godot: detectGodot, unity: detectUnity, web: detectWeb };

// The layered configuration a project's runners see (.env, .env.local, publisher file, OS); a bad
// layer falls back to the given environment.
function layeredEnv(root, env) {
  if (!root) return env;
  try {
    return resolveEnv({ root, osEnv: env, warn: () => {} }).env;
  } catch {
    return env;
  }
}

/** → { version, source, line } for `engine` (see the header); line is "" when a version was found. */
export function detectInstalledVersion({
  root,
  engine,
  gameRoot = root,
  env = process.env,
  onPath,
  execFn,
  fsLike = nodeFs,
  platform,
  home,
} = {}) {
  const hit = isKnownEngine(engine)
    ? DETECTORS[engine]({
        root,
        gameRoot,
        env: layeredEnv(root, env),
        onPath,
        execFn,
        fsLike,
        platform,
        home,
      })
    : null;
  return hit
    ? { version: hit[0], source: hit[1], line: "" }
    : { version: null, source: null, line: noVersionLine(engine) };
}

/** The project's config.json at `root` ({} when absent or unreadable). */
export function readProjectConfig(root, fsLike = nodeFs) {
  return readJson(fsLike, nodePath.join(root, CONFIG)) ?? {};
}

/**
 * THE precedence: explicit → stored (cfg, default: the config at root) → detected (or the given
 * `detected` result) → unset. → { version, source, line }. Throws EngineVersionError for an unknown
 * engine or an invalid/below-floor version from any of the three sources.
 */
export function resolveEngineSelection({
  root,
  engine,
  cfg,
  explicit,
  gameRoot,
  detected,
  fsLike = nodeFs,
  ...probe
} = {}) {
  if (!isKnownEngine(engine)) throw new EngineVersionError(invalidVersionMessage(engine));
  const opts = { root, fsLike };
  const valid = (version, from) => {
    if (!isValidVersion(engine, version, opts))
      throw new EngineVersionError(`${invalidVersionMessage(engine, version, opts)} (${from})`);
    return version;
  };
  if (explicit) return { version: valid(explicit, "explicit"), source: "explicit", line: "" };
  const stored = storedVersionFor(cfg ?? readProjectConfig(root, fsLike), engine, opts);
  if (stored) return { version: stored, source: "stored", line: "" };
  const d =
    detected ??
    detectInstalledVersion({
      root,
      engine,
      gameRoot: gameRoot ?? (root ? resolveGameRoot(root) : root),
      fsLike,
      ...probe,
    });
  if (d.version) valid(d.version, `detected from ${d.source}`);
  return { version: d.version, source: d.source, line: d.line };
}

/** Back-compat name: the shared precedence (an older consumer may still import it). */
export const resolveWriteVersion = resolveEngineSelection;

/**
 * The engine gate's version: the shared precedence over the config at `root`, flag as explicit.
 * Never throws: a refusal comes back as `error` (the message) with version null.
 */
export function versionForGate({ root, engine, flagVersion, ...rest } = {}) {
  try {
    return {
      ...resolveEngineSelection({ root, engine, explicit: flagVersion, ...rest }),
      error: "",
    };
  } catch (e) {
    if (!(e instanceof EngineVersionError)) throw e;
    return { version: null, source: null, line: "", error: e.message };
  }
}

/**
 * Record `version` as config.json's entry for `engine` when it differs (config.engine untouched),
 * so the gate's ledger record and config agree. null never writes. → true when it wrote.
 */
export function syncConfigVersion({ root, engine, version, fsLike = nodeFs } = {}) {
  if (!version) return false;
  const p = nodePath.join(root, CONFIG);
  const cfg = readJson(fsLike, p);
  if (!cfg || (cfg.engineVersions?.[engine] === version && !("engineVersion" in cfg))) return false;
  const next = withEngineVersion(cfg, engine, version, { root, fsLike });
  fsLike.writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`);
  return true;
}

/**
 * The engine gate's two records, written so they cannot disagree: config.json's entry for `engine`
 * is validated and staged FIRST (a missing or unreadable config, an invalid version or a failed
 * write refuses before `commit` runs), then `commit()` saves the ledger; if that throws, config is
 * put back byte for byte and the error rethrown. A null version has nothing for config to record.
 * → { next: commit()'s result, error: "" } or { next: null, error: <message> }.
 */
export function commitEngineGate({ root, engine, version, error, commit, fsLike = nodeFs } = {}) {
  if (error) return { next: null, error }; // a refused selection (versionForGate) writes nothing
  if (!version) return { next: commit(), error: "" };
  const p = nodePath.join(root, CONFIG);
  const refuse = (why) => ({
    next: null,
    error: `cannot record ${engine} ${version} in ${CONFIG} (${why}); the engine gate was not stamped`,
  });
  let before;
  let cfg;
  try {
    before = String(fsLike.readFileSync(p, "utf8"));
    cfg = JSON.parse(before);
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Error("not a JSON object");
  } catch (e) {
    return refuse(e?.code === "ENOENT" ? "it does not exist" : `unreadable: ${e.message}`);
  }
  let text;
  try {
    text = `${JSON.stringify(withEngineVersion(cfg, engine, version, { root, fsLike }), null, 2)}\n`;
  } catch (e) {
    return refuse(e.message);
  }
  try {
    if (text !== before) fsLike.writeFileSync(p, text);
  } catch (e) {
    return refuse(`write failed: ${e.message}`);
  }
  try {
    return { next: commit(), error: "" };
  } catch (e) {
    if (text !== before) fsLike.writeFileSync(p, before);
    throw e;
  }
}
