// source-fingerprint — the build fingerprint: CURRENT BYTES, not the git index. Split out of
// reference-route.mjs (300-line cap). reference-route.mjs imports and re-exports these so its
// importers (verify-feature-gate.mjs and its test) are unchanged.
//
// The previous fingerprint hashed `git ls-files -s`, so a tracked file modified but not staged
// left every record valid, and untracked production output — captures, generated art, result
// JSON — could change without invalidating anything. It hashed a promise about the tree rather
// than the tree.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { adapterFor, routeRootsFor, skipDirRe } from "./reference-engine-adapter.mjs";

// The default directories a bare enumeration skips. The engine-aware callers pass a broader
// per-engine RegExp (skipDirRe from the engine adapter); this is the fallback when none is given.
const DEFAULT_SKIP = /^(\.git|node_modules|\.godot|\.import|results|var)$/;

export function hashFile(p) {
  try {
    return statSync(p).isFile()
      ? createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16)
      : null;
  } catch {
    return null;
  }
}

export function enumerateFiles(root, rel, skip = DEFAULT_SKIP) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) {
        if (!skip.test(e.name)) walk(join(dir, e.name));
      } else out.push(join(dir, e.name));
    }
  };
  const start = join(root, rel);
  if (!existsSync(start)) return out;
  if (statSync(start).isFile()) return [start];
  walk(start);
  return out;
}

/** Hash the current bytes of every file under the declared build roots. */
export function buildFingerprint(root, roots, { skip = DEFAULT_SKIP } = {}) {
  const h = createHash("sha256");
  let n = 0;
  for (const r of roots)
    for (const f of enumerateFiles(root, r, skip)) {
      h.update(relative(root, f).replaceAll("\\", "/"));
      h.update(hashFile(f) ?? "missing");
      n += 1;
    }
  return n
    ? { fingerprint: h.digest("hex").slice(0, 16), files: n }
    : { fingerprint: null, files: 0 };
}

// THE ENGINE-AWARE SOURCE REVISION (D8). The fingerprint of the game's SOURCE and CONFIG inputs
// under its own game dir, skipping that engine's caches, build output and captures. Changes on any
// source edit, any build-config change (index.html, vite.config, a lockfile, a committed asset), and
// nothing else. An unknown engine is REFUSED through `adapterFor`, never fingerprinted against a
// guessed skip set.
export function sourceRevision({ root = ".", engine, gameDir = "." } = {}) {
  const adapter = adapterFor(engine); // throws EngineUnknownError on an unknown/absent engine
  const { buildManifest } = routeRootsFor({ engine, gameDir });
  const fp = buildFingerprint(root, buildManifest, { skip: skipDirRe(adapter) });
  return { revision: fp.fingerprint, files: fp.files, manifest: buildManifest };
}
