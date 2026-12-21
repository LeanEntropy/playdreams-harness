// The ONE exclusion policy of the art scan and the Gallery (spec 2026-11-21 §3-4). Discovery
// (art-registry-scan.mjs via isExcludedDir) and every read-time classification (classifyLocation)
// ask the same function, so what the scan skips is exactly what the Gallery hides.
//
//   MANDATORY     never entered and not editable: `.git` and test-runner output (Playwright traces
//                 and reports, `test-results/`, the Vite cache) at any depth; the root-only folders that
//                 hold other checkouts or harness internals; and the whole `.playdreams/` tree
//                 except the studio store (the allow-list in art-registry-media.mjs).
//   DEFAULT_IGNORED  the editable "Ignored folders" list a project starts with: caches, engine
//                 imports, build/export output, coverage and test fixtures.
//   An entry is a project-relative folder path. A bare name (no "/") matches that folder at any
//   depth (`node_modules`); a path (`Game/exports`) matches that folder and everything under it.
//
//   ignoredFoldersOf(cfg) -> { folders, custom }  the list in config.json `artStudio.ignoredFolders`
//     (custom: true) or DEFAULT_IGNORED, plus legacy `artStudio.excludeDirs` paths
//   normalizeFolder(raw) -> entry | null   trims slashes; refuses absolute, `..`, empty, `.git`,
//     and anything under `.playdreams/` (the studio store's visibility is not a user setting)
//   exclusionPolicy(cfg) -> { names: Set, paths: string[], hash }   hash: the scan's policy version
//   excludedByPolicy(rel, policy) -> boolean   any FOLDER of `rel` (not its last segment) matches
import { createHash } from "node:crypto";

// Test and tooling output is never art, whatever the project's own list says (screencast frames
// under test-results/ flooded the Gallery as "page@<hash>.jpeg" tiles, most already deleted).
export const MANDATORY_ANY_DEPTH = [
  ".git",
  "test-results",
  "playwright-report",
  "blob-report",
  ".vite",
];
// A folder whose name starts with one of these, at any depth (`.playwright-artifacts-0`).
export const MANDATORY_NAME_PREFIXES = [".playwright"];
export const MANDATORY_ROOTS = [".worktrees", ".claude", "_bmad", "harness-dev", ".tmp"];
export const DEFAULT_IGNORED = [
  "node_modules",
  ".godot",
  ".import",
  "Library",
  "Temp",
  "Logs",
  "obj",
  "dist",
  "screenshots",
  "__fixtures__",
  "fixtures",
  "__tests__",
  "test",
  "tests",
  ".gradle",
  "intermediates",
  "coverage",
];
const MAX_ENTRIES = 200;

export function normalizeFolder(raw) {
  if (typeof raw !== "string") return null;
  const d = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .replace(/\/{2,}/g, "/");
  if (!d || d === "." || d.startsWith("/") || /^[a-zA-Z]:/.test(d) || d.length > 240) return null;
  const segs = d.split("/");
  if (segs.some((s) => s === ".." || s === "." || s === "")) return null;
  if (segs.length === 1 && MANDATORY_ANY_DEPTH.includes(d)) return null; // already mandatory
  if (segs.length === 1 && MANDATORY_NAME_PREFIXES.some((p) => d.startsWith(p))) return null;
  if (segs[0] === ".playdreams") return null; // harness-owned: the allow-list decides it
  return d;
}

const uniq = (list) => [...new Set(list.map(normalizeFolder).filter(Boolean))];

export function ignoredFoldersOf(cfg) {
  const own = cfg?.artStudio?.ignoredFolders;
  const custom = Array.isArray(own);
  const legacy = Array.isArray(cfg?.artStudio?.excludeDirs) ? cfg.artStudio.excludeDirs : [];
  const folders = uniq([...(custom ? own : DEFAULT_IGNORED), ...legacy]).slice(0, MAX_ENTRIES);
  return { folders, custom };
}

export function exclusionPolicy(cfg) {
  const { folders } = ignoredFoldersOf(cfg);
  const names = new Set([...MANDATORY_ANY_DEPTH, ...folders.filter((f) => !f.includes("/"))]);
  const paths = [...MANDATORY_ROOTS, ...folders.filter((f) => f.includes("/"))].sort();
  const hash = createHash("sha256")
    .update(JSON.stringify([[...names].sort(), paths, MANDATORY_NAME_PREFIXES]))
    .digest("hex")
    .slice(0, 16);
  return { names, paths, hash };
}

export const DEFAULT_POLICY = exclusionPolicy(null);

export function excludedByPolicy(rel, policy = DEFAULT_POLICY) {
  const segs = String(rel).replace(/\\/g, "/").replace(/^\.\//, "").split("/");
  const dirs = segs.slice(0, -1);
  if (dirs.some((s) => policy.names.has(s))) return true;
  if (dirs.some((s) => MANDATORY_NAME_PREFIXES.some((p) => s.startsWith(p)))) return true;
  const r = segs.join("/");
  return policy.paths.some((p) => r.startsWith(`${p}/`));
}
