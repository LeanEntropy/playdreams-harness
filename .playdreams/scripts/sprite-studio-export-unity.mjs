// The Unity adapter. Like the Godot one it reads ONLY the neutral sheets (currentSheets) — never a
// take, a selection or a raw frame — and never repacks. It emits, into the Unity project's
// Assets/Art/Anim/<character>/ atomically: one <action>.png per current sheet, one
// <character>.slices.json manifest (the rect-list slice data), and an Editor/ builder the Unity MCP
// runs to slice + build one AnimationClip per action. It runs inside the store transaction, after
// the If-Match check, so a stale tab never touches the project.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveWriteAbs, targetForRoot } from "./art-write-root.mjs";
import {
  manifestLeaf,
  rectBuilderCs,
  UNITY_RECT_EMITTER_VERSION,
  unitySliceManifest,
} from "./emit-unity-rect-anim.mjs";
import { pascalCase } from "./emit-unity-sprite-anim.mjs";
import { checkoutOf, mutateFor } from "./sprite-studio-checkout-state.mjs";
import { cleanSubpath, currentSheets, findAction } from "./sprite-studio-export-shared.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { placeDirectory } from "./sprite-studio-place.mjs";

// The Assets-relative folder the sheets land in. Absent → Assets/Art/Anim/<character>; a present
// value is a clean relative subpath UNDER the Unity project (cleanSubpath refuses an absolute or
// escaping one as BAD_FIELD before any write). assertContained is the symlink backstop.
export function unityDest(characterId, dest) {
  if (dest === undefined || dest === null) return `Assets/Art/Anim/${characterId}`;
  return cleanSubpath(dest);
}

const builderLeaf = (characterId) => `Editor/BuildSpriteSheets${pascalCase(characterId)}.cs`;

// After staging, prove each PNG landed intact against its own neutral hash — a corrupt copy never
// swaps in over a good export.
function validateStage(dir, sheets) {
  for (const { meta } of sheets) {
    const png = readFileSync(join(dir, meta.page.image));
    if (createHash("sha256").update(png).digest("hex") !== meta.page.sha256)
      throw new StoreError("BAD_FIELD", `${meta.page.image} was not staged intact`);
  }
}

export function exportUnity(
  root,
  {
    characterId,
    actionId,
    gameRoot,
    dest,
    ifMatchRev,
    now = () => new Date().toISOString(),
    writeTarget,
  },
  deps = {},
) {
  if (!gameRoot || !existsSync(join(gameRoot, "ProjectSettings", "ProjectVersion.txt")))
    throw new StoreError(
      "NO_GAME_PROJECT",
      "there is no Unity project (ProjectSettings/ProjectVersion.txt) in the game directory",
    );
  if (ifMatchRev == null) throw new StoreError("BAD_FIELD", "exporting needs If-Match: <rev>");
  const rel = unityDest(characterId, dest);
  // The export reads and records `writeTarget`'s selection state (plan 2026-11-18, section 9.6).
  const out = mutateFor(
    root,
    characterId,
    actionId,
    checkoutOf(root, writeTarget),
    (draft) => {
      findAction(draft, actionId);
      const sheets = currentSheets(root, characterId, actionId, draft);
      // The checkout the export writes into (art-write-root.mjs): runExport passes the call's
      // resolved target; a bare game root (a direct adapter call) keeps the same path rules.
      const target = resolveWriteAbs(
        writeTarget ?? targetForRoot(gameRoot),
        assertContained(gameRoot, join(gameRoot, rel)),
      );
      mkdirSync(dirname(target), { recursive: true });
      const p = paths(root);
      mkdirSync(p.tmp, { recursive: true });
      const sorted = [...sheets].sort((a, b) => (a.meta.name < b.meta.name ? -1 : 1));
      const manifest = unitySliceManifest(
        characterId,
        sorted.map((s) => s.meta),
      );
      const manifestTmp = join(p.tmp, `${randomUUID()}.json`);
      const builderTmp = join(p.tmp, `${randomUUID()}.cs`);
      writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2));
      writeFileSync(builderTmp, rectBuilderCs(characterId));
      try {
        placeDirectory(
          {
            target,
            files: [
              ...sorted.map((s) => ({ name: s.meta.page.image, from: s.imagePath })),
              { name: manifestLeaf(characterId), from: manifestTmp },
              { name: builderLeaf(characterId), from: builderTmp },
            ],
            validate: (dir) => validateStage(dir, sorted),
          },
          deps.fs,
        );
      } finally {
        rmSync(manifestTmp, { force: true });
        rmSync(builderTmp, { force: true });
      }
      for (const s of sorted) {
        const a = findAction(draft, s.actionId);
        const exports = {
          ...(a.artifacts.exports ?? {}),
          unity: {
            at: now(),
            dependsOn: s.meta.fingerprint,
            mode: "rect-slice",
            emitterVersion: UNITY_RECT_EMITTER_VERSION,
          },
        };
        a.artifacts = { ...a.artifacts, exports };
      }
      return {
        engine: "unity",
        dir: rel,
        files: [
          ...sorted.map((s) => `${rel}/${s.meta.page.image}`),
          `${rel}/${manifestLeaf(characterId)}`,
          `${rel}/${builderLeaf(characterId)}`,
        ],
        menuItem: `PlayDreams/Sprite Studio/Build ${pascalCase(characterId)}`,
        animations: manifest.actions.map((a) => ({
          name: a.name,
          frames: a.order.length,
          fps: a.fps,
          loop: a.loop,
        })),
      };
    },
    { ifMatchRev, now, target: writeTarget },
  );
  return { rev: out.rev, ...out.result };
}
