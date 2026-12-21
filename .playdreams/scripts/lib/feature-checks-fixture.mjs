// feature-checks-fixture — TEST FIXTURES for feature-checks / feature-reference: a synthetic project
// with a contract, a scenario spec and a fake run-capture that renders a "bloom" animation as real
// PNGs plus the Screenshot autoload's markers. No Godot, no game project: synthetic only.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { encodePng } from "../png-codec.mjs";
import { appendEvents } from "./feature-events-store.mjs";
import { scenarioRel } from "./feature-scenario.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const FID = "F-BLOOM";
export const W = 64;
export const H = 48;

/** One frame: gradient backdrop, a lotus square sized by bloom progress, an optional stray petal. */
export function synthFrame({ progress, petal = false }) {
  const data = Buffer.alloc(W * H * 4);
  const half = Math.round(4 + 12 * Math.min(1, Math.max(0, progress)));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let rgb = [20 + x * 2, 40 + y * 2, 90];
      if (Math.abs(x - 32) <= half && Math.abs(y - 24) <= half) rgb = [240, 200, 220];
      if (petal && x >= 50 && x < 58 && y >= 4 && y < 12) rgb = [255, 0, 0];
      data.set([...rgb, 255], (y * W + x) * 4);
    }
  return { width: W, height: H, data };
}

export const SCENARIO = {
  schema: "feature-scenario/1",
  entry: { scene: "res://scenes/streak.tscn", args: ["--route=victory"] },
  seed: { args: ["--seed-profile=day3"] },
  fixedFps: 30,
  burst: { frames: 16, intervalFrames: 2 },
  events: ["bloom_start", "bloom_end"],
  tolerances: { frameDelta: 8, maxDiffFraction: 0.01, eventMs: 100 },
  stages: [{ from: "bloom_start", to: "bloom_end", minMs: 300 }],
};

/**
 * A fake runCapture: writes the burst PNGs under <projectDir>/screenshots and prints the markers.
 * `start`/`durFrames` drive the bloom (a sped-up build uses a smaller durFrames); `petal` makes a
 * node reappear after the bloom. Timing runs (no fixedFps) print wall-clock-like t_ms of 33/frame.
 */
export function fakeCapture({ start = 10, durFrames = 12, petal = false, calls = [] } = {}) {
  return async (o) => {
    calls.push(o);
    const dir = path.join(o.projectDir, "screenshots");
    mkdirSync(dir, { recursive: true });
    const interval = o.burstInterval ?? 4;
    const lines = [];
    const pngPaths = [];
    for (let i = 0; i < o.burst; i++) {
      const f = i * interval;
      const label = `${o.label}-b${String(i).padStart(3, "0")}`;
      const img = synthFrame({
        progress: (f - start) / durFrames,
        petal: petal && f >= start + durFrames,
      });
      writeFileSync(path.join(dir, `${label}.png`), encodePng(img));
      lines.push(`[SCREENSHOT-FRAME] label=${label} frame=${f} t_ms=${f * 33}`);
      pngPaths.push(`screenshots/${label}.png`);
    }
    lines.push(`[FEATURE-EVENT] bloom_start ${start * 33} frame=${start}`);
    lines.push(`[FEATURE-EVENT] bloom_end ${(start + durFrames) * 33} frame=${start + durFrames}`);
    return { status: "ok", pngPaths, stdout: `${lines.join("\n")}\n` };
  };
}

export function contract(checks) {
  return {
    schema: "feature-contract/1",
    feature: FID,
    revision: 2,
    updatedAt: "2026-11-02T00:00:00Z",
    status: "in-progress",
    paths: { own: ["scripts/**"], shared: [] },
    rules: [
      {
        id: "R1",
        date: "2026-11-01",
        source: "s",
        provenance: "direct",
        note: null,
        quote: "Do not scale the lily.",
      },
    ],
    clauses: [
      {
        id: "R1.1",
        rule: "R1",
        expect: "lily never scales",
        status: "active",
        checks: checks.map((c) => c.id),
      },
    ],
    reference: {
      integrated: { id: null, commit: null, approvalEvent: null, scenarios: {} },
      assets: [],
    },
    checks,
  };
}

export const scenarioCheck = (over = {}) => ({
  id: "bloom.sequence",
  kind: "scenario",
  required: true,
  target: scenarioRel(FID, "bloom"),
  clauses: ["R1.1"],
  ...over,
});

/** A synthetic project root (engine, gameDir Game) with the contract, doc and scenario written. */
export function makeProject({
  engine = "godot",
  checks = [scenarioCheck()],
  root = makeTempDir("pd-fchk-"),
} = {}) {
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(
      path.join(root, rel),
      typeof body === "string" ? body : JSON.stringify(body, null, 2),
    );
  };
  w(".playdreams/config.json", { engine, gameDir: "Game" });
  w(
    "Game/project.godot",
    '[application]\nconfig/name="Fixture"\n\n[autoload]\nScreenshot="*res://autoloads/screenshot.gd"\n',
  );
  w("Game/autoloads/screenshot.gd", "extends Node\n");
  w("Game/autoloads/feature_markers.gd", "extends Node\n");
  w("Game/scripts/streak.gd", "extends Node\n");
  w(
    "Game/tests/unit/test_streak.gd",
    "extends GutTest\n\nfunc test_the_lily_never_scales():\n\tpass\n",
  );
  w(
    `docs/features/${FID}.md`,
    `# Bloom\n\n**Status:** in progress\n**Contract:** ${FID}.contract.json\n`,
  );
  w(`docs/features/${FID}.contract.json`, contract(checks));
  w(scenarioRel(FID, "bloom"), SCENARIO);
  return root;
}

/** Append one owner-authored, hook-captured feedback row; returns its seq. */
export function ownerFeedback(root, text = `yes, ship it\napprove ${FID}/candidate-1`) {
  const [row] = appendEvents(root, [
    {
      kind: "feedback",
      feature: FID,
      source: "artifact-thread:t/comment:c1",
      commentId: "c1",
      fingerprint: "fp1",
      author: "owner",
      access: "owner",
      via: "hook",
      text,
    },
  ]);
  return row.seq;
}

/** Append one CLI feedback row (unverified, never an owner statement); returns its seq. */
export function cliFeedback(root) {
  const [row] = appendEvents(root, [
    {
      kind: "feedback",
      feature: FID,
      source: "chat",
      fingerprint: "fp2",
      author: "owner",
      access: null,
      via: "cli",
      verified: false,
      text: "ok",
    },
  ]);
  return row.seq;
}
