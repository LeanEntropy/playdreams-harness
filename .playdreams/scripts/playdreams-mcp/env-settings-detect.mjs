// The Keys route's detect body (Keys plan 3.2 / 3.6): path candidates for the named path keys, in
// their own response to a page-key tab. Writes nothing, caches nothing on disk, logs nothing (the
// output matcher holds the paths in memory, lib/env-known-values.mjs); the detector
// (lib/env-path-detect.mjs, file checks only) is loaded on first use so the studio host does not
// pay for the finders until the owner asks. Never an MCP tool (no tool module imports this).
import nodePath from "node:path";
import { kindOf } from "../lib/env-catalogue.mjs";
import { rememberDetected } from "../lib/env-known-values.mjs";
import { resolveEnv } from "../lib/env-layers.mjs";

const loadDetector = async () => (await import("../lib/env-path-detect.mjs")).detectPaths;

// The project's pinned Godot major.minor (.playdreams/config.json engineVersions.godot), or null.
function godotPin(home, fs) {
  try {
    const c = JSON.parse(
      fs.readFileSync(nodePath.join(home, ".playdreams", "config.json"), "utf8"),
    );
    const v = c?.engineVersions?.godot;
    return typeof v === "string" && /^\d+\.\d+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

// The game folder (config.json gameDir), for the Unity project's ProjectVersion.txt.
function gameRoot(home, fs) {
  try {
    const c = JSON.parse(
      fs.readFileSync(nodePath.join(home, ".playdreams", "config.json"), "utf8"),
    );
    const d = typeof c?.gameDir === "string" ? c.gameDir : ".";
    return nodePath.resolve(home, d);
  } catch {
    return home;
  }
}

// The configured Godot editor (GODOT_BIN / GODOT_EDITOR_PATH through the one resolver, so a path
// the project config sets counts, not only the OS env), for the self-contained export-templates
// finder. A path, used here only; null when unset or the config does not resolve.
function configuredGodot(home, fs, osEnv, pathCtx) {
  try {
    const { env } = resolveEnv({ root: home, osEnv: { ...osEnv }, fs, pathCtx, warn: () => {} });
    return env.GODOT_BIN || env.GODOT_EDITOR_PATH || null;
  } catch {
    return null;
  }
}

/**
 * { detect: { keys? } } -> { ok, candidates }. keys: path-kind names only (default: every key the
 * detector knows). deps: { home, fs, osEnv, pathCtx, detect? (a seam: (keys, opts) -> candidates) }.
 */
export async function detectBody(b, { home, fs, osEnv, pathCtx, detect }) {
  const asked = Array.isArray(b.detect?.keys)
    ? b.detect.keys.filter((k) => typeof k === "string" && kindOf(k) === "path").slice(0, 50)
    : undefined;
  const run = detect ?? (await loadDetector());
  const opts = {
    env: { ...osEnv },
    root: home,
    gameRoot: gameRoot(home, fs),
    pins: { godot: godotPin(home, fs) },
    godotBin: configuredGodot(home, fs, osEnv, pathCtx),
  };
  const candidates = asked ? await run(asked, opts) : await run(undefined, opts);
  // This worker's matcher holds them while the page session does (Keys plan 3.6 / G3).
  rememberDetected(candidates);
  return { ok: true, candidates };
}
