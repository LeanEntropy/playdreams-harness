#!/usr/bin/env node
// teardown-leak-guard — find material extracted from a reference app in the project: an exact
// copy of any file in a teardown manifest, a tracked file inside a teardown directory, or game code
// that names a teardown root. Name-alike assets are reported as advisory warnings.
//
// WHAT IT DOES WITH A FINDING. Testing with research-derived assets is allowed; RELEASING them is
// not. So: every copy is added to a managed .gitignore block (teardown-gitignore.mjs) so it is not
// committed, the finding is recorded for the SessionStart warning, and only store-deploy
// bundle|upload REFUSES, through exportLeakCheck(..., { release: true }). Every build only warns.
//
//   node .playdreams/scripts/teardown-leak-guard.mjs [--manifest <m.json>[,<m2.json>]]
//        [--repo <dir>] [--ship-dir <dir>] [--config <leak-guard.config.json>] [--fast] [--json]
//
//   --manifest  default: every manifest this project registered (teardown-config.mjs listManifests).
//   --ship-dir  the shipping game dir (default: gameDir from .playdreams/config.json).
//   --config    { "allow": [{ "path", "reason" }], "commonStems": [...], "minStemLength": 6 };
//               a `leak-guard.config.json` beside each manifest is read automatically.
//   --fast      what the hooks run: git blob ids for tracked files, sha256 only for modified and
//               untracked ones (2 git spawns). The default hashes every file (catches a tracked
//               copy whose blob git normalised, e.g. line endings).
//
// Runs whether or not the workflow is enabled — protection never depends on the switch. The
// commit and Stop hooks (hooks/teardown-leak-gate.mjs, warn-only) and the export/store scripts call
// runLeakGuard(); every run records its result for the SessionStart warning.
// Exit codes follow verdict.mjs: 0 pass, 1 fail, 2 unverifiable, 3 absent.

import "./lib/script-run.mjs";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import {
  inRepoTeardownPrefixes,
  isTeardownPath,
  leakReleaseBlock,
  leakWarning,
  listManifests,
  teardownPresent,
  writeLeakState,
} from "./teardown-config.mjs";
import { ignoredResearchPaths, ignoreResearchAssets } from "./teardown-gitignore.mjs";
import {
  adjudicate,
  findLeaks,
  indexManifests,
  MIN_HASH_BYTES,
  sha256,
  TEXT_EXT,
} from "./teardown-leak-core.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

const MAX_HASH_BYTES = 64 * 1024 * 1024;

function git(repo, args, exec) {
  const r = exec("git", ["-C", repo, ...args], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) return null;
  return String(r.stdout).split("\0").filter(Boolean);
}

