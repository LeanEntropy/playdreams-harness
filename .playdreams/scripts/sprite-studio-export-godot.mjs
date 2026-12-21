// The Godot adapter. It reads ONLY the neutral sheets (readSheet) — never the take, the selection or
// the frames — emits one SpriteFrames .tres for the character, and places the sheet PNGs and the .tres
// into <gameDir>/art/sprites/<character>/ atomically. It runs inside the store transaction, after the
// If-Match check, so a stale tab never touches the game.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveWriteAbs, targetForRoot } from "./art-write-root.mjs";
import { checkoutOf, mutateFor } from "./sprite-studio-checkout-state.mjs";
import {
  GODOT_EMITTER_VERSION,
  godotSpritesRel,
  nodeOffset,
  spriteFramesTres,
  tresFrameCount,
} from "./sprite-studio-emit-godot.mjs";
import { cleanSubpath, currentSheets, findAction } from "./sprite-studio-export-shared.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { placeDirectory } from "./sprite-studio-place.mjs";

// The destination folder for the sprite, relative to the game root. Absent → the per-character
// default (art/sprites/<c>), so the default export is unchanged. A PRESENT value must be a clean
// relative subpath (cleanSubpath rejects a non-string, empty/blank, absolute/drive or `.`/`..`
// segment as BAD_FIELD at the boundary, before any write). assertContained (in exportGodot) is the
// unconditional backstop for a symlinked escape (PATH_ESCAPE). The returned value is used BOTH as
// the placement path and as the .tres res:// prefix.
export function exportDest(characterId, dest) {
  if (dest === undefined || dest === null) return godotSpritesRel(characterId);
  return cleanSubpath(dest);
}

function validateStage(dir, sheets, characterId) {
  const tres = readFileSync(join(dir, `${characterId}.tres`), "utf8");
  for (const { meta } of sheets) {
    const png = readFileSync(join(dir, meta.page.image));
    if (createHash("sha256").update(png).digest("hex") !== meta.page.sha256)
      throw new StoreError("BAD_FIELD", `${meta.page.image} was not staged intact`);
    if (tresFrameCount(tres, meta.name) !== meta.order.length)
      throw new StoreError(
        "BAD_FIELD",
        `${characterId}.tres does not hold every frame of "${meta.name}"`,
      );
  }
}

export function exportGodot(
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
  if (!gameRoot || !existsSync(join(gameRoot, "project.godot")))
    throw new StoreError(
      "NO_GAME_PROJECT",
      "there is no Godot project (project.godot) in the game directory",
    );
  if (ifMatchRev == null) throw new StoreError("BAD_FIELD", "exporting needs If-Match: <rev>");
  const rel = exportDest(characterId, dest);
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
      const tresTmp = join(p.tmp, `${randomUUID()}.tres`);
      writeFileSync(
        tresTmp,
        spriteFramesTres({ characterId, sheets: sheets.map((s) => s.meta), spritesRel: rel }),
      );
      const sorted = [...sheets].sort((a, b) => (a.meta.name < b.meta.name ? -1 : 1));
      try {
        placeDirectory(
          {
            target,
            files: [
              ...sorted.map((s) => ({ name: s.meta.page.image, from: s.imagePath })),
              { name: `${characterId}.tres`, from: tresTmp },
            ],
            validate: (dir) => validateStage(dir, sheets, characterId),
          },
          deps.fs,
        );
      } finally {
        rmSync(tresTmp, { force: true });
      }
      for (const s of sheets) {
        const a = findAction(draft, s.actionId);
        const exports = {
          ...(a.artifacts.exports ?? {}),
          godot: {
            at: now(),
            dependsOn: s.meta.fingerprint,
            mode: "spriteframes",
            emitterVersion: GODOT_EMITTER_VERSION,
          },
        };
        a.artifacts = { ...a.artifacts, exports };
      }
      return {
        files: [...sorted.map((s) => `${rel}/${s.meta.page.image}`), `${rel}/${characterId}.tres`],
        resPath: `res://${rel}/${characterId}.tres`,
        animations: sorted.map(({ meta }) => ({
          name: meta.name,
          frames: meta.order.length,
          fps: meta.fps,
          loop: meta.loop,
          offset: nodeOffset(meta),
        })),
      };
    },
    { ifMatchRev, now, target: writeTarget },
  );
  return { rev: out.rev, ...out.result };
}
