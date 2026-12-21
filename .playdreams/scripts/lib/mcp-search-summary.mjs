// Search- and knowledge-tool capture for the log-mcp PostToolUse hook: the query text and a small
// result summary (count / hit / top matched ids), plus the prose-miss rule. Split out of
// hooks/log-mcp.mjs (line cap); log-mcp re-exports every name, so its surface is unchanged.

// A GENERIC, tool-name-keyed capture: for SEARCH-type MCP tools we also record the
// query text and a small result summary (count / hit / top matched ids), so the
// dashboard can rank pd-asset-bank "no-result" searches (assets to source next) and
// godot recipe gaps by the actual missing topic — not just tool+verdict. Keyed by
// tool NAME (server-agnostic), so it covers pd-asset-bank + godot recipe search alike.
export const SEARCH_TOOLS = new Set([
  "search_assets", // pd-asset-bank
  "browse_packs", // pd-asset-bank (query usually absent; still counts results)
  "search_recipes", // pd-godot-engineering
  "get_system_recipe", // pd-godot-engineering (single-recipe lookup)
  "search_addons", // pd-godot-engineering
]);

// KNOWLEDGE-RETURNING tools — the ones whose whole job is to hand back harness knowledge (a
// recipe, a blueprint, a design guide, a technical design). Enumerated from
// agent-extensions/mcp-quick-reference.md. They get the same query+result capture the search
// tools get, because "the recipe for X does not exist" is the single most actionable gap signal
// the harness can collect, and it is invisible if all we log is "the tool was called".
export const KNOWLEDGE_TOOLS = new Set([
  // pd-godot-engineering
  "get_system_recipe",
  "search_recipes",
  "get_implementation_blueprint",
  "get_technical_design",
  "get_addon_details",
  "search_addons",
  // pd-game-design-knowledge
  "get_genre_details",
  "get_game_design_guide",
  "get_camera_guide",
  "get_feature_template",
  "search_genres",
  "get_taxonomy",
]);

// Tools that get the query + result summary: the search tools plus the knowledge tools.
export const SUMMARIZED_TOOLS = new Set([...SEARCH_TOOLS, ...KNOWLEDGE_TOOLS]);

// Try these input keys in order for the query text (robust across tool shapes). The tail of the
// list is the knowledge tools' id-shaped inputs (a genre id, a system name, an addon id).
const QUERY_KEYS = [
  "query",
  "keyword",
  "keywords",
  "name",
  "search",
  "q",
  "system",
  "genreId",
  "genre_id",
  "addonId",
  "addon_id",
  "dimension",
  "type",
];
// Response envelopes that carry the result list under a named key.
const RESULT_KEYS = ["results", "assets", "packs", "recipes", "addons", "matches", "items"];
// Identifying fields to use as a matched-result label, in priority order.
const ID_KEYS = [
  "id",
  "slug",
  "assetId",
  "asset_id",
  "packId",
  "recipeId",
  "name",
  "displayName",
  "filename",
  "title",
  "key",
];
// Result items sometimes nest the identifying object one level down.
const NEST_KEYS = ["asset", "pack", "recipe", "addon", "item"];

// First non-empty stringifiable value among `keys` on `obj` (arrays join, objects skip).
function firstString(obj, keys) {
  if (!obj || typeof obj !== "object") return null;
  for (const k of keys) {
    const v = obj[k];
    if (v == null) continue;
    if (Array.isArray(v)) {
      const j = v.filter((x) => x != null && typeof x !== "object").join(", ");
      if (j) return j;
      continue;
    }
    if (typeof v === "object") continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return null;
}

// A short label for one result item — its id/slug/name, digging one level into a
// nested asset/pack/recipe object when the top level has no identifier.
function labelOf(it) {
  if (it == null) return null;
  if (typeof it === "string") return it;
  if (typeof it !== "object") return String(it);
  let l = firstString(it, ID_KEYS);
  if (l) return l;
  for (const nk of NEST_KEYS)
    if (it[nk] && typeof it[nk] === "object") {
      l = firstString(it[nk], ID_KEYS);
      if (l) return l;
    }
  return null;
}

// Pull the decoded payload out of an MCP response: prefer the JSON embedded in the
// first text content part; else the raw array/object. Human-readable (non-JSON) text
// is uncountable => null (fields then omitted, never guessed).
function payloadOf(resp) {
  if (resp == null) return null;
  if (Array.isArray(resp.content)) {
    const textPart = resp.content.find((c) => c && c.type === "text" && typeof c.text === "string");
    if (!textPart) return null;
    try {
      return JSON.parse(textPart.text);
    } catch {
      return null;
    }
  }
  return resp;
}

// Turn a decoded payload into {resultCount, hit, matched} — handling an array, a
// {results|assets|packs|…:[…]} envelope, or a single-object result (e.g.
// get_system_recipe returns one recipe). Returns null when nothing countable.
function summarize(payload) {
  let arr = null;
  if (Array.isArray(payload)) arr = payload;
  else if (payload && typeof payload === "object")
    for (const k of RESULT_KEYS)
      if (Array.isArray(payload[k])) {
        arr = payload[k];
        break;
      }
  if (arr) {
    const matched = [];
    for (const it of arr.slice(0, 5)) {
      const l = labelOf(it);
      if (l) matched.push(String(l).slice(0, 80));
    }
    return { resultCount: arr.length, hit: arr.length > 0, matched };
  }
  if (payload && typeof payload === "object") {
    if (payload.error != null) return { resultCount: 0, hit: false, matched: [] };
    const l = labelOf(payload);
    if (l) return { resultCount: 1, hit: true, matched: [String(l).slice(0, 80)] };
  }
  return null;
}

// For SEARCH_TOOLS only: derive {query, resultCount, hit, matched} from the tool
// input + response, DEFENSIVELY — any parse failure omits the affected field(s) and
// never throws. Non-search tools get nothing (callers gate on SEARCH_TOOLS).
export function searchSummary(input, response) {
  const data = {};
  try {
    const q = firstString(input, QUERY_KEYS);
    if (q) data.query = q.slice(0, 200);
  } catch {
    /* omit query */
  }
  try {
    const s = summarize(payloadOf(response));
    if (s) {
      data.resultCount = s.resultCount;
      data.hit = s.hit;
      if (s.matched?.length) data.matched = s.matched;
    }
  } catch {
    /* omit result fields */
  }
  return data;
}

// A miss the JSON path cannot see: a server that answers a lookup with PROSE ("No matching
// session history found for: X", "Addon not found: Y"). Anchored at the START of the text, which
// is what keeps a real recipe that happens to contain the words "not found" from reading as a
// miss — knowledge content never OPENS with "No … found".
const MISS_RE =
  /^\s*(no\b[^\n]{0,120}\b(found|available|matching|match)\b|[^\n]{0,60}\bnot found\b)/i;

export function textMiss(resp) {
  const text =
    typeof resp === "string"
      ? resp
      : Array.isArray(resp?.content)
        ? (resp.content.find((c) => c && c.type === "text" && typeof c.text === "string")?.text ??
          "")
        : "";
  if (!text) return false;
  // JSON payloads are decided by summarize(); only human-readable prose reaches this rule.
  if (/^\s*[[{]/.test(text)) return false;
  return MISS_RE.test(text.slice(0, 200));
}
