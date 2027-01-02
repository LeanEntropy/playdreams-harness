// Shared fixtures for the image CLI tests, which are split across two files:
// sprite-studio-image.test.mjs (the surface: list-backends, estimate, status, guard rails) and
// sprite-studio-image-generate.test.mjs (the generation path: actual requests and their outcomes).
// Unlike sprite-studio-image-fixtures.mjs (which hands callers a store root for generateImage
// directly), `repo()` here returns the REPO root — runImageCli derives the store root itself via
// storeRoot(repoRoot), so its deps need the repo root, not a pre-joined store path.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildConfig, resolveConfig } from "../jen-config.mjs";
import { encodePng } from "../png-codec.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { createCharacter, initStore } from "../sprite-studio-store-core.mjs";
import { makeTempDir, writeTestBudget } from "./test-tmp.mjs";

export const NOW = () => "2026-09-09T10:00:00.000Z";
export const IGNORED = { exec: () => ({ status: 0 }) };
const withKey = { OPENAI_API_KEY: "sk-x" };
export const CFG = resolveConfig(buildConfig(withKey), withKey);

export function repo(prefix) {
  const r = makeTempDir(prefix);
  writeTestBudget(r);
  const root = join(r, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return r;
}

export function cutout(w = 32, h = 32) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = Math.hypot(x - w / 2 + 0.5, y - h / 2 + 0.5);
      data[i + 3] = d <= 8 ? 255 : d <= 10 ? Math.round(255 * (1 - (d - 8) / 2)) : 0;
      data[i + 1] = 160;
    }
  return encodePng({ width: w, height: h, data });
}

export const okCli = async ({ argv }) => {
  const out = argv[argv.indexOf("--out") + 1];
  writeFileSync(out, cutout());
  return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.038 }] };
};
