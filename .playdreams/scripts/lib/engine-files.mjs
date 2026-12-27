// engine-files — which ONE engine a shipped harness path serves exclusively (null = shared).
// A project receives every file its engine can use, shared/multi-engine framework included, and
// none meant ONLY for another engine. install() withholds an engine-foreign file and removes a
// STOCK copy an older engine-blind install left behind (a changed copy is kept and named).
// Leaf module: builtins only, so install-into.mjs, gen-stock-hashes.mjs and an engine switch can
// all import it without a cycle (the game-facing seed tags are passed in, not imported).
//
// Every rule is declarative and grounded in a grep that no SHARED code reads the path for another
// engine (see the task report for the greps):
//   .playdreams/engines/<e>/**                      -> e  (except SHARED_ENGINE_FILES)
//   .playdreams/mcp-servers/godot-game-engineering/** -> godot (only engines/godot/mcp.json launches it;
//                                                     its other readers are Godot/reference-lane only
//                                                     or degrade gracefully when it is absent)
//   .playdreams/code-templates/**                   -> godot (GDScript helpers + the catalog's clone target)
//   .claude/commands/upgrade-engine.md              -> godot (it verifies and pins a Godot version)
//   an engine-tagged GAME_FACING_SEEDS entry        -> its tag (via opts.seedEngineTag)
import nodeFs from "node:fs";
import nodePath from "node:path";

export const ENGINES = ["godot", "unity", "web"];

// Files under engines/<e>/ that shared code reads for ANY engine — switch metadata, so they ship
// to every project and an engine switch can read the NEW engine's copy locally:
//   mcp.json   — mcp-resolve.mjs readShippedNames() reads EVERY engine's fragment to tell a stale
//                wrong-engine server from a user addition; mcp-build.mjs / /select-engine compose
//                the target engine's fragment; engine-track trackSource() composes it.
//   track.json — readTrack(<engine>) answers "does this engine ship a track" for whatever engine is
//                asked (install-into CLI on the target, engine-track, migrate-claude-md, the
//                update-harness doctrine nudge, projection-build).
export const SHARED_ENGINE_FILES = new Set(["mcp.json", "track.json"]);

const OWNED_TREES = [
  [".playdreams/mcp-servers/godot-game-engineering/", "godot"],
  [".playdreams/code-templates/", "godot"],
];
const OWNED_FILES = new Map([[".claude/commands/upgrade-engine.md", "godot"]]);

const norm = (rel) =>
  String(rel ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");

/**
 * The one engine `rel` serves exclusively, else null. `seedEngineTag(rel)` returns a game-facing
 * seed's engine tag (install-into.mjs exports one); without it no path is treated as a seed.
 */
export function engineOwnerOf(rel, { seedEngineTag = () => null } = {}) {
  const p = norm(rel);
  const m = p.match(/^\.playdreams\/engines\/([^/]+)\/(.+)$/);
  if (m) return ENGINES.includes(m[1]) && !SHARED_ENGINE_FILES.has(m[2]) ? m[1] : null;
  for (const [prefix, owner] of OWNED_TREES) if (p.startsWith(prefix)) return owner;
  if (OWNED_FILES.has(p)) return OWNED_FILES.get(p);
  const tag = seedEngineTag(p);
  return ENGINES.includes(tag) ? tag : null;
}

/**
 * True when `engine` is known and `rel` belongs to ANOTHER engine. An unknown engine is never
 * foreign (fail open: it ships everything) — only a legacy project that never recorded its engine
 * gets there, and withholding files from it could break it. Engine-tagged seeds stay fail-closed
 * through install-into.mjs's own seedAllowedForEngine.
 */
export function isEngineForeign(rel, engine, opts) {
  if (!ENGINES.includes(engine)) return false;
  const owner = engineOwnerOf(rel, opts);
  return owner !== null && owner !== engine;
}

// THE PROFILE FILTER, beside the engine filter (lib/install-profile.mjs computes the set). Files
// only an install profile uses: everything under .playdreams/profiles/<p>/ plus these hooks.
export const PROFILE_OWNED_FILES = {
  ".playdreams/hooks/art-pretool-dispatch.mjs": "art",
  ".playdreams/hooks/art-stop-dispatch.mjs": "art",
};

/**
 * True when the install `profile` does not ship `rel`. `full` (or absent) withholds only the files a
 * named profile owns, so a full install is exactly as before; a named profile ships `profileSet`
 * (its computed file set) and nothing else. A named profile with no set fails open (ships all).
 */
export function isProfileForeign(rel, profile, profileSet = null) {
  const p = norm(rel);
  if (!profile || profile === "full") {
    const m = /^\.playdreams\/profiles\/([^/]+)\//.exec(p);
    return Boolean(m || PROFILE_OWNED_FILES[p]);
  }
  return profileSet ? !profileSet.has(p) : false;
}

// Remove each now-empty parent of `rel` up to (never including) the target root.
function removeEmptyParents(fsLike, targetRoot, rel) {
  let dir = nodePath.posix.dirname(rel);
  while (dir && dir !== "." && dir !== "/") {
    const abs = nodePath.join(targetRoot, dir);
    try {
      if (fsLike.readdirSync(abs).length) return;
      fsLike.rmSync(abs, { recursive: true, force: true });
    } catch {
      return;
    }
    dir = nodePath.posix.dirname(dir);
  }
}

/**
 * Settle the copies of an engine-foreign file the target already holds. `dests` are
 * target-relative paths; `isStock(text, bytes)` says whether a copy is a shipped stock version.
 * Stock copies are removed (with the dirs that removal empties); anything else — including a copy
 * that cannot be read or proven — is kept. A dry run reports the same split and touches nothing.
 */
export function settleForeignCopies({
  fsLike = nodeFs,
  targetRoot,
  dests,
  isStock,
  dryRun = false,
}) {
  const removed = [];
  const kept = [];
  for (const rel of [...new Set((dests ?? []).map(norm))]) {
    const abs = nodePath.join(targetRoot, rel);
    if (!fsLike.existsSync(abs)) continue;
    let stock = false;
    try {
      const bytes = fsLike.readFileSync(abs);
      stock = isStock(String(bytes), bytes);
    } catch {
      stock = false;
    }
    if (!stock) {
      kept.push(rel);
      continue;
    }
    if (!dryRun) {
      try {
        fsLike.rmSync(abs, { force: true });
      } catch {
        kept.push(rel);
        continue;
      }
      removeEmptyParents(fsLike, targetRoot, rel);
    }
    removed.push(rel);
  }
  return { removed, kept };
}
