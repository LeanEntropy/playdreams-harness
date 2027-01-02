// economy-kb-taxonomy — the genre ids economy-kb validates genre-map keys against, and the id
// helpers (re-exported by economy-kb.mjs). The ids ship as .playdreams/genre-ids.json (exported from
// pd-gdk at publish); a newer pd-gdk catalogue cache with a different version wins over it. The
// former local GDK server's `{categories}` taxonomy shape is still accepted by every helper.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TAXONOMY_PATH = join(HERE, "..", "genre-ids.json");
const PROJECT_ROOT = join(HERE, "..", "..");
const CACHE_REL = [".playdreams", ".cache", "pd-gdk", "catalogue.json"];

const readJson = (p, fsLike) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// True when `path` addresses a real node in the taxonomy. The `{ids}` shape: membership. The old
// `{categories}` shape: a category (`casual`), a category/subcategory (`casual/puzzle`) OR a flat
// category/genre (`casino/slots`), or a category/subcategory/genre (`casual/puzzle/match-3`).
// "default" is always legal (the genre-map fallback key).
export function taxonomyHasPath(taxonomy, path) {
  if (path === "default") return true;
  if (Array.isArray(taxonomy?.ids)) return taxonomy.ids.includes(String(path));
  const parts = String(path).split("/");
  const cat = taxonomy?.categories?.[parts[0]];
  if (!cat) return false;
  if (parts.length === 1) return true;
  if (parts.length === 2) return Boolean(cat.subcategories?.[parts[1]] || cat.genres?.[parts[1]]);
  if (parts.length === 3) return Boolean(cat.subcategories?.[parts[1]]?.genres?.[parts[2]]);
  return false;
}

// Every addressable taxonomy id (the `{ids}` list itself, or category, category/sub,
// category/genre, category/sub/genre from the old shape).
export function taxonomyIds(taxonomy) {
  if (Array.isArray(taxonomy?.ids)) return [...taxonomy.ids];
  const ids = [];
  for (const [c, cat] of Object.entries(taxonomy?.categories ?? {})) {
    ids.push(c, ...Object.keys(cat.genres ?? {}).map((g) => `${c}/${g}`));
    for (const [s, sub] of Object.entries(cat.subcategories ?? {}))
      ids.push(`${c}/${s}`, ...Object.keys(sub.genres ?? {}).map((g) => `${c}/${s}/${g}`));
  }
  return ids;
}
const editDistance = (a, b) => {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
};
// Resolve a genre to a taxonomy id: ok -> { id, family } (parent prefix; a category is its own
// family); a miss -> the `limit` nearest ids (substring hit first, then last-segment edit distance).
export function resolveTaxonomyId(input, taxonomy, limit = 5) {
  const id = String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "");
  if (id && id !== "default" && taxonomyHasPath(taxonomy, id)) {
    const cut = id.lastIndexOf("/");
    return { ok: true, id, family: cut > 0 ? id.slice(0, cut) : id };
  }
  const last = id.split("/").pop();
  const score = (t) => (last && t.includes(last) ? 0 : 1 + editDistance(last, t.split("/").pop()));
  const suggestions = taxonomyIds(taxonomy)
    .map((t) => [score(t), t])
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))
    .slice(0, limit)
    .map(([, t]) => t);
  return { ok: false, id, suggestions };
}

/**
 * The genre ids, or null when absent/unreadable. For the shipped file (the default path, or any
 * path when `root` is passed) the pd-gdk catalogue cache under `root` wins when its contentVersion
 * differs and it was fetched after the shipped file was written; the `{ids}` result carries
 * `source: "cache" | "shipped"`. An explicit fixture path with no `root` is read as it is.
 */
export function loadTaxonomy(path = TAXONOMY_PATH, fsLike = nodeFs, { root } = {}) {
  const shipped = readJson(path, fsLike);
  const labelled = Array.isArray(shipped?.ids) ? { ...shipped, source: "shipped" } : shipped;
  if (path !== TAXONOMY_PATH && root === undefined) return labelled;
  const cache = readJson(join(root ?? PROJECT_ROOT, ...CACHE_REL), fsLike);
  if (!Array.isArray(cache?.ids) || typeof cache.contentVersion !== "string") return labelled;
  if (shipped && cache.contentVersion === shipped.contentVersion) return labelled;
  let shippedAt = 0;
  try {
    shippedAt = fsLike.statSync(path).mtimeMs;
  } catch {
    shippedAt = 0;
  }
  if (!(Date.parse(cache.fetchedAt) > shippedAt)) return labelled;
  return { contentVersion: cache.contentVersion, ids: cache.ids, source: "cache" };
}

/** One line naming where the ids came from (for a CLI verdict). */
export const taxonomySource = (t) =>
  !t
    ? "none"
    : t.source === "cache"
      ? `pd-gdk catalogue cache ${t.contentVersion}`
      : t.source === "shipped"
        ? `shipped genre-ids.json ${t.contentVersion ?? "(no version)"}`
        : "taxonomy file";
