// The offline genre taxonomy: a bundled snapshot of pd-gdk's taxonomy
// (.playdreams/genre-taxonomy.fallback.json), served by gdk_get_taxonomy and gdk_search_genres ONLY
// when pd-gdk cannot answer (no PD key, a refused key, network failure or timeout). A live answer
// never reads this file. Each fallback result carries { fallback: true, fetchedAt, note } so a
// reader can tell it from the live taxonomy. A missing or corrupt snapshot is a clean error.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TAXONOMY_FALLBACK_PATH = join(HERE, "..", "..", "genre-taxonomy.fallback.json");
export const TAXONOMY_TITLE = "PlayDreams Taxonomy";
export const FALLBACK_NOTE = "offline copy; sign in for the live taxonomy";
const REASONS = {
  "no-key": "no PlayDreams key",
  auth: "the PlayDreams key was refused",
  unreachable: "pd-game-design-knowledge is unreachable",
};

/** The snapshot, or { error } when it is missing or not a taxonomy. */
export function readTaxonomyFallback(path = TAXONOMY_FALLBACK_PATH) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return {
      error:
        e?.code === "ENOENT"
          ? "the offline taxonomy file is missing"
          : "the offline taxonomy file is not valid JSON",
    };
  }
  if (!doc || typeof doc.taxonomy?.categories !== "object" || !doc.taxonomy.categories)
    return { error: "the offline taxonomy file holds no taxonomy" };
  return { doc };
}

/** Every genre in a GDK-view taxonomy as { id, name, category, subcategory?, aliases }. */
export function flattenGenres(taxonomy) {
  const out = [];
  const add = (genres, category, subcategory) => {
    for (const [slug, g] of Object.entries(genres ?? {})) {
      const id = [category, subcategory, slug].filter(Boolean).join("/");
      const aliases = Array.isArray(g?.aliases) ? g.aliases.map(String) : [];
      out.push({ id, name: String(g?.displayName ?? slug), category, subcategory, aliases });
    }
  };
  for (const [cat, c] of Object.entries(taxonomy?.categories ?? {})) {
    add(c?.genres, cat);
    for (const [sub, s] of Object.entries(c?.subcategories ?? {})) add(s?.genres, cat, sub);
  }
  return out;
}

const words = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** Local search: whole-query and per-word hits on name, id and aliases; best first. */
export function searchGenres(taxonomy, query, limit = 5) {
  const q = words(query).join(" ");
  if (!q) return [];
  const qw = q.split(" ");
  const n = Math.min(Math.max(Math.trunc(Number(limit) || 5), 1), 20);
  return flattenGenres(taxonomy)
    .map((g) => {
      const fields = [g.name, g.id, ...g.aliases].map((f) => words(f).join(" "));
      let score = 0;
      if (fields.some((f) => f === q)) score += 10;
      else if (fields.some((f) => f.includes(q))) score += 5;
      const hay = new Set(fields.flatMap((f) => f.split(" ")));
      for (const w of qw) if (hay.has(w)) score += 1;
      return { ...g, score };
    })
    .filter((g) => g.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, n);
}

const errorText = (text) => ({ content: [{ type: "text", text }], isError: true });
function answer(doc, reason, body) {
  const marker = {
    title: doc.title ?? TAXONOMY_TITLE,
    fallback: true,
    fetchedAt: doc.fetchedAt ?? null,
    version: doc.version ?? null,
    note: FALLBACK_NOTE,
    reason: REASONS[reason] ?? reason,
  };
  return {
    content: [{ type: "text", text: JSON.stringify({ ...marker, ...body }, null, 2) }],
    _meta: { "playdreams/fallback": true, "playdreams/fetchedAt": marker.fetchedAt },
  };
}

/**
 * gdkFallbacks({ path }) → { [unified tool name]: { description, inputSchema, run(args, reason) } }
 * for createHostedForwarder's `fallbacks` option. `reason` is no-key | auth | unreachable.
 */
export function gdkFallbacks({ path = TAXONOMY_FALLBACK_PATH } = {}) {
  const load = (tool) => {
    const r = readTaxonomyFallback(path);
    return r.error
      ? { fail: errorText(`${tool}: pd-game-design-knowledge is unavailable and ${r.error}.`) }
      : r;
  };
  return {
    gdk_get_taxonomy: {
      description: `Offline PlayDreams Taxonomy (${FALLBACK_NOTE}). Categories, subcategories and genres keyed by GDK genre id.`,
      inputSchema: {
        type: "object",
        properties: { view: { type: "string", enum: ["gdk", "playdreams"] } },
      },
      run(args, reason) {
        const { doc, fail } = load("gdk_get_taxonomy");
        if (fail) return fail;
        if (args?.view === "playdreams")
          return errorText(
            `gdk_get_taxonomy: the offline copy holds only the "gdk" view; ${FALLBACK_NOTE}.`,
          );
        return answer(doc, reason, { taxonomy: doc.taxonomy });
      },
    },
    gdk_search_genres: {
      description: `Offline genre search over the bundled taxonomy (${FALLBACK_NOTE}). Matches genre names, ids and aliases.`,
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "number" } },
        required: ["query"],
      },
      run(args, reason) {
        const { doc, fail } = load("gdk_search_genres");
        if (fail) return fail;
        const results = searchGenres(doc.taxonomy, args?.query, args?.limit).map(
          ({ subcategory, ...g }) => (subcategory ? { ...g, subcategory } : g),
        );
        return answer(doc, reason, { query: String(args?.query ?? ""), results });
      },
    },
  };
}

/** Registry defs for a group's fallback tools, served while pd-gdk has listed nothing. */
export function fallbackDefs(group, fallbacks, call) {
  return Object.entries(fallbacks)
    .filter(([name]) => name.startsWith(`${group}_`))
    .map(([name, f]) => ({
      name,
      description: f.description,
      inputSchema: f.inputSchema,
      annotations: { readOnlyHint: true },
      handler: (args) => call(name, args),
    }));
}
