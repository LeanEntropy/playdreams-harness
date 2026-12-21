// teardown-gitignore — keep research-derived assets out of commits by IGNORING them, not by
// blocking the commit. When a leak scan finds a byte-identical copy of reference-extracted material
// in the repo, its path is added to one managed block in the project's .gitignore:
//
//   # reference-teardown: research-only assets (auto) BEGIN — maintained by teardown-leak-guard.mjs
//   /Game/art/shadow.png
//   # reference-teardown: research-only assets (auto) END
//
// Idempotent (the block is the sorted union of its old and new paths), preserves the file's line
// endings, and never touches a line outside the block. Ignoring does NOT untrack: a path git already
// tracks keeps being committed until `git rm --cached -- <path>` — the caller says so, and never
// runs it itself.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const BEGIN =
  "# reference-teardown: research-only assets (auto) BEGIN — maintained by teardown-leak-guard.mjs";
export const END = "# reference-teardown: research-only assets (auto) END";

/** A repo-relative path as an anchored, literal gitignore pattern. */
export function ignorePattern(rel) {
  const p = String(rel).replaceAll("\\", "/").replace(/^\/+/, "");
  return `/${p.replace(/([*?[\]!#\\])/g, "\\$1").replace(/ $/, "\\ ")}`;
}

/** The new .gitignore text with `paths` in the managed block, or null when nothing changes. */
export function withIgnoredPaths(text, paths) {
  const src = String(text ?? "");
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.length ? src.split(/\r?\n/) : [];
  if (lines.length && lines.at(-1) === "") lines.pop();
  const b = lines.indexOf(BEGIN);
  const e = b >= 0 ? lines.indexOf(END, b) : -1;
  const had = b >= 0 && e > b ? lines.slice(b + 1, e).filter((l) => l.trim()) : [];
  const want = [...new Set([...had, ...paths.map(ignorePattern)])].sort();
  if (want.length === had.length && want.every((w, i) => w === had[i])) return null;
  const block = [BEGIN, ...want, END];
  const out =
    b >= 0 && e > b
      ? [...lines.slice(0, b), ...block, ...lines.slice(e + 1)]
      : [...lines, ...(lines.length && lines.at(-1) !== "" ? [""] : []), ...block];
  return `${out.join(eol)}${eol}`;
}

/** Add `paths` to `<root>/.gitignore`'s managed block. Returns the paths newly written (or []). */
export function ignoreResearchAssets(root, paths) {
  if (!paths.length) return [];
  const file = join(root, ".gitignore");
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const next = withIgnoredPaths(before, paths);
  if (next === null) return [];
  writeFileSync(file, next);
  return paths.filter((p) => !before.includes(ignorePattern(p)));
}

/**
 * The repo-relative paths the managed block ignores. Scans add these back: an ignored copy is still
 * in the game directory, and an engine export packs it whatever git thinks.
 */
export function ignoredResearchPaths(root) {
  let text = "";
  try {
    text = readFileSync(join(root, ".gitignore"), "utf8");
  } catch {
    return [];
  }
  const lines = text.split(/\r?\n/);
  const b = lines.indexOf(BEGIN);
  const e = b >= 0 ? lines.indexOf(END, b) : -1;
  if (b < 0 || e < b) return [];
  return lines
    .slice(b + 1, e)
    .filter((l) => l.startsWith("/"))
    .map((l) => l.slice(1).replace(/\\(.)/g, "$1"));
}
