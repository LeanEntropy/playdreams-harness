// THE STRUCTURAL LEAK CHECK — project content must not reach the harness insight queue.
//
// A promoted lesson leaves its project and becomes a proposal about the HARNESS, so the one
// failure mode worth engineering against is a lesson that reads general and names this game: a
// scene, a feature id, the project's own name, a path under the game dir. That half IS decidable
// — the tokens exist on disk — so it is code, and a promotion carrying one is refused with the
// offending token named. The UNDECIDABLE half — whether the generalization actually holds
// elsewhere — stays with the human's `--scope` decision; the queue holds proposals, and a wrong
// promotion is one harvest verdict away from being archived.
//
// The scan is bounded (MAX_FILES), offline, and cached per root: it reads names, never contents.
// A walk that HITS the bound is an incomplete inventory, and an incomplete inventory cannot clear
// anything: the check reports `truncated` and the promotion is refused as unverifiable.
import nodeFs from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { gameDirRel, readConfig, readScopeState } from "./game-dir.mjs";
import { readLedger } from "./lesson-events.mjs";
import { researchRoles } from "./lib/roles.mjs";

// Asset/scene/resource families a lesson could name. Extensions, not a content sniff.
export const ASSET_EXTS = [
  ".tscn",
  ".gd",
  ".cs",
  ".prefab",
  ".png",
  ".svg",
  ".jpg",
  ".jpeg",
  ".webp",
  ".wav",
  ".ogg",
  ".mp3",
  ".glb",
  ".gltf",
  ".tres",
  ".res",
  ".shader",
  ".gdshader",
  ".ttf",
  ".otf",
];
// `.json` names are project data only INSIDE a real game dir (a repo-root walk would read
// package.json and every config as an asset).
export const GAME_DIR_ONLY_EXTS = [".json"];
// A walk of a game tree must never become the cost of a promotion.
export const MAX_FILES = 4000;
const SKIP_DIRS = new Set([
  ".git",
  ".godot",
  ".import",
  "node_modules",
  "Library",
  "Temp",
  "obj",
  "bin",
  ".playdreams",
  ".claude",
  "harness-dev", // the harness developer tree (bench/test fixtures), never a game's content
]);

// A file STEM this generic is a word before it is a name: matching on it would refuse honest
// harness lessons ("the player never sees the level select"). Full basenames (`player.tscn`) are
// matched regardless — an extension is what makes a word a file.
const GENERIC_STEMS = new Set([
  "player",
  "scene",
  "level",
  "world",
  "index",
  "utils",
  "config",
  "tests",
  "start",
  "title",
  "button",
  "script",
  "camera",
  "audio",
  "input",
  "sprite",
  "assets",
  "global",
  "common",
  "default",
  "project",
  "export",
  "theme",
  "icon",
]);
// Shorter than this, a stem is not distinctive enough to be evidence of project content.
export const MIN_STEM_CHARS = 5;

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Walk `dir` collecting asset basenames; returns true when the budget cut the walk short. */
function walk(dir, fsLike, out, budget, exts) {
  let entries = [];
  try {
    entries = fsLike.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (out.length >= budget) return true;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && walk(join(dir, e.name), fsLike, out, budget, exts)) return true;
    } else if (exts.includes(extname(e.name).toLowerCase())) out.push(e.name);
  }
  return false;
}

/** Feature ids the ledgers know: current, any features list/history, and every feature EVENT. */
function featureIds(state, ledger) {
  const ids = [state?.feature?.id];
  for (const list of [state?.features, state?.featureHistory])
    if (Array.isArray(list)) for (const f of list) ids.push(typeof f === "string" ? f : f?.id);
  for (const e of ledger) if (e?.kind === "feature" && e.name) ids.push(e.name);
  return [...new Set(ids.filter((x) => typeof x === "string" && x.trim() && x !== "?"))];
}

// Research notes (.playdreams/var/<role>/research/<slug>.md) are project-specific: their slug and
// their `question:` / `summary:` header lines are leak tokens (never the `finding:` line, the one
// part of a note that may travel). The index injects slugs and summaries into dispatch prompts, so an
// agent can echo one into a lesson; this keeps such a claim local.
export const RESEARCH_ROLES = researchRoles();
function researchTokens(root, fsLike) {
  const out = [];
  for (const role of RESEARCH_ROLES) {
    const dir = join(root, ".playdreams", "var", role, "research");
    let names = [];
    try {
      names = fsLike.readdirSync(dir).filter((n) => n.endsWith(".md"));
    } catch {
      continue;
    }
    for (const n of names) {
      out.push({ token: n.slice(0, -3), kind: "research" });
      let head = "";
      try {
        head = fsLike.readFileSync(join(dir, n), "utf8").slice(0, 4096);
      } catch {
        continue;
      }
      // trailing sentence punctuation is dropped, so an echo that ends mid-sentence still hits
      for (const m of head.matchAll(/^(?:question|summary):[ \t]*(.+?)[ \t]*$/gm)) {
        const token = m[1].replace(/[\s.!?;:,]+$/u, "");
        if (token.length >= MIN_STEM_CHARS) out.push({ token, kind: "research" });
      }
    }
  }
  return out;
}

/**
 * The inventory: every token whose presence in a lesson makes it project content (with the KIND
 * that found it), plus whether the asset walk was cut short. `{ tokens, truncated, fileCount }`.
 */
