#!/usr/bin/env node
// Stock hashes let install refresh managed files and remove retired or engine-foreign
// files only when the project still has a shipped version. Regenerate after changes:
//   node .playdreams/scripts/gen-stock-hashes.mjs
//   node .playdreams/scripts/gen-stock-hashes.mjs --check   # CI: exits 1 if stale
//   node .playdreams/scripts/gen-stock-hashes.mjs --root <dir>   # another tree (e.g. an export):
//     working-tree hashes only, merged into <dir>'s own file; git NEVER runs in <dir>
//
// Current and retired paths share one git cat-file batch so each blob is hashed once.
import "./lib/script-run.mjs";
import nodeFs, { readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import {
  ENGINE_OWNER_OPTS,
  hashContent,
  inManagedHashScope,
  isExcludedPath,
  SEED_IF_ABSENT,
  STOCK_HASHES_PATH,
} from "./install-into.mjs";
import { engineOwnerOf } from "./lib/engine-files.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { withManifestOverlay } from "./lib/manifest-overlay.mjs";
import { withOverlayFs } from "./lib/private-overlay.mjs";
import { checkStockHashes, mergeStockHashes } from "./lib/stock-hashes-merge.mjs";
import { repoRoot } from "./paths.mjs";

export { checkStockHashes, mergeStockHashes };

const REPO_ROOT = repoRoot(import.meta.url);

function defaultGit(args, { buffer = false } = {}) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: buffer ? "buffer" : "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

// One `git cat-file --batch` for every unique blob, fed on stdin. Output is a stream of
// "<sha> blob <size>\n<size bytes>\n" records — parsed on a Buffer because the size header is in
// BYTES and a utf8 decode would desynchronise the reader on any multi-byte character.
function defaultCatFile(shas) {
  if (!shas.length) return new Map();
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: REPO_ROOT,
    input: shas.join("\n") + "\n",
    maxBuffer: 512 * 1024 * 1024,
  });
  const contents = new Map();
  let i = 0;
  while (i < out.length) {
    const nl = out.indexOf(0x0a, i);
    if (nl < 0) break;
    const [sha, type, size] = out.toString("utf8", i, nl).split(" ");
    if (type !== "blob") break; // "<sha> missing" — the batch is unparseable past this point
    const start = nl + 1;
    const end = start + Number(size);
    contents.set(sha, out.toString("utf8", start, end));
    i = end + 1; // records are newline-terminated
  }
  return contents;
}

function walk(root, rel, out = [], fs = nodeFs) {
  const abs = nodePath.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(root, childRel, out, fs);
    else out.push(childRel.replaceAll("\\", "/"));
  }
  return out;
}

// The paths this release actually SHIPS and that are in managed scope — the exact set install()
// will classify. Enumerated through the real manifest and the real isExcludedPath, so *.test.mjs
// and node_modules/ are dropped here rather than becoming keys that can never match anything.
function shippedPaths({ root = REPO_ROOT, manifest } = {}, keep) {
  // + the optional private overlay, so its add-on files keep stock hashes where they ship.
  const m =
    manifest ??
    withManifestOverlay(
      JSON.parse(readFileSync(nodePath.join(root, ".playdreams/template-manifest.json"), "utf8")),
      root,
    );
  const excludes = m.managed.excludeDirectories || [];
  // Seen through the private overlay (lib/private-overlay.mjs), exactly as install() sees the source.
  const fs = withOverlayFs(nodeFs, root);
  const rels = [];
  for (const d of m.managed.directories || []) walk(root, d.replace(/\/+$/, ""), rels, fs);
  for (const f of m.managed.files || []) rels.push(f.replaceAll("\\", "/"));
  const seen = new Set();
  for (const rel of rels) {
    if (seen.has(rel)) continue;
    if (isExcludedPath(rel, { includeCodeTemplates: true, excludes })) continue;
    if (!keep(rel)) continue;
    if (!fs.existsSync(nodePath.join(root, rel))) continue;
    seen.add(rel);
  }
  return [...seen].sort();
}

