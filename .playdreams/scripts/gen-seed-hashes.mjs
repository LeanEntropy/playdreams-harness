#!/usr/bin/env node
// Generate .playdreams/seed-hashes.json: every published version of each seed file, as a hash.
// install-into.mjs uses it to tell a stock-but-stale seed (safe to refresh) from a
// user-customized one (preserve). The packaging of a release runs it:
//   node .playdreams/scripts/gen-seed-hashes.mjs --root <dir>
//     adds the files of <dir> to the list <dir> has; git NEVER runs in <dir>
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { hashContent, SEED_HASHES_PATH, SEED_IF_ABSENT } from "./install-into.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { mergeStockHashes } from "./lib/stock-hashes-merge.mjs";
import { repoRoot } from "./paths.mjs";

// Seeds that get NO hash list, so install() never auto-refreshes or sidecars them: they carry
// per-project values.
export const STATE_SEEDS = new Set([".playdreams/config.json"]);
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

// Pure-ish: the full seed -> hashes map, skipping state seeds. hashesForFn injectable for tests.
export function buildSeedHashMap({
  seeds = SEED_IF_ABSENT,
  stateSeeds = STATE_SEEDS,
  hashesForFn = hashesFor,
} = {}) {
  const map = {};
  for (const rel of [...seeds].sort()) {
    if (stateSeeds.has(rel)) continue;
    const hashes = hashesForFn(rel);
    if (hashes.length) map[rel] = hashes;
  }
  return map;
}

export function main(argv) {
  const ri = argv.indexOf("--root");
  if (ri >= 0 && !argv[ri + 1]) throw new Error("--root needs a directory");
  const root = ri >= 0 ? nodePath.resolve(argv[ri + 1]) : REPO_ROOT;
  const outPath = nodePath.join(root, SEED_HASHES_PATH);
  const noGit = () => "";
  const from = ri >= 0 ? { repoRoot: root, gitFn: noGit } : {};
  const committed = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null;
  const map = mergeStockHashes(
    buildSeedHashMap({ hashesForFn: (rel) => hashesFor(rel, from) }),
    committed,
  );
  writeFileSync(outPath, `${JSON.stringify(map, null, 2)}\n`);
  const total = Object.values(map).reduce((n, a) => n + a.length, 0);
  console.log(
    `[seed-hashes] wrote ${SEED_HASHES_PATH}: ${Object.keys(map).length} seeds, ${total} historical hashes`,
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2));
}
