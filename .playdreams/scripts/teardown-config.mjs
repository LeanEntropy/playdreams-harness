// teardown-config — the reference-teardown workflow's switch, its local records, and the one
// location rule every teardown writer shares. No CLI: imported by teardown-manifest.mjs,
// teardown-ledger.mjs, teardown-leak-guard.mjs, the teardown hook and the SessionStart banner.
//
// OFF BY DEFAULT. The workflow runs only when `.playdreams/config.json` holds
// `"referenceTeardown": { "enabled": true }`. The leak protection does NOT depend on the switch:
// it runs whenever a teardown directory or a registered manifest exists, so turning the workflow
// off after a teardown never turns its protection off.
//
// NEVER COMMITTED, STRUCTURALLY. A teardown lives under `.playdreams/var/teardown/<slug>/` (gitignored
// by `**/.playdreams/var/teardown/`) or outside every repo. classifyLocation() is the check every
// writer runs; it FAILS CLOSED when git is missing, because "outside every repo" and "ignored"
// are both questions only git can answer.
//
// LOCAL RECORDS (under the gitignored state dir, never a session env var):
//   .playdreams/var/state/teardown-manifests.json  every manifest path this project registered
//   .playdreams/var/state/teardown-leaks.json      the last leak scan (the SessionStart alert reads it)

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "./lib/env-child.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const TEARDOWN_DIR = ".playdreams/var/teardown";
export const IGNORE_RULE = "**/.playdreams/var/teardown/";
export const REGISTRY = ".playdreams/var/state/teardown-manifests.json";
export const LEAK_STATE = ".playdreams/var/state/teardown-leaks.json";
export const MANIFEST_NAME = "manifest.json";
export const ENABLE_HINT =
  'reference-teardown is OFF (default). To enable: set "referenceTeardown": { "enabled": true } in .playdreams/config.json.';

const posix = (p) => String(p).replaceAll("\\", "/");
// check-ignore is asked about a FILE inside the dir, never "<dir>/": the trailing-slash form was
// measured reporting ANY directory as ignored in a repo whose .gitignore has CRLF line endings.
const PROBE = ".teardown-location-probe";

function readJsonOr(p, fallback) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}

export function teardownEnabled(root) {
  return (
    readJsonOr(join(root, ".playdreams", "config.json"), {})?.referenceTeardown?.enabled === true
  );
}

export function assertSlug(slug) {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(String(slug ?? "")))
    throw new Error(`slug must be 1-64 of [A-Za-z0-9._-], got ${JSON.stringify(slug)}`);
  return slug;
}

export const slugDir = (root, slug) => join(root, TEARDOWN_DIR, assertSlug(slug));

