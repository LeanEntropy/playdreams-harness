// Engine-aware, non-destructive apply of an extracted template tree into a
// project. Godot: plain file-level skip-existing over the whole tree. Unity:
// an asset and its `.meta` (GUID) are an ATOMIC pair — never copy one without
// the other — and a clash on a critical file (ProjectSettings, package
// manifest, scene, asmdef) FAILS LOUDLY rather than half-merging.

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

function walkFiles(absDir, baseRoot) {
  const out = [];
  if (!existsSync(absDir)) return out;
  for (const name of readdirSync(absDir)) {
    const abs = join(absDir, name);
    if (statSync(abs).isDirectory()) out.push(...walkFiles(abs, baseRoot));
    else out.push(relative(baseRoot, abs).replaceAll("\\", "/"));
  }
  return out;
}

// Files where a silent skip would corrupt or mislead a Unity project — clashing
// on these means the target is not a clean project, so we abort loudly.
export function isCriticalUnityPath(rel) {
  const r = rel.replaceAll("\\", "/");
  if (r === "Packages/manifest.json") return true;
  if (r.startsWith("ProjectSettings/")) return true;
  if (/\.unity$/i.test(r)) return true;
  if (/\.asmdef$/i.test(r)) return true;
  return false;
}

function copyOne(srcRoot, destRoot, rel, dryRun) {
  if (dryRun) return;
  const target = join(destRoot, rel);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(srcRoot, rel), target);
}

function applyGodot(rels, srcRoot, destRoot, dryRun) {
  const copied = [];
  const skipped = [];
  for (const rel of rels) {
    if (existsSync(join(destRoot, rel))) {
      skipped.push(rel);
      continue;
    }
    copyOne(srcRoot, destRoot, rel, dryRun);
    copied.push(rel);
  }
  return { copied, skipped };
}

function applyUnity(rels, srcRoot, destRoot, dryRun) {
  // Critical clashes abort the whole apply BEFORE writing anything.
  const conflicts = rels.filter(
    (rel) => isCriticalUnityPath(rel) && existsSync(join(destRoot, rel)),
  );
  if (conflicts.length) {
    throw new Error(
      `Unity apply conflict: refusing to overwrite existing critical file(s): ${conflicts.join(", ")}. ` +
        `Apply into a clean project, or merge these by hand.`,
    );
  }
  // Group each asset with its sibling `.meta` so the pair moves atomically.
  const units = new Map();
  for (const rel of rels) {
    const key = rel.toLowerCase().endsWith(".meta") ? rel.slice(0, -5) : rel;
    if (!units.has(key)) units.set(key, []);
    units.get(key).push(rel);
  }
  const copied = [];
  const skipped = [];
  for (const members of units.values()) {
    const anyExists = members.some((rel) => existsSync(join(destRoot, rel)));
    if (anyExists) {
      skipped.push(...members); // preserve the user's pair; never orphan a .meta
      continue;
    }
    for (const rel of members) {
      copyOne(srcRoot, destRoot, rel, dryRun);
      copied.push(rel);
    }
  }
  return { copied, skipped };
}

// Apply an extracted template tree at srcRoot into destRoot. engine ∈ {godot, unity}.
// Returns { copied, skipped } (relative posix paths). Throws on a Unity critical clash.
export function applyTree({ srcRoot, destRoot, engine = "godot", dryRun = false }) {
  const rels = walkFiles(srcRoot, srcRoot);
  return engine === "unity"
    ? applyUnity(rels, srcRoot, destRoot, dryRun)
    : applyGodot(rels, srcRoot, destRoot, dryRun);
}
