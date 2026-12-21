// THE QUERY ENGINE: the tokenizer, BM25 scoring and snippeting over the row store. Split out of
// transcript-search.mjs (300-line ceiling), which re-exports `tokenize` and `searchIndex` so
// existing importers keep working.
//
// WHY LEXICAL. The harness is zero-dependency, so there is no embedding model and no vector
// store — and the needles are identifiers (a file path, a function name, a commit), which is
// exactly what a term index is best at. The tokenizer therefore keeps whole identifiers AND
// their parts: `res://scenes/ui/hud.tscn` is searchable as itself, as `scenes`, as `hud` and as
// `tscn`; `readTranscriptMessages` as itself, as `read`, `transcript`, `messages`.
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { indexPaths, resolveRows } from "./transcript-index.mjs";

const K1 = 1.5;
const B = 0.75;
const SNIPPET_RADIUS = 110;

/**
 * Text -> search terms. Every identifier-shaped run is kept WHOLE (so an exact path or symbol
 * matches as one strong term) and also split on separators and camel-case humps (so a partial
 * recollection still lands). Lower-cased; single characters dropped as noise.
 */
export function tokenize(text) {
  const out = [];
  const push = (t) => {
    const s = t.toLowerCase();
    if (s.length > 1) out.push(s);
  };
  for (const raw of String(text ?? "").match(/[A-Za-z0-9_./\\:+#@-]{2,}/g) ?? []) {
    const trimmed = raw.replace(/^[./\\:+#@-]+|[./\\:+#@-]+$/g, "");
    if (!trimmed) continue;
    push(trimmed);
    if (!/^[A-Za-z0-9]+$/.test(trimmed))
      for (const part of trimmed.split(/[^A-Za-z0-9]+/)) push(part);
    for (const hump of trimmed.split(/[^A-Za-z0-9]+/))
      if (/[a-z][A-Z]/.test(hump)) for (const h of hump.split(/(?<=[a-z0-9])(?=[A-Z])/)) push(h);
  }
  return out;
}

/** Term frequencies for one row, plus its length — the two BM25 inputs. */
function termFreqs(text) {
  const toks = tokenize(text);
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
  return { tf, len: toks.length || 1 };
}

function matchesFilters(row, { session, role, since }) {
  if (session && row.s !== session) return false;
  if (role && row.r !== role) return false;
  if (since && (!row.t || row.t.slice(0, 10) < since)) return false;
  return true;
}

/** A ±SNIPPET_RADIUS window around the first query term, whitespace collapsed. */
export function snippetFor(text, terms) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  const hay = flat.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = hay.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return flat.slice(0, SNIPPET_RADIUS * 2);
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(flat.length, at + SNIPPET_RADIUS);
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}

/**
 * Rank the indexed rows against `query`.
 *
 * One streaming pass over `rows.jsonl`. A row whose raw line does not even contain a query term
 * as a SUBSTRING cannot contain it as a token (every token this tokenizer emits is a substring
 * of the lower-cased source), so the prefilter is exact, not heuristic — and it is what keeps a
 * multi-hundred-megabyte corpus queryable without a postings file.
 */
export async function searchIndex(query, opts = {}) {
  const { root = process.cwd(), limit = 10, context = 0, excludeSessions = [] } = opts;
  const excluded = new Set(excludeSessions.filter(Boolean));
  const p = indexPaths(root);
  // The MANIFEST is the commit point: it names the rows file this index committed to and
  // vouches for its content, so a rows file left by a build that crashed before committing is
  // ignored rather than half-read (transcript-index-store.mjs).
  const rowsFile = existsSync(p.manifest) ? resolveRows(root) : null;
  if (!rowsFile) return { hits: [], error: "no index — run: transcript-search.mjs --build" };
  const manifest = JSON.parse(readFileSync(p.manifest, "utf8"));
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) return { hits: [], manifest, error: "empty query" };

  const N = Math.max(1, manifest.rowCount || 1);
  const avg = manifest.avgTokens || 1;
  const df = new Map(terms.map((t) => [t, 0]));
  const candidates = [];
  const all = context > 0 ? [] : null;

  const rl = createInterface({
    input: createReadStream(rowsFile, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const hay = line.toLowerCase();
    const hit = terms.some((t) => hay.includes(t));
    if (!hit && !all) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (all) all.push(row);
    if (!hit) continue;
    const { tf, len } = termFreqs(row.x);
    let any = false;
    for (const t of terms)
      if (tf.has(t)) {
        df.set(t, df.get(t) + 1);
        any = true;
      }
    if (!any) continue;
    if (excluded.has(row.s)) continue;
    if (!matchesFilters(row, opts)) continue;
    candidates.push({ row, tf, len, idx: all ? all.length - 1 : -1 });
  }

  const scored = [];
  for (const c of candidates) {
    let score = 0;
    for (const t of terms) {
      const f = c.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * c.len) / avg)));
    }
    if (score > 0) scored.push({ ...c, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.row.t < b.row.t ? 1 : -1));

  const hits = scored.slice(0, limit).map((c) => ({
    score: Number(c.score.toFixed(3)),
    sessionId: c.row.s,
    ts: c.row.t,
    role: c.row.r,
    snippet: snippetFor(c.row.x, terms),
    source: `${c.row.p}:${c.row.l}`,
    sourcePath: c.row.p,
    line: c.row.l,
    ...(opts.withText ? { text: c.row.x } : {}), // the whole row, for callers that judge it
    ...(context > 0 && all
      ? {
          context: all
            .slice(Math.max(0, c.idx - context), c.idx + context + 1)
            .filter((r) => r.p === c.row.p && r.l !== c.row.l)
            .map((r) => ({ role: r.r, line: r.l, text: r.x.replace(/\s+/g, " ").slice(0, 300) })),
        }
      : {}),
  }));
  return { hits, manifest, terms, scanned: candidates.length };
}
