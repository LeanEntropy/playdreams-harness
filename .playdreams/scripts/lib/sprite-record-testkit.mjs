// Fixtures for the sprite record suites (plan 2026-11-20 S1): frame bytes, a valid two-state
// record over a shared frame pool, and a temp project root with an optional config.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "./test-tmp.mjs";

export const sha = (buf) => createHash("sha256").update(buf).digest("hex");
export const fid = (buf) => `f-${sha(buf).slice(0, 16)}`;

/** Three distinct "PNG" payloads (the record never decodes them). */
export const FRAME_BYTES = [Buffer.from("frame-a"), Buffer.from("frame-b"), Buffer.from("frame-c")];

/** { doc, frames: Map<frameId, Buffer> } — a valid record; `id` defaults to "cafe-sparrow". */
export function sampleSprite(id = "cafe-sparrow", bytes = FRAME_BYTES) {
  const frames = new Map(bytes.map((b) => [fid(b), b]));
  const pool = {};
  for (const [k, b] of frames)
    pool[k] = {
      file: `frames/${k}.png`,
      sha256: sha(b),
      w: 186,
      h: 222,
      from: { source: "s1", index: 52, timeSec: 1.733 },
      trim: null,
    };
  const [a, b, c] = [...frames.keys()];
  const doc = {
    format: "pd-sprite",
    version: 1,
    id,
    rev: 0,
    displayName: "Café sparrow",
    kind: "character",
    canvas: { width: 186, height: 222 },
    pivot: { x: 0.5, y: 1, anchorType: "foot" },
    pixelsPerUnit: null,
    identity: { reference: null, descriptor: "", styleNotes: "" },
    sources: {
      s1: {
        kind: "video",
        path: "art/ui/wip/clip.mp4",
        sha256: "a".repeat(64),
        artId: null,
        container: "mp4",
        codec: "h264",
        width: 720,
        height: 1280,
        durationSec: 5,
        fps: 30,
        frameCount: 150,
        generation: null,
      },
    },
    frames: pool,
    states: [
      {
        name: "fly",
        loop: true,
        repeat: null,
        direction: "pingpong",
        fps: 24,
        source: { ref: "s1", inSec: 1.733, outSec: 2.7, sampledFps: 30, cleanRecipeHash: "x" },
        frames: [
          { frame: a, durationMs: 20 },
          { frame: b, durationMs: 30 },
          { frame: a, durationMs: 42 },
        ],
        events: [{ name: "flap", pos: 1 }],
        pivot: null,
      },
      {
        name: "idle",
        loop: false,
        repeat: 2,
        direction: "forward",
        fps: 12,
        source: null,
        frames: [{ frame: c, durationMs: 83 }],
        events: [],
        pivot: null,
      },
    ],
    exports: [],
    adoptedFrom: [],
    lineage: { parents: [], createdAt: null, updatedAt: null, actor: {} },
    cost: { totalUsd: 0 },
  };
  return { doc, frames };
}

/** A temp project root; `config` (an object) is written to .playdreams/config.json when given. */
export function spriteProject(prefix, config) {
  const root = makeTempDir(prefix);
  if (config) {
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  }
  return root;
}
