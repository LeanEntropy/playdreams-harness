// Which release belongs to this edition of the harness, the one for Codex. Its versions have tags of
// their own (codex-v1.225.0-codex.1), and its tree has a mark: "distribution": "codex-dev" or "codex-public", in
// .playdreams/update-source.json. The same repository also has versions of another edition, with higher
// numbers, so a version number alone says nothing. The updater, the installer, the engine switch, the
// merge bases and the update notice all ask here.
import nodeFs from "node:fs";
import { join } from "node:path";

/** From the developers' repository, and from the public one. */
export const DISTRIBUTIONS = ["codex-dev", "codex-public"];
export const isOurs = (mark) => DISTRIBUTIONS.includes(mark);
export const TAG_PREFIX = "codex-v";
export const tagOf = (version) => `${TAG_PREFIX}${version}`;

// The harness version it is built from, then the Codex number: 1.225.0-codex.1. Semver would call that a
// pre-release of 1.225.0, so every comparison of harness versions goes through here.
const N = "(0|[1-9]\\d*)";
const VERSION = new RegExp(`^${N}\\.${N}\\.${N}(?:-codex\\.([1-9]\\d*))?$`);

/** "1.225.0-codex.1" → [1, 225, 0, 1]; without a Codex number it ends with 0. null: not a version. */
export const partsOf = (version) =>
  VERSION.exec(String(version ?? ""))
    ?.slice(1)
    .map((n) => Number(n ?? 0)) ?? null;

/** Negative, 0 or positive: the harness version first, then the Codex number. What is no version is lowest. */
export function byVersion(a, b) {
  const [x, y] = [partsOf(a), partsOf(b)];
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  const at = x.findIndex((n, i) => n !== y[i]);
  return at < 0 ? 0 : x[at] - y[at];
}

/** The versions in the output of `git ls-remote --tags` or in GitHub's list of tags, oldest first. */
export function versionsIn(text) {
  const names = String(text).matchAll(/refs\/tags\/codex-v([\d.]+(?:-codex\.\d+)?)(?=["\s]|$)/g);
  return [...new Set(Array.from(names, (m) => m[1]).filter(partsOf))].sort(byVersion);
}

/** The mark of the tree at `root`; null when it has none that can be read. */
export function markOf(root, fsLike = nodeFs) {
  try {
    const text = fsLike.readFileSync(join(root, ".playdreams/update-source.json"), "utf8");
    const { distribution } = JSON.parse(text);
    return typeof distribution === "string" && distribution ? distribution : null;
  } catch {
    return null;
  }
}

/**
 * Why nothing may be installed from `source` into `project`, or null. Both must be this edition; a
 * folder without a harness is a new project. Two trees without any mark are not judged: every release
 * and every install has one.
 */
export function wrongEdition(source, project, fsLike = nodeFs) {
  const from = markOf(source, fsLike);
  const to = markOf(project, fsLike);
  if (from === null && to === null) return null;
  if (!isOurs(from))
    return `${source} is not the PlayDreams harness for Codex (its mark is "${from ?? "missing"}"). Nothing was changed. The releases for Codex have tags that start with ${TAG_PREFIX}.`;
  if (isOurs(to)) return null;
  if (!fsLike.existsSync(join(project, ".playdreams/template-manifest.json"))) return null;
  return `this project has another edition of the PlayDreams harness (its mark is "${to ?? "missing"}"). Nothing was changed. Install the harness for Codex into a new folder instead.`;
}
