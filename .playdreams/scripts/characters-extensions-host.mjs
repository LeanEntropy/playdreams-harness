// The host side of the character studio's extensions (plan 2026-12-23, Task 2): where the two
// folders are, which game the project has now, and which three.js modules the viewer carries. The
// plugin reads and checks the extensions themselves (studio-plugins/characters/server/extensions.mjs).
//   extensionHost(repoRoot, engine) -> { engine | null, roots: { engine, game, project, contain, modules } | null, preview }
// `preview` draws a character in the project's engine (characters-extension-preview.mjs), or is null.
import { enginePreview } from "./characters-extension-preview.mjs";
import { extensionRoots } from "./characters-extension-roots.mjs";

export function extensionHost(repoRoot, engine) {
  const roots = extensionRoots(repoRoot, engine);
  if (!roots) return { engine: null, roots: null, preview: null };
  return { engine, roots, preview: enginePreview(repoRoot, engine) };
}
