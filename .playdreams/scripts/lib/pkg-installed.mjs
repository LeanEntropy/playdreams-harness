// pkg-installed — `resolveInstalled`: an EXISTING install of a tool, wherever the harness can see
// one, with every launch hop canonicalised (realpath) and contained (escapesDir):
//   mcp-external  the active project-owned tree         package dir inside the tree, entry inside it
//   legacy        the old .playdreams/mcp-servers copy  same
//   global        an npm install reached through PATH   the shim, the shim's TARGET, the package dir
//                                                        and the entry outside the project; the entry
//                                                        inside the package dir
//   path          an OPAQUE command on PATH (not an npm shim: a Volta/pnpm/user script) outside the
//                 project — the user's own PATH tool, trusted as their shell would trust it. Its
//                 contents are never parsed. This is the stated trust boundary.
// An npm shim is followed to what it actually runs: a symlink (POSIX npm) to its realpath, an npm
// cmd-shim (`.cmd` with "%dp0%\…", `.ps1`/sh with "$basedir/…") to the file it names. A target in the
// project, or a package/entry that fails a hop, is REJECTED — never retried through its shim.
// The project's own node_modules (root or game dir) are NOT a source: they are repo-controlled, and
// the harness never runs a tool binary that lives inside the project outside its own trees (fail
// closed). The accepted cost: a tool installed only there gets its own copy in mcp-external.
// File reads only: no spawn, no network.
import nodeFs from "node:fs";
import nodePath from "node:path";
import {
  activeTree,
  binEntry,
  insideRoot,
  LEGACY_DIR,
  realHop,
  resolve,
  within,
} from "./local-pkg.mjs";
import { resolvePosixCommand, resolveWinCommand } from "./win-cmd.mjs";

const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};

// A local hit: the package dir inside its tree, the entry inside the package dir (both canonical).
function localHit(pkg, bin, tree, from, fs) {
  const hit = resolve(pkg, bin, { tree, fs });
  if (!hit) return {};
  if (hit.rejected) return { reject: `${from} entry (${hit.rejected})` };
  const t = realHop(fs, tree);
  const dir = realHop(fs, hit.dir);
  if (!t || !dir || !within(t, dir)) return { reject: `${from} package dir (outside its tree)` };
  const entry = hit.entry && realHop(fs, hit.entry);
  if (!entry) return { reject: `${from} entry (missing or unresolvable)` };
  return { hit: { ...hit, dir, entry, from } };
}

