// Gallery categories (plan 2026-11-20 §4): All, In Game, Marketing, In Progress. Pure. Categories are
// not exclusive: one asset can be in the game AND in progress; "all" is implicit (every asset).
//   In Game     the build scope's verdict (art-build-scope.mjs `inGame`), passed in as `scope`.
//   Marketing   under a marketing directory and NOT under the game directory.
//   In Progress the caller's pending set (worktree work versions, branch-only versions).
//   Starred     the artist's stars (art-stars.mjs), an overlay applied by the gallery query.
//   No source   registered art with no recorded source (art-source.mjs), applied by the query.
//   Agent output untracked + no source + not starred (art-gallery-query.mjs agentOutputOf): hidden
//               from All and every other category but No source; its own chip.
//   Screenshots location "screenshot" (art-registry-media.mjs screenshotTree): captures and
//               screenshots, listed under their own chip and NOWHERE else (not All, not In Game).
import { DEFAULT_MARKETING_DIRS } from "./art-registry-media.mjs";

export const CATEGORIES = [
  "",
  "game",
  "marketing",
  "progress",
  "starred",
  "nosource",
  "agent",
  "screenshots",
];

const LEGACY = { build: "game", marketing: "marketing" };

/** Old `location=` values (URLs, tool args) → a category; wip, studio and unknown → "" (All). */
export function legacyCategory(location) {
  return LEGACY[location] ?? "";
}

const norm = (d) => String(d).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
const under = (rel, dir) => dir !== "" && dir !== "." && (rel === dir || rel.startsWith(`${dir}/`));
const safe = (d) =>
  d !== "" &&
  d !== "." &&
  !d.startsWith("/") &&
  !/^[a-zA-Z]:/.test(d) &&
  !d.split("/").includes("..");

function configured(config) {
  const list = config?.artStudio?.marketingDirs;
  if (!Array.isArray(list)) return [...DEFAULT_MARKETING_DIRS];
  return list
    .filter((d) => typeof d === "string")
    .map(norm)
    .filter(safe);
}

/** Repo-relative marketing directories: `artStudio.marketingDirs` or the default; none inside gameDir. */
export function marketingDirs(config, gameDir) {
  const game = norm(gameDir ?? ".");
  return configured(config).filter((d) => !under(d, game));
}

/** Configured marketing entries dropped because they sit inside the game dir (for a pd_status warning). */
export function ignoredMarketingDirs(config, gameDir) {
  if (!Array.isArray(config?.artStudio?.marketingDirs)) return [];
  const game = norm(gameDir ?? ".");
  return configured(config).filter((d) => under(d, game));
}

function isPending(pending, rel) {
  if (pending === true) return true;
  if (typeof pending === "function") return pending(rel) === true;
  if (pending instanceof Set || pending instanceof Map) return pending.has(rel);
  return false;
}

/**
 * Categories of one repo-relative path.
 * scope: the inGame verdict for `rel` ({ inGame }) or a boolean; marketing: marketingDirs(...);
 * pending: Set/Map of rels, a predicate, or a boolean; gameDir: the repo-relative game dir.
 */
export function categoriesOf({ rel, scope, marketing = [], pending, gameDir = "." } = {}) {
  const r = norm(rel ?? "");
  const game = norm(gameDir);
  const inGame = scope === true || scope?.inGame === true;
  const mkt = !under(r, game) && (marketing ?? []).some((d) => under(r, norm(d)));
  return { inGame, marketing: mkt, inProgress: isPending(pending, rel) };
}
