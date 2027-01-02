// Knowledge rows (lessons and research findings) are no longer taken in: agents learn per project only.
// A harness from before the removal may still send them, so each row is answered as rejected and never
// stored; the reason lets that client move on instead of sending it again. The rows taken in earlier
// stay readable for the owner: GET /knowledge returns rows only, and /report carries one count.
export const KNOWLEDGE_PAGE = 200;
export const NOT_TAKEN = "the collector no longer takes lessons or findings";

/** The answer to an older client's `knowledge` array: one rejection per distinct eventId. */
export function refuseKnowledge(rows) {
  const ids = (Array.isArray(rows) ? rows : []).map((r) => (typeof r?.eventId === "string" ? r.eventId.slice(0, 128) : ""));
  return { accepted: [], duplicate: [], rejected: [...new Set(ids)].map((eventId) => ({ eventId, reason: NOT_TAKEN })) };
}

/** GET /knowledge: rows only, oldest first, KNOWLEDGE_PAGE per call with a `next` cursor. */
export async function listKnowledge(env, url, includeProcessed = false) {
  const after = Math.max(0, Number.parseInt(url.searchParams.get("after") || "0", 10) || 0);
  const hide = includeProcessed ? "" : " AND NOT EXISTS (SELECT 1 FROM processed_knowledge p WHERE p.fingerprint = knowledge.fingerprint)";
  const { results } = await env.DB.prepare(`SELECT id, event_id, received_day, envelope FROM knowledge WHERE id > ?${hide} ORDER BY id LIMIT ${KNOWLEDGE_PAGE + 1}`).bind(after).all();
  const page = results.slice(0, KNOWLEDGE_PAGE);
  return {
    rows: page.map((r) => ({ eventId: r.event_id, receivedDay: r.received_day, envelope: JSON.parse(r.envelope) })),
    next: results.length > KNOWLEDGE_PAGE ? page[page.length - 1].id : null,
  };
}

/** /report's single knowledge figure: unprocessed rows (null when the table is missing — a database
 * not yet migrated keeps /report working). Rows, never per-fingerprint counts. */
export async function knowledgePending(env) {
  try {
    const r = await env.DB.prepare("SELECT count(*) n FROM knowledge WHERE NOT EXISTS (SELECT 1 FROM processed_knowledge p WHERE p.fingerprint = knowledge.fingerprint)").first();
    return Number(r?.n ?? 0);
  } catch {
    return null;
  }
}
