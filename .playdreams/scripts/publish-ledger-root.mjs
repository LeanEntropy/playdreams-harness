// Where Dani's publish ledger + snapshots live (I044): the HARNESS (repo) root, always. store-deploy
// is run with `--project Game` in a gameDir layout, and using that path as the ledger root scattered
// the audit trail into Game/.playdreams/var/dani — a harness file inside the self-contained game dir,
// and a second ledger nobody reads. The repo root is the nearest ancestor (or the project itself)
// carrying .playdreams/config.json — but ONLY when that harness claims the project: the project IS
// the harness root, or lies inside the harness's declared gameDir. Any other directory that merely
// sits beneath some harness (a temp dir under a checkout, an unrelated nested repo) keeps its own
// root; the boundary is the one the harness itself declares, never wherever the filesystem climbs.
// Paths are CANONICAL (realpath): a --project junction/symlink to a declared Game/ dir climbs the
// real tree, never the link's lexical parents. A path that does not exist stays lexical.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { gameDirRel, readConfig } from "./game-dir.mjs";

function canonicalPath(p, realFn = realpathSync.native) {
  const abs = path.resolve(p);
  try {
    return realFn(abs);
  } catch {
    return abs;
  }
}

function claims(harness, project, readFileFn, realFn) {
  if (path.relative(harness, project) === "") return true;
  const rel = gameDirRel(readConfig(harness, readFileFn));
  if (rel === ".") return false; // the game IS the harness root; a subdir is not the game
  const inGame = path.relative(canonicalPath(path.resolve(harness, rel), realFn), project);
  const outside = inGame === ".." || inGame.startsWith(`..${path.sep}`) || path.isAbsolute(inGame);
  return !outside;
}

export function ledgerRootFor(
  project,
  existsFn = existsSync,
  readFileFn = readFileSync,
  realFn = realpathSync.native,
) {
  const start = canonicalPath(project, realFn);
  let dir = start;
  for (;;) {
    if (existsFn(path.join(dir, ".playdreams", "config.json")))
      return claims(dir, start, readFileFn, realFn) ? dir : start;
    const up = path.dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}
