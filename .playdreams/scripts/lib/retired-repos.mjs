// Harness repo URLs that are RETIRED as an update source for a DEV-distribution install. The dev
// repo was renamed and its old name now belongs to the public distribution, so a dev install that
// still carries the old URL (stamped in update-source.json or recorded in harness-version.json) must
// not follow it, nor send it a token. A public install (distribution "public") owns that URL: for it
// nothing here is retired. A narrow named list, never a general alias: a retired URL reads as "not
// set" and the caller falls back to the current stamp or default.
export const RETIRED_HARNESS_REPOS = Object.freeze([
  "https://github.com/playdreams-org/playdreams-harness.git",
]);

const key = (url) => {
  const m = /github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url ?? "").trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
};
const RETIRED = new Set(RETIRED_HARNESS_REPOS.map(key));

/** True when `url` (https or ssh, with or without .git) names a retired harness repo for an install
 * of `opts.distribution`. Only a "public" install is exempt; dev, legacy or unknown stay retired. */
export function isRetiredRepo(url, opts) {
  if (opts?.distribution === "public") return false;
  const k = key(url);
  return k !== null && RETIRED.has(k);
}
