// local-pkg — the ONE package resolver (read side). `resolve(pkg, bin?, { tree })` reads the
// package's own package.json inside a tree's node_modules and returns its JS entry (from `bin`, so a
// caller runs `process.execPath <entry>` and never a PATH shim), its version, and an installation
// identity — the entry's realpath, the package version and the lock integrity — that cache keys use
// instead of a shim's mtime. `resolveInstalled` finds an EXISTING install wherever the harness can
// see one (the active mcp-external tree, the old mcp-servers copy, a global npm install, a bare PATH
// command), every hop canonicalised and contained. No spawn, no network.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { escapesDir } from "./win-cmd.mjs";

const readJson = (fs, p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));

/** The package's directory under `tree` (scoped names keep their slash). */
export const pkgDir = (tree, pkg) => nodePath.join(tree, "node_modules", ...String(pkg).split("/"));

/** The bin entry (relative to the package dir) for `bin`, the only bin, or null. */
export function binEntry(pj, bin) {
  const b = pj?.bin;
  if (typeof b === "string") return b;
  if (!b || typeof b !== "object") return null;
  if (bin && typeof b[bin] === "string") return b[bin];
  const vals = Object.values(b).filter((v) => typeof v === "string");
  return !bin && vals.length === 1 ? vals[0] : null;
}

/** The lockfile integrity npm recorded for `pkg` in `tree`, or null. */
export function lockIntegrity(tree, pkg, { fs = nodeFs } = {}) {
  try {
    const lock = readJson(fs, nodePath.join(tree, "package-lock.json"));
    return lock?.packages?.[`node_modules/${pkg}`]?.integrity ?? null;
  } catch {
    return null;
  }
}

// ---- containment: every hop canonicalised (realpath) and checked on its own ---------------------
const UNC = /^(\\\\|\/\/)/; // UNC and device paths: \\server, //server, \\?\, \\.\
const fold = (x) => (process.platform === "win32" ? x.toLowerCase() : x);
// The native realpath expands 8.3 short names and resolves junctions the JS one can leave as-is.
const realNative = (fs, p) => (fs.realpathSync.native ?? fs.realpathSync)(p);
/** The canonical path of `p`, or null for a UNC/device path or one that cannot be resolved. */
export function realHop(fs, p) {
  if (!p || UNC.test(String(p))) return null;
  try {
    const r = realNative(fs, p);
    return UNC.test(r) ? null : r;
  } catch {
    return null;
  }
}
/** Is canonical `p` the canonical `dir` itself or below it? */
export function within(dir, p) {
  const rel = nodePath.relative(fold(dir), fold(p));
  return rel === "" || !escapesDir(rel);
}

/**
 * Is `p` (canonicalized) inside the project root? An unresolvable path counts as inside (refused).
 * The project's env layers can name an explicit binary (BLENDER_BIN, JAVA_HOME); a binary planted
 * in the repo must never run from an unattended child (env-child's PATH rule, for every hit).
 */
export function insideRoot(p, root, fs = nodeFs) {
  const a = realHop(fs, p);
  if (!a) return true;
  return within(realHop(fs, root) ?? nodePath.resolve(root), a);
}

/**
 * { pkg, version, dir, entry, identity: { realpath, version, integrity } } or null.
 * `entry` is absolute; null when the package declares no matching bin, or when the bin leaves the
 * package dir (then `rejected` says so, and nothing may be launched from it).
 */
export function resolve(pkg, bin, { tree, fs = nodeFs } = {}) {
  if (!tree || !pkg) return null;
  const dir = pkgDir(tree, pkg);
  let pj;
  try {
    pj = readJson(fs, nodePath.join(dir, "package.json"));
  } catch {
    return null;
  }
  if (!pj || typeof pj.version !== "string") return null;
  const rel = binEntry(pj, bin);
  let entry = rel ? nodePath.resolve(dir, rel) : null;
  let realpath = entry;
  let rejected = null;
  if (entry && escapesDir(nodePath.relative(dir, entry))) rejected = "bin leaves the package dir";
  else if (entry) {
    // An entry that does not exist keeps its literal path in the identity.
    const r = realHop(fs, entry);
    if (r && !within(realHop(fs, dir) ?? dir, r)) rejected = "resolves outside the package dir";
    else if (r) realpath = r;
  }
  if (rejected) [entry, realpath] = [null, null];
  return {
    pkg,
    version: pj.version,
    dir,
    entry,
    identity: { realpath, version: pj.version, integrity: lockIntegrity(tree, pkg, { fs }) },
    ...(rejected ? { rejected } : {}),
  };
}

/** A stable string for an identity — what cache keys use. */
export const identityKey = (id) =>
  id ? `${id.realpath ?? ""}|${id.version ?? ""}|${id.integrity ?? ""}` : "";

// ---- the project-owned external tree (.playdreams/mcp-external) -------------------------------
// The project owns `.playdreams/mcp-external/` (context7, the editor bridge, figma-developer-mcp, unity-mcp-cli);
// harness updates never write it. `active.json` names the active tree, relative to that dir ("." =
// the dir itself); a tree that escapes the dir is refused and the default is used.
export const EXTERNAL_DIR = ".playdreams/mcp-external";
// The harness-owned tree the external packages used to live in. Read only as a labelled fallback
// while a project's migration is unfinished.
export const LEGACY_DIR = ".playdreams/mcp-servers";

/** The absolute active external tree for the project at `root`. Never throws. */
export function activeTree(root, { fs = nodeFs } = {}) {
  const base = nodePath.resolve(root, EXTERNAL_DIR);
  let tree = ".";
  try {
    const a = readJson(fs, nodePath.join(base, "active.json"));
    if (typeof a?.tree === "string" && a.tree) tree = a.tree;
  } catch {
    /* absent or unreadable: the base tree */
  }
  const abs = nodePath.resolve(base, tree);
  return escapesDir(nodePath.relative(base, abs)) ? base : abs;
}

/**
 * resolve() against the project's active external tree; `{ legacy: true }` falls back to the old
 * mcp-servers tree. The result carries `from`: "mcp-external" or "legacy". null when neither has it.
 */
export function resolveExternal(pkg, bin, { root, fs = nodeFs, legacy = false } = {}) {
  if (!root) return null;
  const hit = resolve(pkg, bin, { tree: activeTree(root, { fs }), fs });
  if (hit) return { ...hit, from: "mcp-external" };
  if (!legacy) return null;
  const old = resolve(pkg, bin, { tree: nodePath.resolve(root, LEGACY_DIR), fs });
  return old ? { ...old, from: "legacy" } : null;
}

/** The package behind a global shim (Windows: beside the .cmd; POSIX: up from the realpath). */
export function shimPackage(shim, pkg, fs = nodeFs) {
  const tries = [nodePath.join(nodePath.dirname(shim), "node_modules", ...String(pkg).split("/"))];
  try {
    let d = nodePath.dirname(realNative(fs, shim));
    for (let i = 0; i < 6; i++, d = nodePath.dirname(d)) tries.push(d);
  } catch {
    /* no realpath — only the sibling layout */
  }
  for (const dir of tries) {
    try {
      const pj = readJson(fs, nodePath.join(dir, "package.json"));
      if (pj?.name === pkg && typeof pj.version === "string") return { dir, pj };
    } catch {
      /* next layout */
    }
  }
  return null;
}

// resolveInstalled (an EXISTING install anywhere, every hop contained) lives in pkg-installed.mjs.
export { resolveInstalled } from "./pkg-installed.mjs";
