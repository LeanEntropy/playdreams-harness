// WHAT THE HARNESS ALREADY KNOWS, read OFFLINE — the dedupe source for skill-gap proposals.
//
// THE FAILURE MODE THIS EXISTS FOR: a detector that reads a telemetry log and nothing else
// proposes gaps that were closed weeks ago, because the log still remembers the miss and nothing
// tells it a recipe has since landed. So a proposal is checked against the catalogue as it is NOW,
// at proposal time, and a key that matches is suppressed with the covering id named.
//
// IT FAILS CLOSED. A recipe index that is missing or unparseable is not "an empty catalogue" — it
// is a catalogue that cannot be consulted, and a proposal that skipped the check would be exactly
// the stale proposal above. `loadCatalogue` names each unavailable source; the detector proposes
// nothing while any is unavailable and reports `unverifiable`.
//
// Every source is a FILE ON DISK, never an MCP call: the MCP servers index their own knowledge
// into `_index.json` / `search_index.json`, and the local skill/extension inventory is
// knowledge-paths.mjs's business. Offline means the detector runs in CI, in a test, and with no
// server connected.
import nodeFs from "node:fs";
import { join } from "node:path";
import { knowledgeInventory } from "./knowledge-paths.mjs";
import { PROJECT_SKILLS_DIR } from "./lib/skills.mjs";
import { normalizeTokens } from "./skill-gap-keys.mjs";

// The bundled engineering server's own generated index and the pd-gdk catalogue cache
// (gdk-cache.mjs) — the same data `search_recipes` and `search_genres` rank against, which is what
// makes "covered" mean the tool would now answer.
export const RECIPE_INDEX = ".playdreams/mcp-servers/godot-game-engineering/resources/_index.json";
export const GENRE_INDEX = ".playdreams/.cache/pd-gdk/catalogue.json";
const NO_GENRES =
  "no pd-gdk catalogue cached (run: node .playdreams/scripts/gdk-cache.mjs refresh)";
const MAX_AGE_MS = 86400000; // gdk-cache.mjs MAX_AGE_MS (not imported: this reader stays light)
// Local knowledge that answers a gap without any server: a skill, a context, a persona, an
// agent-extension deep-dive.
export const LOCAL_KINDS = new Set(["skill", "context", "persona", "extension"]);

/** `{ data }` or `{ error }` — a missing or unparseable index is REPORTED, never read as empty. */
function readIndex(root, rel, fsLike) {
  const p = join(root, rel);
  try {
    if (!fsLike.existsSync(p)) return { error: "missing" };
    return { data: JSON.parse(fsLike.readFileSync(p, "utf8")) };
  } catch (e) {
    return { error: `unreadable (${e?.message ?? e})` };
  }
}

export const entryTerms = (...parts) => new Set(normalizeTokens(parts.filter(Boolean).join(" ")));

/** `name:` / `description:` from a SKILL.md YAML frontmatter, and the first `#` heading. */
export function localDocTerms(text) {
  const s = String(text ?? "");
  const out = [];
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s);
  if (fm)
    for (const line of fm[1].split("\n")) {
      const m = /^(name|description):\s*(.+)$/.exec(line.trim());
      if (m) out.push(m[2].replace(/^["']|["']$/g, ""));
    }
  const h = /^#\s+(.+)$/m.exec(s);
  if (h) out.push(h[1]);
  return out.join(" ");
}

/** Path tokens PLUS what the file says it is — a skill named for its dir alone under-matches. */
function localTerms(root, k, fsLike) {
  let body = "";
  try {
    body = localDocTerms(fsLike.readFileSync(join(root, k.rel), "utf8"));
  } catch {
    body = "";
  }
  return entryTerms(k.rel, body);
}

/**
 * Every capability the harness can serve TODAY, as `{ entries, unavailable }`. `entries` are
 * `{id, source, terms}` — `terms` is the same normalized token vocabulary a query key is built
 * from, so coverage is a set comparison rather than a string match. `unavailable` lists each
 * index that could not be read, as `{ source, reason }`.
 */
export function loadCatalogue(root = ".", { fsLike = nodeFs, now = Date.now() } = {}) {
  const entries = [];
  const unavailable = [];
  const recipes = readIndex(root, RECIPE_INDEX, fsLike);
  if (recipes.error || !Array.isArray(recipes.data?.entries))
    unavailable.push({ source: RECIPE_INDEX, reason: recipes.error ?? "no entries array" });
  else
    for (const e of recipes.data.entries)
      entries.push({
        id: `recipe:${e.id}`,
        source: RECIPE_INDEX,
        terms: entryTerms(e.id, e.title, e.system, (e.tags ?? []).join(" "), e.description),
      });
  const genres = readIndex(root, GENRE_INDEX, fsLike);
  if (genres.error === "missing") unavailable.push({ source: GENRE_INDEX, reason: NO_GENRES });
  else if (genres.error || !Array.isArray(genres.data?.genres))
    unavailable.push({ source: GENRE_INDEX, reason: genres.error ?? "no genres array" });
  else {
    // A cache over 24 h old still answers (offline is normal); its entries say so.
    const stale = !(now - Date.parse(genres.data.fetchedAt) < MAX_AGE_MS);
    for (const e of genres.data.genres)
      entries.push({
        id: `genre:${e.id}`,
        source: GENRE_INDEX,
        terms: entryTerms(e.id, e.name, (e.tags ?? []).join(" "), e.summary),
        ...(stale ? { stale: true } : {}),
      });
  }
  const inventory = knowledgeInventory(root);
  const rels = new Set(inventory.map((k) => k.rel));
  for (const k of inventory)
    if (LOCAL_KINDS.has(k.kind) && !isProjectionOf(k.rel, rels))
      entries.push({ id: `${k.kind}:${k.rel}`, source: k.rel, terms: localTerms(root, k, fsLike) });
  return { entries, unavailable };
}

// A generated `.claude/skills/<n>/…` copy is the SAME skill as its canonical source, so coverage
// names the canonical file (the one a person edits), never the projection of it.
const CANONICAL_SKILL_DIRS = [".playdreams/skills", PROJECT_SKILLS_DIR];
function isProjectionOf(rel, rels) {
  if (!rel.startsWith(".claude/skills/")) return false;
  const rest = rel.slice(".claude/skills/".length);
  return CANONICAL_SKILL_DIRS.some((d) => rels.has(`${d}/${rest}`));
}

/** The entries alone (compat) — callers that must fail closed read `loadCatalogue().unavailable`. */
export function liveCatalogue(root = ".", opts = {}) {
  return loadCatalogue(root, opts).entries;
}

// A key is covered when the catalogue entry accounts for essentially all of it. Both numbers are
// deliberately generous toward SUPPRESSION: proposing a gap the harness already fills wastes an
// owner's read and is the failure this module exists to prevent, while a suppressed real gap comes
// straight back on the next miss (the rows are append-only and the threshold is unchanged).
export const COVER_RATIO = 0.6;
export const COVER_MIN_TOKENS = 2;

/** The best-covering entry for a query key, or null. */
export function coveredBy(key, catalogue) {
  const tokens = String(key ?? "")
    .split(" ")
    .filter(Boolean);
  if (!tokens.length) return null;
  let best = null;
  for (const e of catalogue) {
    const overlap = tokens.filter((t) => e.terms.has(t)).length;
    const enough =
      overlap === tokens.length ||
      (overlap >= COVER_MIN_TOKENS && overlap / tokens.length >= COVER_RATIO);
    if (enough && (!best || overlap > best.overlap)) best = { ...e, overlap };
  }
  return best;
}