export function shippedInScopePaths(opts = {}) {
  return shippedPaths(opts, inManagedHashScope);
}

// Engine cleanup keys stay outside managed scope. SEED_IF_ABSENT has its own
// seed-hashes.json lookup that a duplicate key here would shadow.
export function shippedCleanupPaths(opts = {}) {
  return shippedPaths(
    opts,
    (rel) =>
      !inManagedHashScope(rel) &&
      !SEED_IF_ABSENT.has(rel) &&
      engineOwnerOf(rel, ENGINE_OWNER_OPTS) !== null,
  );
}

function readCommitted(root) {
  try {
    return JSON.parse(readFileSync(nodePath.join(root, STOCK_HASHES_PATH), "utf8"));
  } catch {
    return null;
  }
}

// Removed paths have no current source. Carry forward only explicitly retired
// keys in shallow clones and exports. Never bless a project's local copy as stock.
function retiredHashes({ root = REPO_ROOT, manifest } = {}, gitFn, blobsFor) {
  const m =
    manifest ??
    JSON.parse(readFileSync(nodePath.join(root, ".playdreams/template-manifest.json"), "utf8"));
  const paths = m.managed.removeIfPresent ?? [];
  const hashes = new Map();
  if (!paths.length) return hashes;
  const retired = (rel) => paths.some((p) => rel === p || rel.startsWith(`${p}/`));
  for (const [rel, list] of Object.entries(readCommitted(root) ?? {}))
    if (retired(rel) && Array.isArray(list)) hashes.set(rel, new Set(list));
  if (!gitFn || !nodeFs.existsSync(nodePath.join(root, "harness-dev"))) return hashes;
  // The old side of each edit/deletion gives every previous regular-file blob,
  // including individual children of a now-retired directory.
  let log;
  try {
    log = gitFn(["log", "--format=", "--raw", "--no-renames", "--no-abbrev", "--", ...paths]);
  } catch {
    return hashes; // no history in an export
  }
  for (const line of log.split("\n")) {
    const match = line.match(/^:100(?:644|755) \d+ ([a-f0-9]+) \w+ [MDT]\t(.+)$/);
    if (!match) continue;
    const [, sha, rel] = match;
    if (!retired(rel)) continue;
    if (!hashes.has(rel)) hashes.set(rel, new Set());
    if (!blobsFor.has(sha)) blobsFor.set(sha, new Set());
    blobsFor.get(sha).add(rel);
  }
  return hashes;
}

const livePaths = (opts) => [...shippedInScopePaths(opts), ...shippedCleanupPaths(opts)];

export function shippedHashKeyPaths(opts = {}) {
  return [...new Set([...livePaths(opts), ...retiredHashes(opts).keys()])].sort();
}

