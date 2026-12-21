// Fixtures for the art-gen job suites: a temp repo with a mounted studio store, and a MOCK
// generator CLI (no provider, no spend) that writes an opaque scene, or a disc cut-out at a known
// position for a transparent request, and records every argv it was spawned with.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { encodePng } from "../png-codec.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { ctxFor } from "./sprite-studio-api-image-testkit.mjs";
import { writeTestBudget } from "./test-tmp.mjs";

export const W = 64;
export const DISC = { x: 20, y: 40 }; // the element's centre in the mock's transparent output

export function scenePng(w = W, h = W, rgb = [40, 90, 160]) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
  return encodePng({ width: w, height: h, data });
}

export function discPng(cx = DISC.x, cy = DISC.y, w = W, h = W) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx + 0.5, y - cy + 0.5);
      const a = d <= 8 ? 255 : d <= 10 ? Math.round(255 * (1 - (d - 8) / 2)) : 0;
      data.set([200, 120, 40, a], (y * w + x) * 4);
    }
  return encodePng({ width: w, height: h, data });
}

const flagOf = (argv, f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);

/** The mock CLI: `seen` collects { argv, plans, jobs } at each spawn (what existed BEFORE it). */
export function mockCli(root) {
  const seen = [];
  const runCli = async ({ argv }) => {
    const plansDir = join(root, "plans");
    const jobsDir = join(root, "jobs");
    seen.push({
      argv,
      plans: existsSync(plansDir) ? readdirSync(plansDir) : [],
      jobs: existsSync(jobsDir) ? readdirSync(jobsDir, { recursive: true }).map(String) : [],
    });
    const out = flagOf(argv, "--out");
    const transparent = flagOf(argv, "--background") === "transparent";
    writeFileSync(out, transparent ? discPng() : scenePng());
    return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.05 }] };
  };
  return { seen, runCli };
}

/** A temp repo + studio context (repoRoot is the temp repo, never this checkout). */
export function jobRig(prefix = "art-gen-job-") {
  const base = ctxFor(prefix);
  const repoRoot = resolve(base.root, ...STORE_REL.split("/").map(() => ".."));
  writeTestBudget(repoRoot);
  const cli = mockCli(base.root);
  const studio = { ...base, repoRoot, runCli: cli.runCli };
  const file = (rel, bytes) => {
    const p = join(repoRoot, rel);
    mkdirSync(resolve(p, ".."), { recursive: true });
    writeFileSync(p, bytes);
    return rel;
  };
  const deps = (over = {}) => ({
    root: repoRoot,
    connect: async () => null,
    localDeps: () => ({ studio }),
    ...over,
  });
  return { studio, repoRoot, seen: cli.seen, file, deps };
}

export const JEN = { PD_ART_ACTOR: "agent:jen", CLAUDECODE: "1" };

/** Write the temp repo's spend limits where spendCaps reads them (config.json costLedger). */
export function setLimits(repoRoot, costLedger) {
  mkdirSync(join(repoRoot, ".playdreams"), { recursive: true });
  writeFileSync(join(repoRoot, ".playdreams", "config.json"), JSON.stringify({ costLedger }));
}
