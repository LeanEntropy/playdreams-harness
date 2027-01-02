// The Phaser adapter. Like the Godot and Unity ones it reads ONLY the neutral sheets
// (currentSheets) — never a take, a selection or a raw frame — and never repacks. It emits, into a
// web prototype's public/sprites/<character>/ atomically: one <action>.png + one <action>.atlas.json
// (a JSON Hash atlas) per current sheet, plus one <character>.anims.json for the whole character. It
// runs inside the store transaction, after the If-Match check, so a stale tab never touches the
// prototype.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveWriteAbs, targetForRoot } from "./art-write-root.mjs";
import { checkoutOf, mutateFor } from "./sprite-studio-checkout-state.mjs";
import {
  PHASER_EMITTER_VERSION,
  phaserAnimsFile,
  phaserAtlas,
} from "./sprite-studio-emit-phaser.mjs";
import { cleanSubpath, currentSheets, findAction } from "./sprite-studio-export-shared.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { placeDirectory } from "./sprite-studio-place.mjs";

export const atlasLeaf = (actionId) => `${actionId}.atlas.json`;
export const animsLeaf = (characterId) => `${characterId}.anims.json`;

// Resolve the prototype the sheets are placed into. `dest` is REQUIRED (a workspace holds many web
// prototypes — there is no single default): a clean relative subpath under the repo, resolving to a
// directory that IS a prototype (has package.json). An absent dest is a distinct BAD_FIELD from an
// escaping one (cleanSubpath), and a resolved-but-not-a-prototype path is NO_GAME_PROJECT — three
// separate refusals, never collapsed.
export function prototypeRoot(repoRoot, dest) {
  if (dest === undefined || dest === null)
    throw new StoreError("BAD_FIELD", "a Phaser export needs the prototype path in `dest`");
  const rel = cleanSubpath(dest, "prototype path");
  const target = assertContained(repoRoot, join(repoRoot, rel));
  if (!existsSync(join(target, "package.json")))
    throw new StoreError(
      "NO_GAME_PROJECT",
      "there is no web prototype (package.json) at that path",
    );
  return target;
}

function validateStage(dir, sheets) {
  for (const { meta } of sheets) {
    const png = readFileSync(join(dir, meta.page.image));
    if (createHash("sha256").update(png).digest("hex") !== meta.page.sha256)
      throw new StoreError("BAD_FIELD", `${meta.page.image} was not staged intact`);
  }
}

export function exportPhaser(
  root,
  {
    characterId,
    actionId,
    repoRoot,
    dest,
    ifMatchRev,
    now = () => new Date().toISOString(),
    writeTarget,
  },
  deps = {},
) {
  if (ifMatchRev == null) throw new StoreError("BAD_FIELD", "exporting needs If-Match: <rev>");
  const proto = prototypeRoot(resolve(repoRoot ?? "."), dest);
  // The export reads and records `writeTarget`'s selection state (plan 2026-11-18, section 9.6).
  const out = mutateFor(
    root,
    characterId,
    actionId,
    checkoutOf(root, writeTarget),
    (draft) => {
      findAction(draft, actionId);
      const sheets = currentSheets(root, characterId, actionId, draft);
      const relDir = `public/sprites/${characterId}`;
      const target = resolveWriteAbs(
        writeTarget ?? targetForRoot(resolve(repoRoot ?? ".")),
        assertContained(proto, join(proto, "public", "sprites", characterId)),
      );
      mkdirSync(dirname(target), { recursive: true });
      const p = paths(root);
      mkdirSync(p.tmp, { recursive: true });
      const sorted = [...sheets].sort((a, b) => (a.meta.name < b.meta.name ? -1 : 1));
      const tmps = [];
      const tmp = (obj) => {
        const t = join(p.tmp, `${randomUUID()}.json`);
        writeFileSync(t, JSON.stringify(obj, null, 2));
        tmps.push(t);
        return t;
      };
      const files = [];
      for (const s of sorted) {
        files.push({ name: s.meta.page.image, from: s.imagePath });
        files.push({ name: atlasLeaf(s.meta.name), from: tmp(phaserAtlas(s.meta)) });
      }
      files.push({
        name: animsLeaf(characterId),
        from: tmp(phaserAnimsFile(sorted.map((s) => s.meta))),
      });
      try {
        placeDirectory({ target, files, validate: (dir) => validateStage(dir, sorted) }, deps.fs);
      } finally {
        for (const t of tmps) rmSync(t, { force: true });
      }
      for (const s of sorted) {
        const a = findAction(draft, s.actionId);
        const exports = {
          ...(a.artifacts.exports ?? {}),
          phaser: {
            at: now(),
            dependsOn: s.meta.fingerprint,
            mode: "json-hash-atlas",
            emitterVersion: PHASER_EMITTER_VERSION,
          },
        };
        a.artifacts = { ...a.artifacts, exports };
      }
      return {
        engine: "phaser",
        dir: relDir,
        files: [
          ...sorted.flatMap((s) => [
            `${relDir}/${s.meta.page.image}`,
            `${relDir}/${atlasLeaf(s.meta.name)}`,
          ]),
          `${relDir}/${animsLeaf(characterId)}`,
        ],
        animations: sorted.map(({ meta }) => ({
          name: meta.name,
          frames: meta.order.length,
          fps: meta.fps,
          loop: meta.loop,
        })),
      };
    },
    { ifMatchRev, now, target: writeTarget },
  );
  return { rev: out.rev, ...out.result };
}
