#!/usr/bin/env node
// Generate .playdreams/seed-hashes.json — every historical stock hash per
// auto-refresh-eligible seed file, harvested from this harness repo's git history.
// install-into.mjs uses it to tell a stock-but-stale seed (safe to refresh) from a
// user-customized one (preserve). Re-run on release whenever a seed file changes:
//   node .playdreams/scripts/gen-seed-hashes.mjs
// NOT enforced the way this comment used to claim: it said "a test asserts the CURRENT stock hash
// of each seed is present, so a stale run fails CI", but the only such test checks exactly ONE
// seed (.claude/commands/reconcile.md, install-into-seeds.test.mjs). That false guarantee is the reason
// nobody noticed this generator was wired into nothing — not CI, not a release script. The model
// to generalize to is gen-stock-hashes.test.mjs, which does completeness + currency + no-strays
// over its whole scope and is backed by a CI step.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import {
  hashContent,
  SEED_HASHES_PATH,
  SEED_IF_ABSENT,
  SEED_NEVER_REFRESH,
} from "./install-into.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { repoRoot } from "./paths.mjs";

// Seeds that get NO hash list, so install() never auto-refreshes or sidecars them:
// - state seeds carry per-project values (engine config, hand-authored MCP servers);
// - SEED_NEVER_REFRESH (CLAUDE.md/AGENTS.md) are project-owned docs the harness must not push over.
export const STATE_SEEDS = new Set([".mcp.json", ".playdreams/config.json"]);
const REPO_ROOT = repoRoot(import.meta.url);

function defaultGit(args) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

// All historical (+ current working-tree) stock hashes for one seed path.
// Deduped + sorted. gitFn/existsFn/readFn injectable for tests.
export function hashesFor(
  rel,
  { repoRoot = REPO_ROOT, gitFn = defaultGit, existsFn = existsSync, readFn = readFileSync } = {},
) {
  const out = new Set();
  // current working-tree version (may be uncommitted)
  const abs = nodePath.join(repoRoot, rel);
  if (existsFn(abs)) out.add(hashContent(readFn(abs, "utf8")));
  // every committed version that touched this path
  let commits = [];
  try {
    commits = gitFn(["log", "--format=%H", "--", rel]).split("\n").filter(Boolean);
  } catch {
    /* untracked */
  }
  for (const c of commits) {
    try {
      out.add(hashContent(gitFn(["show", `${c}:${rel}`])));
    } catch {
      /* not present at this commit */
    }
  }
  return [...out].sort();
}

// Pure-ish: the full seed -> hashes map, skipping state seeds and never-refresh
// docs. hashesForFn injectable for tests.
export function buildSeedHashMap({
  seeds = SEED_IF_ABSENT,
  stateSeeds = STATE_SEEDS,
  neverRefresh = SEED_NEVER_REFRESH,
  hashesForFn = hashesFor,
} = {}) {
  const map = {};
  for (const rel of [...seeds].sort()) {
    if (stateSeeds.has(rel) || neverRefresh.has(rel)) continue;
    const hashes = hashesForFn(rel);
    if (hashes.length) map[rel] = hashes;
  }
  return map;
}

function main() {
  const map = buildSeedHashMap();
  const outPath = nodePath.join(REPO_ROOT, SEED_HASHES_PATH);
  writeFileSync(outPath, JSON.stringify(map, null, 2) + "\n");
  const total = Object.values(map).reduce((n, a) => n + a.length, 0);
  console.log(
    `[seed-hashes] wrote ${SEED_HASHES_PATH}: ${Object.keys(map).length} seeds, ${total} historical hashes`,
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main();
}
