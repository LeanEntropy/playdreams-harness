// THE HARNESS'S OWN LICENCE FILES land under .playdreams/ in a game project, never at its root:
// there they would clash with the game's own LICENSE, and NOTICE covers only the harness's files.
// The source keeps them at its root (where its repository needs them); only the destination moves
// (install-into.mjs resolveDest). LICENSE, NOTICE and LICENSES/ stay siblings, so NOTICE's relative
// references resolve in both places. A root path of the same name in a game is the game's own.
// LEAF module: no imports.
export const HARNESS_HOME = ".playdreams/";
const HOMED_FILES = new Set(["LICENSE", "NOTICE"]);

/** True for a manifest path that installs under .playdreams/ instead of at its own path. */
export function isHarnessHomed(rel) {
  const p = String(rel).replaceAll("\\", "/");
  return HOMED_FILES.has(p) || p.startsWith("LICENSES/");
}