// path -> sorted unique hashes. gitFn/catFileFn/readFn injectable so this is unit-testable
// without a repo (mirrors buildSeedHashMap's shape in gen-seed-hashes.mjs).
export function buildStockHashMap({
  root = REPO_ROOT,
  paths,
  gitFn = defaultGit,
  catFileFn = defaultCatFile,
  readFn,
  existsFn,
} = {}) {
  const fs = withOverlayFs(nodeFs, root);
  const read = readFn ?? fs.readFileSync;
  const exists = existsFn ?? fs.existsSync;
  const keys = paths ?? livePaths({ root });
  const keySet = new Set(keys);
  const map = new Map(keys.map((k) => [k, new Set()]));

  // Current working-tree version first — it may be uncommitted, and it is the one hash a
  // just-updated project is guaranteed to need.
  for (const rel of keys) {
    const abs = nodePath.join(root, rel);
    if (exists(abs)) map.get(rel).add(hashContent(read(abs, "utf8")));
  }

  // Pathspecs are the scope roots, not the 370 individual paths — a `git log` argv of that size
  // blows the Windows command-line limit.
  const pathspecs = [...new Set(keys.map((k) => k.split("/").slice(0, 2).join("/")))].sort();
  let commits = [];
  try {
    commits = gitFn(["log", "--format=%H", "--", ...pathspecs])
      .split("\n")
      .filter(Boolean);
  } catch {
    /* shallow clone or no history — the working-tree hashes above still stand */
  }

  const blobsFor = new Map(); // sha -> Set<path>, so each blob is hashed once and fanned out
  for (const c of commits) {
    let tree = "";
    try {
      tree = gitFn(["ls-tree", "-r", c, "--", ...pathspecs]);
    } catch {
      continue;
    }
    for (const line of tree.split("\n")) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const rel = line.slice(tab + 1).replaceAll("\\", "/");
      if (!keySet.has(rel)) continue; // retired paths are handled separately
      const parts = line.slice(0, tab).split(/\s+/);
      if (parts[1] !== "blob") continue;
      const sha = parts[2];
      if (!blobsFor.has(sha)) blobsFor.set(sha, new Set());
      blobsFor.get(sha).add(rel);
    }
  }

  if (!paths) {
    for (const [rel, hashes] of retiredHashes({ root }, gitFn, blobsFor)) map.set(rel, hashes);
  }
  const contents = catFileFn([...blobsFor.keys()]);
  for (const [sha, rels] of blobsFor) {
    const body = contents.get(sha);
    if (body == null) continue;
    const h = hashContent(body);
    for (const rel of rels) map.get(rel).add(h);
  }

  const out = {};
  for (const rel of [...map.keys()].sort()) {
    const hashes = [...map.get(rel)].sort();
    if (hashes.length) out[rel] = hashes;
  }
  return out;
}

export function main(argv) {
  const check = argv.includes("--check");
  const ri = argv.indexOf("--root");
  if (ri >= 0 && !argv[ri + 1]) throw new Error("--root needs a directory");
  const root = ri >= 0 ? nodePath.resolve(argv[ri + 1]) : REPO_ROOT;
  const outPath = nodePath.join(root, STOCK_HASHES_PATH);
  const noGit = () => {
    throw new Error("--root: git never runs in another tree (working-tree hashes only)");
  };
  const map = buildStockHashMap({ root, gitFn: ri >= 0 ? noGit : defaultGit });
  const total = Object.values(map).reduce((n, a) => n + a.length, 0);

  const committed = readCommitted(root);
  if (check) {
    if (!committed) {
      console.error(
        `[stock-hashes] ${STOCK_HASHES_PATH} is missing or unreadable. Run: node .playdreams/scripts/gen-stock-hashes.mjs`,
      );
      return 1;
    }
    const problems = checkStockHashes(committed, map);
    if (problems.length) {
      console.error(`[stock-hashes] STALE — ${problems.length} problem(s):`);
      for (const p of problems.slice(0, 40)) console.error(`  ${p}`);
      if (problems.length > 40) console.error(`  … and ${problems.length - 40} more`);
      console.error("[stock-hashes] fix: node .playdreams/scripts/gen-stock-hashes.mjs");
      if (ri < 0 && defaultGit(["status", "--porcelain"]).trim()) {
        console.error(
          "[stock-hashes] hint: uncommitted changes present. History-based hashes only see commits: commit first, regenerate, then commit the hashes separately.",
        );
      }
      return 1;
    }
    console.log(
      `[stock-hashes] current: ${Object.keys(map).length} paths, ${total} historical hashes`,
    );
    return 0;
  }

  const merged = mergeStockHashes(map, committed);
  const mergedTotal = Object.values(merged).reduce((n, a) => n + a.length, 0);
  writeFileSync(outPath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(
    `[stock-hashes] wrote ${STOCK_HASHES_PATH}: ${Object.keys(merged).length} paths, ${mergedTotal} historical hashes`,
  );
  return 0;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exit(main(process.argv.slice(2)));
}
