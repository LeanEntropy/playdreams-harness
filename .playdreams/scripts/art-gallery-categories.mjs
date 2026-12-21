// Gallery categories over the registry (plan 2026-11-20 §4, §10, task G3): the request context the
// list, facets, item and asset routes share. In Game is the home's build scope (art-build-scope.mjs);
// Marketing is the configured marketing dirs outside the game dir; In Progress is the caller's
// pending predicate (the project index: worktree work and branch-only versions). Every input is the
// home, never the launching checkout, so any host answers byte-identically.
//
// COST. inGame reads each file's `<file>.import` and walks `.gdignore` up its directories. Within one
// request the `.gdignore` probes are memoised per path; across requests the verdicts are memoised
// per home for VERDICT_TTL_MS under the scope signature (presets, project.godot, config, targets).
// The memo serves only display: a delete re-decides through art-delete.mjs, never through it.
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { buildScope, inGame } from "./art-build-scope.mjs";
import { CATEGORIES, categoriesOf, legacyCategory, marketingDirs } from "./art-categories.mjs";
import { dateContext } from "./art-gallery-dates.mjs";
import { fact } from "./art-gallery-list-facts.mjs";
import { agentOutputOf, memberFiles } from "./art-gallery-query.mjs";
import { resolveSafe } from "./art-gallery-safe.mjs";
import { sourceContext } from "./art-source.mjs";
import { starContext } from "./art-stars.mjs";
import { CONFIG_PATH } from "./lib/game-dir-config.mjs";

export const VERDICT_TTL_MS = 5000;
const NONE = Object.freeze({ inGame: false, marketing: false, inProgress: false });
const memo = new Map(); // home → { sig, at, verdicts: Map<rel, verdict> }
const configs = new Map(); // home → { stamp, cfg }

/** The list's category from its query: `category=`, else the legacy inProgress / inBuild / location. */
export function categoryOfQuery(sp) {
  const c = sp.get("category");
  if (c != null) return CATEGORIES.includes(c) ? c : "";
  if (sp.get("inProgress") === "1") return "progress";
  if (sp.get("inBuild") === "true") return "game";
  return sp.has("location") ? legacyCategory(sp.get("location")) : "";
}

function stampOf(fsLike, abs) {
  try {
    const st = fsLike.statSync(abs);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return "-";
  }
}

function configOf(home, fsLike) {
  const abs = join(home, CONFIG_PATH);
  const stamp = stampOf(fsLike, abs);
  const hit = configs.get(home);
  if (hit?.stamp === stamp) return hit.cfg;
  let cfg = null;
  try {
    cfg = JSON.parse(String(fsLike.readFileSync(abs, "utf8")));
  } catch {}
  configs.set(home, { stamp, cfg });
  return cfg;
}

/** fsLike with existsSync memoised for one request (the `.gdignore` walk asks the same dirs). */
function requestFs(fsLike) {
  const seen = new Map();
  return {
    statSync: (...a) => fsLike.statSync(...a),
    readFileSync: (...a) => fsLike.readFileSync(...a),
    existsSync: (p) => {
      if (!seen.has(p)) seen.set(p, fsLike.existsSync(p));
      return seen.get(p);
    },
  };
}

const firstRel = (rec) =>
  (rec?.worktreeOnly ? rec.file?.path : (memberFiles(rec)[0]?.path ?? rec?.file?.path)) ?? null;

/**
 * The categories of this request. opts: { loc (locationContext), pending(rec) → truthy,
 * fsLike, now }. → { of(rec), forPath(rel, inProgress), detail(rel) }.
 */
export function categoryContext(home, { loc = {}, pending = null, fsLike = nodeFs, now } = {}) {
  let scope = null;
  try {
    scope = buildScope(home, { fsLike: requestFs(fsLike) });
  } catch {}
  const t = typeof now === "number" ? now : Date.now();
  let m = memo.get(home);
  if (!m || m.sig !== scope?.signature || t - m.at > VERDICT_TTL_MS || t < m.at) {
    m = { sig: scope?.signature, at: t, verdicts: new Map() };
    memo.set(home, m);
  }
  const marketing = marketingDirs(configOf(home, fsLike), loc.gameDir ?? ".");
  const detail = (rel) => {
    let v = m.verdicts.get(rel);
    if (!v) {
      v = inGame(scope, rel);
      m.verdicts.set(rel, v);
    }
    return v;
  };
  const gameDir = loc.gameDir ?? ".";
  const forPath = (rel, inProgress) =>
    categoriesOf({ rel, scope: detail(rel), marketing, pending: inProgress === true, gameDir });
  const cats = new WeakMap();
  const of = (rec) => {
    let c = cats.get(rec);
    if (c) return c;
    const rel = firstRel(rec);
    c = rel ? forPath(rel, Boolean(pending?.(rec))) : NONE;
    cats.set(rec, c);
    return c;
  };
  return { of, forPath, detail };
}

/** The query ctx of the list and facets routes; `versions` is listVersions(...) or null. */
export function galleryContext(state, versions = null) {
  // Display only, memoised across requests (art-gallery-list-facts.mjs): no realpath per card.
  const missing = (rel) =>
    fact(
      `missing\0${state.repoRoot}\0${rel}`,
      () => resolveSafe(state.repoRoot, rel).err !== undefined,
    );
  const pending = versions ? versions.pendingOf : null;
  const categories = categoryContext(state.repoRoot, { loc: state.loc, pending });
  const dates = dateContext(state.repoRoot, { view: state.view(), cache: state.cache }); // G8
  const stars = starContext(state.repoRoot, state.index.records); // the Starred overlay
  const sources = sourceContext(state.index.records); // the No source group
  const agentOutput = agentOutputOf(state.loc?.git, sources, stars); // the Agent output chip
  const ctx = { ...state.loc, scanCache: state.cache, missing, categories, dates, stars, sources };
  ctx.agentOutput = agentOutput;
  return versions ? { ...ctx, versions } : ctx;
}

const LIST_KEYS = "kind origin actor model from to tz text versions sort".split(" ");
/** The list query of a request (the list and facets routes read the same filters). */
export function listQueryOf(sp) {
  const q = { category: categoryOfQuery(sp) }; // legacy location / inBuild / inProgress mapped
  for (const k of LIST_KEYS) if (sp.has(k)) q[k] = sp.get(k);
  for (const k of ["offset", "limit"]) if (sp.has(k)) q[k] = Number(sp.get(k));
  return q;
}

/** The item route's fields: { categories, inGameDetail }. `pending` is the route's pending block. */
export function recordCategories(state, rec, pending) {
  const rel = firstRel(rec);
  if (!rel) return { categories: NONE, inGameDetail: null };
  const c = categoryContext(state.repoRoot, { loc: state.loc });
  return { categories: c.forPath(rel, Boolean(pending)), inGameDetail: c.detail(rel) };
}

/** The asset route's fields for one path of the home. */
export function assetCategories(home, rel, { loc, inProgress }) {
  const c = categoryContext(home, { loc });
  return { categories: c.forPath(rel, inProgress === true), inGameDetail: c.detail(rel) };
}
