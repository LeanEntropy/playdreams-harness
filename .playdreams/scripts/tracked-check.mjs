import "./lib/script-run.mjs";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "./lib/env-child.mjs";

// Did a relocation silently UNTRACK the files? Decidable from `git ls-files`, so it is a check and
// not a reminder (doctrine Non-negotiable #8). Forty tracked art files — an approved icon master
// among them — became untracked when moved into a gitignored art/ root: git recorded deletions and
// the files survived only as untracked working-copy residue, one disk failure from gone. `git mv`
// preserves the index entry regardless of .gitignore; a plain move does not. Run this on the
// DESTINATION right after any move (and always after a move into a gitignored tree).

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_DIRS = new Set([".git", "node_modules"]);

// Pure verdict: which on-disk files under the checked paths are absent from the tracked set.
export function untrackedVerdict(diskFiles, trackedFiles) {
  const tracked = new Set(trackedFiles.map((p) => p.replace(/\\/g, "/")));
  const checked = diskFiles.map((p) => p.replace(/\\/g, "/"));
  const untracked = checked.filter((p) => !tracked.has(p));
  return {
    ok: untracked.length === 0,
    checked: checked.length,
    untracked,
    reason: untracked.length
      ? `${untracked.length} of ${checked.length} file(s) exist on disk but are NOT tracked — a move that dropped the index entry (use git mv), or a gitignored destination`
      : `all ${checked.length} file(s) still tracked`,
  };
}

export function listFiles(target, root = REPO_ROOT) {
  const abs = path.resolve(root, target);
  const st = statSync(abs);
  if (!st.isDirectory()) return [path.relative(root, abs).replace(/\\/g, "/")];
  const out = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...listFiles(path.join(abs, entry.name), root));
    } else if (entry.isFile()) {
      out.push(path.relative(root, path.join(abs, entry.name)).replace(/\\/g, "/"));
    }
  }
  return out;
}

export function gitTrackedFiles(cwd = REPO_ROOT) {
  // execFileSync, never a shell pipe — a truncated list here is a false PASS.
  const out = execFileSync("git", ["ls-files"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split(/\r?\n/).filter(Boolean);
}

// CLI: node tracked-check.mjs <path> [<path> ...] — prints JSON, exit 1 if anything is untracked.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const targets = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (targets.length === 0) {
    console.error("usage: node tracked-check.mjs <moved-path> [<moved-path> ...]");
    process.exit(1);
  }
  const files = targets.flatMap((t) => listFiles(t));
  const verdict = untrackedVerdict(files, gitTrackedFiles());
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(verdict.ok ? 0 : 1);
}
