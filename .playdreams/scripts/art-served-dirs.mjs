// In Game by folder for the engines without export presets (plan 2026-12-13 gallery flood, fix 2).
// Web: only what the bundler serves (public/, src/, assets/) under each project root: a
// `prototypes/<p>/` (workspace), the game dir (subdir) or the repo root. Unity: only what the editor
// imports (Assets/, Packages/) under the game dir. Screenshots, sheets and builds beside them are
// not in the game. Godot and an unknown engine are not decided here (null engine → not applicable).
export const SERVED_DIRS = Object.freeze({
  web: Object.freeze(["public", "src", "assets"]),
  unity: Object.freeze(["Assets", "Packages"]),
});

/** True when `engine` decides In Game by served folder. */
export const hasServedDirs = (engine) => Object.hasOwn(SERVED_DIRS, engine ?? "");

/** The served folder `rel` sits in (`prototypes/x/public`), or null. `rel` and `gameDir` are
 *  normalised repo-relative paths (no trailing slash; "." for the root). */
export function servedDirOf(rel, gameDir, mode, engine) {
  if (!hasServedDirs(engine)) return null;
  let root = gameDir === "." || gameDir === "" ? "" : `${gameDir}/`;
  if (engine === "web" && mode === "prototypes-workspace") {
    const m = /^prototypes\/[^/]+\//.exec(rel);
    if (!m) return null;
    root = m[0];
  } else if (mode === "unset" && !root) return null; // unset: build only under a real subdir
  if (root && !rel.startsWith(root)) return null;
  const top = rel.slice(root.length).split("/")[0];
  const inside = rel.length > root.length + top.length + 1;
  return SERVED_DIRS[engine].includes(top) && inside ? `${root}${top}` : null;
}