function readConfig(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

function hashFile(repo, rel, { wantText, wantHash }) {
  if (!wantText && !wantHash) return null;
  let st;
  try {
    st = statSync(join(repo, rel));
  } catch {
    return null; // deleted in the work tree but still in the index
  }
  if (!st.isFile() || st.size > MAX_HASH_BYTES) return null;
  const buf = readFileSync(join(repo, rel));
  return {
    sha256: wantHash && buf.length >= MIN_HASH_BYTES ? sha256(buf) : null,
    text: wantText ? buf.toString("utf8") : null,
  };
}

/**
 * Enumerate + hash the repo. Each file carries the git blob id of its STAGED content (`oid`, from
 * the index — free, no read) and, when read, the sha256 of its WORK-TREE bytes. Returns null when
 * git cannot enumerate the repo.
 */
export function scanRepo(repo, { fast = false, shipDir = null, exec = spawnSync } = {}) {
  const index = git(repo, ["ls-files", "-s", "-z"], exec);
  const changed = git(repo, ["ls-files", "-z", "-m", "-o", "--exclude-standard"], exec);
  if (index === null || changed === null) return null;
  const inShip = (p) => shipDir && (shipDir === "." || p.startsWith(`${shipDir}/`));
  const isText = (p) => inShip(p) && TEXT_EXT.has(extname(p).toLowerCase());
  const byPath = new Map();
  for (const line of index) {
    const path = line.slice(line.indexOf("\t") + 1);
    byPath.set(path, { path, oid: line.split(" ")[1] ?? null, sha256: null, text: null });
  }
  // Paths our managed .gitignore block hides are still on disk and still packed by an export.
  const dirty = new Set([...changed, ...ignoredResearchPaths(repo)]);
  for (const p of new Set([...byPath.keys(), ...dirty])) {
    const wantHash = !fast || dirty.has(p) || !byPath.has(p);
    const wantText = isText(p) && (!fast || dirty.has(p));
    const f = hashFile(repo, p, { wantText, wantHash });
    if (f) byPath.set(p, { path: p, oid: byPath.get(p)?.oid ?? null, ...f });
  }
  const tracked = index.map((l) => l.slice(l.indexOf("\t") + 1));
  return { files: [...byPath.values()], tracked };
}

function shipDirOf(repo) {
  return readConfig(join(repo, ".playdreams", "config.json")).gameDir ?? null;
}

/**
 * The whole guard as a function: { verdict, open, warnings, accepted, rotten, scanned }.
 * Records the result in the local leak state (the SessionStart alert reads it).
 */
export function runLeakGuard(
  repo,
  {
    manifests = null,
    fast = false,
    shipDir,
    config = null,
    exec,
    record = true,
    ignore = true,
  } = {},
) {
  const list = manifests ?? listManifests(repo);
  const missing = list.filter((p) => !existsSync(p));
  if (missing.length)
    return { verdict: absent(`manifest not found: ${missing.join(", ")}`), open: [], warnings: [] };
  const loaded = list.map((p) => ({ p, m: readConfig(p) }));
  const cfgs = [
    config ?? {},
    ...loaded.map(({ p }) => readConfig(join(dirname(p), "leak-guard.config.json"))),
  ];
  const merged = {
    allow: cfgs.flatMap((c) => (Array.isArray(c.allow) ? c.allow : [])),
    commonStems: cfgs.flatMap((c) => (Array.isArray(c.commonStems) ? c.commonStems : [])),
    minStemLength: cfgs.map((c) => c.minStemLength).find(Number.isInteger),
  };
  const index = indexManifests(
    loaded.map(({ m }) => m),
    merged,
  );
  const ship = shipDir === undefined ? shipDirOf(repo) : shipDir;
  const scan = scanRepo(repo, { fast, shipDir: ship, exec });
  if (!scan)
    return { verdict: unverifiable(`git could not enumerate ${repo}`), open: [], warnings: [] };
  const prefixes = inRepoTeardownPrefixes(repo);
  const tracked = scan.tracked
    .filter((p) => isTeardownPath(p, prefixes))
    .map((p) => ({
      kind: "teardown-path",
      severity: "high",
      path: p,
      source: "teardown directory",
    }));
  const r = adjudicate(
    [...tracked, ...findLeaks(scan.files, index, { shipDir: ship })],
    merged.allow,
  );
  const trackedSet = new Set(scan.tracked);
  for (const f of [...r.open, ...r.warnings]) f.tracked = trackedSet.has(f.path);
  // Research-derived copies are kept out of commits by ignoring them — never by blocking a commit.
  if (ignore)
    ignoreResearchAssets(
      repo,
      r.open.filter((f) => f.kind === "hash-match").map((f) => f.path),
    );
  const n = scan.files.length;
  if (record) writeLeakState(repo, { open: r.open, warnings: r.warnings, scanned: n });
  const base = { ...r, scanned: n, manifestFiles: index.files };
  if (r.open.length)
    return {
      ...base,
      verdict: verdict({
        status: "fail",
        checked: n,
        of: n,
        unit: "repo file(s)",
        reason: `${r.open.length} leak finding(s)`,
      }),
    };
  if (n === 0)
    return {
      ...base,
      verdict: unverifiable(`no files enumerated under ${repo}`, { of: 0, unit: "repo file(s)" }),
    };
  if (index.files === 0 && list.length === 0)
    return {
      ...base,
      verdict: unverifiable(
        "no teardown manifest registered — only tracked teardown paths were checked",
        { checked: n, of: n, unit: "repo file(s)" },
      ),
    };
  const detail = `against ${index.files} extracted-file hash(es); ${r.warnings.length} name warning(s); ${r.accepted.length} adjudicated`;
  return {
    ...base,
    verdict: verdict({ status: "pass", checked: n, of: n, unit: "repo file(s)", detail }),
  };
}

/**
 * For export/store scripts: null when clean, else { block, message }. `release: true` (a store
 * upload) BLOCKS — including when the check cannot run; otherwise it is a warning only.
 */
export function exportLeakCheck(repo, { release = false, ...deps } = {}) {
  if (!teardownPresent(repo)) return null;
  const r = runLeakGuard(repo, { fast: true, ...deps });
  if (r.open.length)
    return { block: release, message: release ? leakReleaseBlock(r.open) : leakWarning(r.open) };
  if (release && r.verdict.status !== "pass" && r.verdict.status !== "unverifiable")
    return {
      block: true,
      message: `teardown leak check could not run (${r.verdict.reason ?? r.verdict.status}) — the upload is REFUSED until it does.`,
    };
  return null;
}

/** For a build: the finding as one line, or null. It never stops the build. */
export function buildLeakWarning(repo, check = exportLeakCheck) {
  try {
    const leak = check(repo);
    if (!leak) return null;
    return `material from a studied game is in the project, see node .playdreams/scripts/teardown-leak-guard.mjs: ${leak.message.split("\n")[1]?.trim() ?? leak.message}`;
  } catch (e) {
    return `the check for material from a studied game could not run: ${e?.message ?? e}`;
  }
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function main(argv = process.argv.slice(2), io = console) {
  const TOOL = "teardown-leak-guard";
  const repo = resolve(arg(argv, "--repo") ?? ".");
  const listed = (arg(argv, "--manifest") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const cfgPath = arg(argv, "--config");
  if (cfgPath && !existsSync(cfgPath))
    return report(TOOL, absent(`config not found: ${cfgPath}`), io);
  const r = runLeakGuard(repo, {
    manifests: listed.length ? listed : null,
    fast: argv.includes("--fast"),
    shipDir: arg(argv, "--ship-dir"),
    config: cfgPath ? readConfig(cfgPath) : null,
  });
  if (argv.includes("--json")) io.log(JSON.stringify({ ...r, verdict: r.verdict }, null, 2));
  else {
    if (r.open?.length) io.error(leakWarning(r.open, { max: 50 }));
    for (const f of r.warnings ?? [])
      io.error(`  [!] name match (advisory): ${f.path} <- ${f.source}`);
    for (const f of r.accepted ?? [])
      io.log(`  [-] adjudicated ${f.kind}: ${f.path} (${f.reason})`);
    for (const p of r.rotten ?? []) io.error(`  [!] allow entry matches nothing — remove it: ${p}`);
  }
  return report(TOOL, r.verdict, io);
}

if (isEntrypoint(import.meta.url)) process.exit(main());
