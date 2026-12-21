// Skill-nomination attachments on insight rows (migration 009). A nominated SKILL.md body is
// UNTRUSTED content: every install holds the shared ingest key, so the client's own checks prove
// nothing here. Each attachment is re-checked on ingest (kind, name, byte length, sha256 recomputed
// with Web Crypto) and stored as '' when any check fails; the insight row itself is always stored.
// GET /attachment (owner key) returns EVERY row carrying the fingerprint, each with its project_id
// and event_id, because a fingerprint is client-controlled and two rows may claim the same one.

export const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_NAME_CHARS = 64;
export const MAX_BODY_BYTES = 16384;
export const MAX_ROWS = 50;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The column value for one insight: the checked attachment's JSON, or '' (absent or rejected). */
export async function attachmentColumn(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "";
  const { kind, name, sha256, bytes, body } = a;
  if (kind !== "skill-nomination") return "";
  if (typeof name !== "string" || name.length > MAX_NAME_CHARS || !NAME_RE.test(name)) return "";
  if (typeof body !== "string" || typeof sha256 !== "string") return "";
  const raw = new TextEncoder().encode(body);
  if (raw.length > MAX_BODY_BYTES || bytes !== raw.length) return "";
  if (hex(await crypto.subtle.digest("SHA-256", raw)) !== sha256) return "";
  return JSON.stringify({ kind, name, sha256, bytes, body });
}

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

/** `{fingerprint, rows}` for GET /attachment, or `{error}` when the fingerprint is missing. */
export async function getAttachment(env, url) {
  const fingerprint = (url.searchParams.get("fingerprint") || "").slice(0, 128);
  if (!fingerprint) return { error: "fingerprint is required" };
  const eventId = (url.searchParams.get("event_id") || "").slice(0, 128);
  const sql = `SELECT event_id, project_id, project, ts, category, observation, attachment FROM insights WHERE fingerprint = ? AND COALESCE(attachment, '') != ''${eventId ? " AND event_id = ?" : ""} ORDER BY ts, id LIMIT ${MAX_ROWS}`;
  const stmt = env.DB.prepare(sql);
  const { results } = await (eventId ? stmt.bind(fingerprint, eventId) : stmt.bind(fingerprint)).all();
  const rows = results.map((r) => ({ ...r, attachment: parse(r.attachment) }));
  return { fingerprint, rows };
}
