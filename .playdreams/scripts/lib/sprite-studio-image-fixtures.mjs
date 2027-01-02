// Shared fixtures for the reference-image lifecycle tests, which are split across two files:
// sprite-studio-images.test.mjs (the paths that produce a revision) and
// sprite-studio-images-failures.test.mjs (the paths that do not, and what happens to the money).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildConfig, resolveConfig } from "../jen-config.mjs";
import { encodePng } from "../png-codec.mjs";
import { spendCaps } from "../spend-limits.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { createCharacter, initStore } from "../sprite-studio-store-core.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const NOW = () => "2026-09-09T10:00:00.000Z";
const IGNORED = { exec: () => ({ status: 0 }) };
const CFG = resolveConfig(buildConfig({ OPENAI_API_KEY: "sk-x" }), { OPENAI_API_KEY: "sk-x" });

export function store(prefix) {
  const repo = makeTempDir(prefix);
  const root = join(repo, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

// A disc with an antialiased rim on a transparent field — the shape verifyAlpha accepts.
export function cutout(w = 32, h = 32) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = Math.hypot(x - w / 2 + 0.5, y - h / 2 + 0.5);
      const a = d <= 8 ? 255 : d <= 10 ? Math.round(255 * (1 - (d - 8) / 2)) : 0;
      data[i] = 20;
      data[i + 1] = 160;
      data[i + 2] = 90;
      data[i + 3] = a;
    }
  return encodePng({ width: w, height: h, data });
}

export const OPTS = {
  prompt: "a squat green goblin, side view",
  label: "front, neutral",
  model: "gpt-image-2.5-flare",
  size: "1024x1024",
  quality: "high",
  count: 1,
  idempotencyKey: "sk_a",
  operationId: "op_1",
  now: NOW,
  runStartedAt: "2026-09-09T00:00:00.000Z",
  cfg: CFG,
  artDirectionPath: null,
  // An explicit budget: the harness default limits (the store has no repo config of its own).
  caps: spendCaps(null),
};

// The default fake CLI: writes a valid cut-out at --out and reports success with a figure.
export const okCli =
  (bytes = cutout()) =>
  async ({ argv }) => {
    const out = argv[argv.indexOf("--out") + 1];
    writeFileSync(out, bytes);
    return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.038 }] };
  };
