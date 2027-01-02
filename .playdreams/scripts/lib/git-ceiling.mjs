// GIT_CEILING_DIRECTORIES for the fs-only .git walkers: git never searches into a ceiling directory
// or above it, and a walker that reads .git files itself must stop at the same place, or it finds a
// checkout git would not (a test temp dir under the repo's .tmp/ would resolve to the harness).
import nodePath from "node:path";

const norm = (p, platform) => {
  const r = nodePath.resolve(p);
  return platform === "win32" ? r.toLowerCase() : r;
};

export function ceilings(env = process.env, platform = process.platform) {
  return String(env.GIT_CEILING_DIRECTORIES ?? "")
    .split(nodePath.delimiter)
    .filter(Boolean)
    .map((p) => norm(p, platform));
}

/** True when a walk that is about to step up into `dir` must stop there. */
export function isCeiling(dir, env = process.env, platform = process.platform) {
  const list = ceilings(env, platform);
  return list.length > 0 && list.includes(norm(dir, platform));
}
