// The shared store fixture for the binding suites. One character, N images already committed to
// the store-level collection, so a binding test starts at the only thing it is about: the binding.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { encodePng } from "../png-codec.mjs";
import { allocateImageIds, putImage } from "../sprite-studio-collection.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { createCharacter, initStore } from "../sprite-studio-store-core.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const NOW = () => "2026-09-10T10:00:00.000Z";
export const ALL = ["clean", "matteReview", "selection", "normalized", "sheet", "exports"];
const IGNORED = { exec: () => ({ status: 0 }) };
const png = () => encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 7) });

export function bindingStore(prefix, images = 2) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  const ids = allocateImageIds(root, images, { now: NOW }).imageIds;
  for (const imageId of ids)
    putImage(root, {
      imageId,
      pngBytes: png(),
      slug: "goblin-scout",
      displayName: "Goblin Scout",
      source: "generated",
      billing: { status: "charged", usd: 0.04, basis: "measured" },
      w: 8,
      h: 8,
      now: NOW,
    });
  return { root, ids };
}
