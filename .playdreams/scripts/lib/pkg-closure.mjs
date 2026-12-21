// pkg-closure — does an installed package's FIRST level of dependencies resolve? Each name in the
// package's `dependencies` (plus `extra`: names the tool needs but does not declare) must have a
// `node_modules/<dep>/package.json` that Node's own lookup reaches: under the package dir, then
// under each parent's node_modules up to `stopAt` (the tree root, or the global node_modules dir).
// That accepts a nested closure and a hoisted tree alike. One level only — that is what failed on a
// real box (whole dependency dirs gone, the package itself intact). File reads only, no spawn: it
// may run on the SessionStart path. Reads: one package.json, then one existence check per
// dependency and lookup level, stopping at the first hit.
import nodeFs from "node:fs";
import nodePath from "node:path";

const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const same = (a, b) => fold(nodePath.resolve(a)) === fold(nodePath.resolve(b));

/**
 * The node_modules dirs Node searches from `pkgDir`, nearest first, ending at `stopAt`'s own
 * (`stopAt` itself when it IS a node_modules dir, else `<stopAt>/node_modules`). A `pkgDir` outside
 * `stopAt` searches only its own node_modules (bounded, never the whole disk).
 */
export function lookupDirs(pkgDir, stopAt) {
  const last = stopAt
    ? nodePath.basename(stopAt) === "node_modules"
      ? nodePath.resolve(stopAt)
      : nodePath.join(nodePath.resolve(stopAt), "node_modules")
    : null;
  const dirs = [];
  let p = nodePath.resolve(pkgDir);
  for (let i = 0; i < 64; i++) {
    if (nodePath.basename(p) !== "node_modules") {
      const nm = nodePath.join(p, "node_modules");
      dirs.push(nm);
      if (!last || same(nm, last)) return dirs;
    }
    const up = nodePath.dirname(p);
    if (up === p) break;
    p = up;
  }
  // Walked past the root without meeting stopAt: pkgDir is outside it — its own dir only.
  return dirs.slice(0, 1);
}

/**
 * The declared dependency names of the package at `pkgDir` that do not resolve, sorted.
 * `extra`: more names to require (an array, or an object whose keys are names).
 * Throws when the package's own package.json cannot be read (the caller decides what that means).
 */
export function missingDeps(pkgDir, { stopAt, extra, fs = nodeFs } = {}) {
  const pj = JSON.parse(
    fs.readFileSync(nodePath.join(pkgDir, "package.json"), "utf8").replace(/^﻿/, ""),
  );
  const names = new Set(Object.keys(pj?.dependencies ?? {}));
  for (const n of Array.isArray(extra) ? extra : Object.keys(extra ?? {})) names.add(n);
  const dirs = lookupDirs(pkgDir, stopAt);
  const missing = [];
  for (const dep of names) {
    const parts = dep.split("/");
    if (!dirs.some((nm) => fs.existsSync(nodePath.join(nm, ...parts, "package.json"))))
      missing.push(dep);
  }
  return missing.sort();
}
