// Where one project's studio extensions are read from, and what they may use: the two extension
// folders, the game directory they may point into, and the viewer's own three.js modules. Shared by
// the studio host (characters-extensions-host.mjs), the update check (lib/extension-compat.mjs) and
// studio-extension.mjs, so all three judge an extension alike.
//   extensionRoots(repoRoot, engine) -> { engine, game, project, contain, modules } | null
import { readFileSync } from "node:fs";
import { characterGameRoot, gameFence } from "./characters-export-roots.mjs";
import { extensionFolders } from "./lib/studio-extension-folders.mjs";

const ADDONS = "examples/jsm/";
// The viewer's own list (viewer-runtime.mjs serves these files), as an effect would import them.
const MODULES = Object.freeze(
  JSON.parse(readFileSync(new URL("./viewer-inventory.json", import.meta.url), "utf8"))
    .files.map((f) => f.path)
    .filter((p) => p.startsWith(ADDONS) && p.endsWith(".js"))
    .map((p) => `three/addons/${p.slice(ADDONS.length)}`),
);

export function extensionRoots(repoRoot, engine) {
  const folders = extensionFolders(repoRoot, engine);
  return (
    folders && {
      ...folders,
      project: repoRoot,
      contain: gameFence(characterGameRoot(repoRoot)),
      modules: MODULES,
    }
  );
}
