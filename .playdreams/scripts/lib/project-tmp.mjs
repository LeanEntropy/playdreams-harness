// Project-local temp and cache dirs. PlayDreams never writes project data to OS temp or the home
// dir: transient scratch goes under <root>/.playdreams/var/tmp, regenerable or harvested-later data
// under <root>/.playdreams/var/cache. Enforced by no-out-of-project-storage.test.mjs.
//
// Each root carries its own `.gitignore` of `*`, so a project whose .gitignore predates these
// rules still never shows them in `git status` (a Codex containment diff reads porcelain output).
// The default root is HARNESS_ROOT, never process.cwd() (paths.mjs says why).
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { CACHE_DIR, HARNESS_ROOT, TMP_DIR } from "../paths.mjs";
import { escapesDir } from "./win-cmd.mjs";

function ensureIgnoredDir(dir) {
  mkdirSync(dir, { recursive: true });
  const gi = join(dir, ".gitignore");
  if (!existsSync(gi)) writeFileSync(gi, "*\n");
  return dir;
}

const isInside = (root, p) => {
  const rel = relative(resolve(root), resolve(p));
  return !!rel && !escapesDir(rel);
};

/** Absolute <root>/.playdreams/var/tmp (or an in-project PLAYDREAMS_TMP_DIR), created. */
export function projectTmpRoot(root = HARNESS_ROOT) {
  const override = process.env.PLAYDREAMS_TMP_DIR;
  const dir = override && isInside(root, override) ? resolve(override) : resolve(root, TMP_DIR);
  return ensureIgnoredDir(dir);
}

/** A fresh `mkdtemp` dir under the project tmp root: the drop-in for an OS-temp mkdtemp. */
export function makeProjectTempDir(prefix = "pd-", { root } = {}) {
  return mkdtempSync(join(projectTmpRoot(root), prefix));
}

/** A file path under the project tmp root. Nothing is written. */
export function projectTempFile(name, { root } = {}) {
  return join(projectTmpRoot(root), name);
}

/** <root>/.playdreams/var/cache/<name>, created (the cache root self-ignoring). */
export function projectCacheDir(name, { root = HARNESS_ROOT } = {}) {
  const dir = join(ensureIgnoredDir(resolve(root, CACHE_DIR)), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