// npm's cmd-shim forms. Windows .cmd: "%dp0%\<rel>" (or %~dp0%); .ps1 and the POSIX sh shim:
// "$basedir/<rel>". The node binary the shim may prefer (%dp0%\node.exe, $basedir/node) is skipped.
const SHIM_REFS = [/"%~?dp0%?\\([^"]+)"/gi, /"\$basedir\/([^"]+)"/g];
const NODE = /(^|[\\/])node(\.exe)?$/i;

/**
 * What an npm shim runs: { kind: "npm", target } (a symlink's realpath, or the file a cmd-shim
 * names, resolved against the shim's dir), or { kind: "opaque" } for anything else.
 */
export function shimTarget(shim, fs = nodeFs) {
  try {
    if (fs.lstatSync(shim).isSymbolicLink()) return { kind: "npm", target: realHop(fs, shim) };
  } catch {
    return { kind: "opaque" };
  }
  let text = "";
  try {
    text = fs.readFileSync(shim, "utf8").slice(0, 64 * 1024);
  } catch {
    return { kind: "opaque" };
  }
  const refs = SHIM_REFS.flatMap((re) => [...text.matchAll(re)].map((m) => m[1])).filter(
    (r) => !NODE.test(r),
  );
  if (!refs.length) return { kind: "opaque" };
  const rel = refs.at(-1).replaceAll("\\", "/");
  return { kind: "npm", target: nodePath.resolve(nodePath.dirname(shim), ...rel.split("/")) };
}

// The package that owns `file`: the nearest ancestor package.json named `pkg` (a few levels up).
function ownerOf(file, pkg, fs) {
  let d = nodePath.dirname(file);
  for (let i = 0; i < 8; i++, d = nodePath.dirname(d)) {
    const pj = readJson(fs, nodePath.join(d, "package.json"));
    if (pj?.name === pkg && typeof pj.version === "string") return { dir: d, pj };
    if (nodePath.dirname(d) === d) break;
  }
  return null;
}

// The integrity npm recorded for a global install, from the prefix's hidden lockfile
// (<node_modules>/.package-lock.json) — a read, never a fetch. null when npm left none.
function globalIntegrity(dir, pkg, version, fs) {
  const nm = String(pkg)
    .split("/")
    .reduce((d) => nodePath.dirname(d), dir);
  const e = readJson(fs, nodePath.join(nm, ".package-lock.json"))?.packages?.[
    `node_modules/${pkg}`
  ];
  return e?.version === version && typeof e.integrity === "string" ? e.integrity : null;
}

function globalHit(pkg, bin, { root, env, fs }) {
  const which = process.platform === "win32" ? resolveWinCommand : resolvePosixCommand;
  const found = which(bin ?? pkg, { env, fs, cwd: root });
  if (!found) return {};
  const shim = realHop(fs, found);
  if (!shim || insideRoot(shim, root, fs)) return { reject: "global shim (inside the project)" };
  const t = shimTarget(found, fs);
  if (t.kind === "opaque") return { hit: { pkg, version: null, from: "path", command: found } };
  const target = t.target && realHop(fs, t.target);
  if (!target) return { reject: "global shim target (missing or unresolvable)" };
  if (insideRoot(target, root, fs)) return { reject: "global shim target (inside the project)" };
  const owner = ownerOf(target, pkg, fs);
  if (!owner) return { reject: `global shim target (not part of ${pkg})` };
  const dir = realHop(fs, owner.dir);
  if (!dir || insideRoot(dir, root, fs))
    return { reject: "global package dir (inside the project)" };
  const rel = binEntry(owner.pj, bin);
  const entry = rel ? realHop(fs, nodePath.resolve(owner.dir, rel)) : null;
  if (!entry || !within(dir, entry) || insideRoot(entry, root, fs))
    return { reject: "global entry (missing, outside its package dir or inside the project)" };
  const version = owner.pj.version;
  const identity = {
    realpath: entry,
    version,
    integrity: globalIntegrity(owner.dir, pkg, version, fs),
  };
  return { hit: { pkg, version, dir, entry, identity, from: "global" } };
}

/** Only the global / PATH sources (the migration asks whether a tool is satisfied outside its trees). */
export function resolveOutside(pkg, bin, { root, env = process.env, fs = nodeFs } = {}) {
  const r = globalHit(pkg, bin, { root, env, fs });
  return { hit: r.hit ?? null, rejected: r.reject ? [`rejected: ${r.reject}`] : [] };
}

/**
 * An existing install of `pkg`; the first hit wins (order above). → { hit, rejected }: `hit.entry`
 * is the validated realpath to run with `process.execPath` (a `path` hit carries `command`, version
 * null). A rejected hop leaves a `rejected: <hop>` note; `hit` null with notes means REJECTED (never
 * launch it any other way), with no notes ABSENT.
 */
export function resolveInstalled(pkg, bin, { root, env = process.env, fs = nodeFs } = {}) {
  const rejected = [];
  if (!root || !pkg) return { hit: null, rejected };
  const steps = [
    () => localHit(pkg, bin, activeTree(root, { fs }), "mcp-external", fs),
    () => localHit(pkg, bin, nodePath.resolve(root, LEGACY_DIR), "legacy", fs),
    () => globalHit(pkg, bin, { root, env, fs }),
  ];
  for (const step of steps) {
    const r = step();
    if (r.hit) return { hit: r.hit, rejected };
    if (r.reject) rejected.push(`rejected: ${r.reject}`);
  }
  return { hit: null, rejected };
}
