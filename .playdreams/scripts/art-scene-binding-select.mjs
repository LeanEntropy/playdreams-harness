// art-scene-binding-select — which scene-binding reader an engine has. Godot
// (art-scene-binding.mjs) and Unity (art-scene-binding-unity.mjs, Arc 2) are registered; Web (Arc 3)
// has none yet, and asking for a missing binder is REFUSED (EngineUnknownError) so art-wired's engine
// half fails closed — "no binder" must never read as "binding checked, nothing wrong".

import { bindProject, resPathToFile } from "./art-scene-binding.mjs";
import { bindProjectUnity } from "./art-scene-binding-unity.mjs";
import { EngineUnknownError } from "./reference-engine-adapter.mjs";

export const BINDERS = {
  godot: { bind: bindProject, toFile: resPathToFile },
  // Unity resource paths are already project-relative (no `res://` scheme), so `toFile` is identity.
  unity: { bind: bindProjectUnity, toFile: (p) => p },
};

export function binderFor(engine) {
  const b = BINDERS[engine ?? ""];
  if (!b)
    throw new EngineUnknownError(
      `no scene binder for ${JSON.stringify(engine ?? null)} — the ${engine ?? "unknown"}-engine binder is not registered yet, so scene binding CANNOT be checked here`,
    );
  return b;
}