export function leakInventory(root = ".", { fsLike = nodeFs, budget = MAX_FILES } = {}) {
  const out = [];
  const config = readConfig(root, fsLike.readFileSync);
  const state = readScopeState(root, fsLike.readFileSync);
  const gameDir = gameDirRel(config);
  // A game AT the repo root has no distinguishing path prefix — "./" is every project's path,
  // so this rule simply does not apply there (the other three still do).
  if (gameDir && gameDir !== ".") out.push({ token: `${gameDir}/`, kind: "gameDir" });
  const name = String(state?.project?.name ?? "").trim();
  if (name && name.toLowerCase() !== "untitled" && name.length >= 3)
    out.push({ token: name, kind: "project" });
  for (const id of featureIds(state, readLedger(root, { fsLike })))
    out.push({ token: id, kind: "feature" });
  let docs = [];
  try {
    docs = fsLike.readdirSync(join(root, "docs", "features")).filter((n) => n.endsWith(".md"));
  } catch {
    docs = [];
  }
  for (const n of docs) out.push({ token: n.slice(0, -3), kind: "feature" });
  out.push(...researchTokens(root, fsLike));
  const names = [];
  const exts = gameDir && gameDir !== "." ? [...ASSET_EXTS, ...GAME_DIR_ONLY_EXTS] : ASSET_EXTS;
  const truncated = gameDir ? walk(resolve(root, gameDir), fsLike, names, budget, exts) : false;
  for (const n of new Set(names)) {
    out.push({ token: n, kind: "asset" });
    const stem = basename(n, extname(n));
    if (stem.length >= MIN_STEM_CHARS && !GENERIC_STEMS.has(stem.toLowerCase()))
      out.push({ token: stem, kind: "asset" });
  }
  return { tokens: out, truncated, fileCount: names.length };
}

/** The tokens alone (compat). */
export function leakTokens(root = ".", opts = {}) {
  return leakInventory(root, opts).tokens;
}

const cache = new Map();
export function clearLeakCache() {
  cache.clear();
}
export function cachedLeakInventory(root = ".", opts = {}) {
  const key = resolve(root);
  if (!cache.has(key)) cache.set(key, leakInventory(root, opts));
  return cache.get(key);
}
export function cachedLeakTokens(root = ".", opts = {}) {
  return cachedLeakInventory(root, opts).tokens;
}

// Separator-blind matching. A token is split into its word parts (at whitespace, punctuation and
// camelCase humps), and the parts may be rejoined by any short run of separators — or none — in
// the text, case-insensitively: "Aurora Drift" hits Aurora-Drift, Aurora_Drift, AuroraDrift,
// aurora.drift. The project name, and any token holding whitespace (a research summary), may be
// rejoined by whitespace too; an identifier (asset, feature id, research slug) only by non-space
// separators, so the asset `level_select` and the slug `listing-video` let ordinary prose through.
const INVISIBLE = /\p{Cf}|\u034F|\u115F|\u1160|\u3164|\uFFA0/gu;
export const prep = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(INVISIBLE, "");
const partsOf = (token) =>
  prep(token)
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const LOOSE_KINDS = new Set(["project"]);
const reCache = new Map();
export function tokenRe(t) {
  const key = `${t.kind}\n${t.token}`;
  let re = reCache.get(key);
  if (re) return re;
  if (t.kind === "gameDir") re = new RegExp(`${esc(t.token.replace(/\/$/, ""))}[\\\\/]`, "i");
  else {
    const parts = partsOf(t.token);
    const loose = LOOSE_KINDS.has(t.kind) || /\s/.test(t.token);
    const sep = loose ? "[^\\p{L}\\p{N}]{0,3}" : "[^\\p{L}\\p{N}\\s]{0,3}";
    const body = parts.length ? parts.map(esc).join(sep) : esc(t.token);
    re = new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "iu");
  }
  if (reCache.size > 20000) reCache.clear();
  reCache.set(key, re);
  return re;
}

/**
 * The first token of `tokens` that `text` contains, or null. A path prefix matches as a
 * substring (it already carries its own separator); every other token matches on word
 * boundaries, separator- and case-blind (above), so "Aurora" in "Aurora Drift" hits and "auroral"
 * does not. The text is NFKC-folded and stripped of invisible format characters first.
 */
export function findLeak(text, tokens) {
  const raw = String(text ?? "");
  const s = prep(raw);
  for (const t of tokens) {
    if (t.kind === "gameDir" ? tokenRe(t).test(raw) : tokenRe(t).test(s)) return t;
  }
  return null;
}

/**
 * Throws with the offending token named; returns silently when the text is clean. A truncated
 * inventory throws an error flagged `unverifiable` — the CLI reports it as such, never as a fail.
 */
export function assertNoLeak(text, root = ".", { field = "lesson", ...opts } = {}) {
  const inv = cachedLeakInventory(root, opts);
  if (inv.truncated) {
    const e = new Error(
      `promotion unverifiable: asset inventory truncated at ${inv.fileCount} files; raise the cap (MAX_FILES) or narrow config.gameDir`,
    );
    e.unverifiable = true;
    throw e;
  }
  const hit = findLeak(text, inv.tokens);
  if (!hit) return null;
  throw new Error(
    `promotion refused: the ${field} names project content — "${hit.token}" (${hit.kind}). A harness insight must read true on a project that has never heard of this game; reword it, or keep it project-local.`,
  );
}