/** Is this repo-relative path inside a teardown directory (the default one, or a registered one)? */
export function isTeardownPath(rel, extraPrefixes = []) {
  const p = posix(rel).replace(/^\.\//, "");
  if (/(^|\/)\.playdreams\/var\/teardown(\/|$)/i.test(p)) return true;
  return extraPrefixes.some((x) => p === x || p.startsWith(`${x}/`));
}

export function readRegistry(root) {
  const r = readJsonOr(join(root, REGISTRY), {});
  return {
    manifests: Array.isArray(r.manifests) ? r.manifests.filter((m) => typeof m === "string") : [],
  };
}

export function registerManifest(root, manifestPath) {
  const abs = resolve(manifestPath);
  const reg = readRegistry(root);
  if (!reg.manifests.includes(abs)) reg.manifests.push(abs);
  mkdirSync(dirname(join(root, REGISTRY)), { recursive: true });
  writeFileSync(join(root, REGISTRY), `${JSON.stringify(reg, null, 2)}\n`);
  return reg;
}

/** Every existing teardown manifest for this project: the registry plus the default directory. */
export function listManifests(root) {
  const found = new Set(readRegistry(root).manifests.filter((p) => existsSync(p)));
  const base = join(root, TEARDOWN_DIR);
  try {
    for (const d of readdirSync(base, { withFileTypes: true })) {
      const m = join(base, d.name, MANIFEST_NAME);
      if (d.isDirectory() && existsSync(m)) found.add(resolve(m));
    }
  } catch {
    /* no default teardown dir */
  }
  return [...found].sort();
}

/** True when this project holds any teardown material the protection must watch. */
export function teardownPresent(root) {
  return existsSync(join(root, TEARDOWN_DIR)) || listManifests(root).length > 0;
}

/** Repo-relative prefixes of registered teardown dirs/roots that sit INSIDE this repo. */
export function inRepoTeardownPrefixes(root) {
  const out = new Set();
  for (const m of listManifests(root)) {
    const dirs = [dirname(m), readJsonOr(m, {})?.root].filter(Boolean);
    for (const d of dirs) {
      const rel = relative(resolve(root), resolve(d));
      if (rel && !escapesDir(rel)) out.add(posix(rel));
    }
  }
  return [...out];
}

/**
 * May teardown material be written at `dir`? Allowed: outside every git work tree, or inside one
 * at a gitignored path. Anything git cannot answer — including git being absent — is REFUSED.
 * Returns { ok, where: "outside"|"ignored", repo?, reason? }.
 */
export function classifyLocation(dir, { exec = spawnSync } = {}) {
  let probe = resolve(dir);
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  const opts = { encoding: "utf8", windowsHide: true };
  const top = exec("git", ["-C", probe, "rev-parse", "--show-toplevel"], opts);
  if (top.error)
    return {
      ok: false,
      reason: `git is not available (${top.error.code ?? top.error.message}) — cannot prove ${dir} is outside every repo or gitignored, so refusing (fail closed)`,
    };
  if (top.status !== 0) {
    if (/not a git repository/i.test(top.stderr ?? "")) return { ok: true, where: "outside" };
    return {
      ok: false,
      reason: `git could not classify ${dir}: ${String(top.stderr ?? "").trim() || `exit ${top.status}`}`,
    };
  }
  const repo = String(top.stdout).trim();
  const ig = exec(
    "git",
    ["-C", repo, "check-ignore", "-q", "--no-index", `${posix(resolve(dir))}/${PROBE}`],
    opts,
  );
  if (!ig.error && ig.status === 0) return { ok: true, where: "ignored", repo };
  return {
    ok: false,
    repo,
    reason: `${dir} is inside the git work tree ${repo} and is NOT gitignored. Teardown material lives under ${TEARDOWN_DIR}/<slug>/ (ignored by "${IGNORE_RULE}") or outside every repo.`,
  };
}

/** The research-only confirmation a manifest must carry before any teardown work counts. */
export function researchOnlyProblem(manifest) {
  const r = manifest?.researchOnly;
  if (!r)
    return "no research-only confirmation recorded — the USER must confirm (teardown-manifest.mjs confirm)";
  for (const k of ["confirmedBy", "confirmedAt", "verbatim"])
    if (!(typeof r[k] === "string" && r[k].trim()))
      return `research-only confirmation is missing ${k}`;
  return null;
}

export function writeLeakState(root, { open = [], warnings = [], scanned = 0 }) {
  const p = join(root, LEAK_STATE);
  mkdirSync(dirname(p), { recursive: true });
  const body = { at: new Date().toISOString(), scanned, open, warnings };
  writeFileSync(p, `${JSON.stringify(body, null, 2)}\n`);
  return body;
}

export function readLeakState(root) {
  return readJsonOr(join(root, LEAK_STATE), null);
}

export const RELEASE_NOTE = "allowed for testing, will block any production/release build";

/** One plain sentence per finding — the wording every warning, banner and release refusal shares. */
export function leakSentence(f) {
  if (f.kind === "teardown-path")
    return `teardown file ${f.path} is tracked by git — teardown directories are never committed; untrack it: git rm --cached -r -- "${f.path}"`;
  if (f.kind === "root-ref")
    return `game file ${f.path} names the teardown folder ${f.source} — ${RELEASE_NOTE}.`;
  const git = f.tracked
    ? ` It is already tracked, so .gitignore will not untrack it — run: git rm --cached -- "${f.path}"`
    : " It is gitignored (reference-teardown block).";
  return `research-only asset ${f.path} is in the game (matches reference-extracted ${f.source}) — ${RELEASE_NOTE}.${git}`;
}

function listed(open, max) {
  const lines = open.slice(0, max).map((f) => `  - ${leakSentence(f)}`);
  if (open.length > max)
    lines.push(
      `  - ...and ${open.length - max} more (node .playdreams/scripts/teardown-leak-guard.mjs).`,
    );
  return lines;
}

/** Non-blocking warning for commits, turn ends and test builds. */
export function leakWarning(open, { max = 5 } = {}) {
  return [
    `RESEARCH-ONLY ASSETS (reference teardown): ${open.length} file(s) in this project come from a reference app.`,
    ...listed(open, max),
    "  Fine for testing. Any production/release build (release export, store upload) is REFUSED until",
    "  each is replaced with our own work. Tell the user plainly.",
  ].join("\n");
}

/** The refusal a production/release path prints. */
export function leakReleaseBlock(open, { max = 5 } = {}) {
  return [
    `RELEASE REFUSED (reference teardown): ${open.length} file(s) in this build come from a reference app.`,
    ...listed(open, max),
    "  Research-only material never ships. Replace each with our own work, then re-run",
    "  node .playdreams/scripts/teardown-leak-guard.mjs until it passes.",
  ].join("\n");
}

/** The SessionStart line while the last scan found research-only assets; null otherwise. */
export function leakBannerLine(root) {
  const s = readLeakState(root);
  const open = Array.isArray(s?.open) ? s.open : [];
  if (open.length === 0) return null;
  return `[teardown] ${open.length} research-only asset(s) in the game (last scan ${s.at}) — ${RELEASE_NOTE}. First: ${leakSentence(open[0])} Details: node .playdreams/scripts/teardown-leak-guard.mjs`;
}
