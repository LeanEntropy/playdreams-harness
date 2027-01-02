// Stable identity for central telemetry (plan 0.6). Two ids, both stamped by code, never derived
// from a directory name or a line position alone:
//   projectId — a random UUID written ONCE into the project's scope-state.json (or, with no ledger,
//               var/state/project-id.json). Renames and same-named folders can never collide.
//   eventId   — a UUID stamped on every row when it is first appended. The collector ignores a
//               row whose eventId it already holds, so a re-send after a lost response adds 0.
// Rows written before this existed get a deterministic legacy id at send time:
//   sha256(projectId | stream | anchor | sha256(canonical row)), where the anchor is the line
//   number — or, for an insight, its fingerprint (unique per project, and stable across the queue
//   compaction that renumbers lines).
import { createHash, randomUUID } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolveRead, SCOPE_STATE, STATE_DIR } from "../paths.mjs";

export const newEventId = () => randomUUID();
export const PROJECT_ID_FILE = `${STATE_DIR}/project-id.json`;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/** Key-order-independent JSON, so the same row always hashes the same. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export function legacyEventId(projectId, stream, lineNo, row) {
  const anchor =
    stream === "insights" && row?.fingerprint ? `fp:${row.fingerprint}` : `line:${lineNo}`;
  return sha256(`${projectId}|${stream}|${anchor}|${sha256(canonicalJson(row))}`);
}

/** The row with an eventId: its own when it has one, else the deterministic legacy id. */
export const withEventId = (row, projectId, stream, lineNo) =>
  typeof row?.eventId === "string" && row.eventId
    ? row
    : { ...row, eventId: legacyEventId(projectId, stream, lineNo, row) };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isProjectId = (v) => typeof v === "string" && UUID_RE.test(v);

function readJsonText(fsLike, p) {
  try {
    const text = fsLike.readFileSync(p, "utf8");
    return { text, json: JSON.parse(text) };
  } catch {
    return null;
  }
}

// Write `next` only if the file still holds `text` (another writer — a gate stamp — may have saved
// the ledger since we read it; then we leave it alone and use a fresh read next time). Atomic.
function writeIfUnchanged(fsLike, p, text, next) {
  const now = readJsonText(fsLike, p);
  if (!now || now.text !== text) return false;
  const tmp = `${p}.${process.pid}.tmp`;
  fsLike.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  fsLike.renameSync(tmp, p);
  return true;
}

/** This project's id, or null when none is recorded yet. Never writes. */
// The standalone file wins when present: it exists only because the id was minted before the
// project had a ledger, and a ledger created later must not change the project's identity.
export function readProjectId(root = ".", { fsLike = nodeFs } = {}) {
  const f = readJsonText(fsLike, nodePath.join(root, PROJECT_ID_FILE))?.json;
  if (isProjectId(f?.projectId)) return f.projectId;
  const s = readJsonText(fsLike, resolveRead(nodePath.join(root, SCOPE_STATE)))?.json;
  return isProjectId(s?.projectId) ? s.projectId : null;
}

/**
 * The project's id, creating and recording it once if absent (the first sync backfills it).
 * null only when the ledger kept changing under us — the caller skips this sync rather than send
 * rows under an id that was never persisted.
 */
export function ensureProjectId(root = ".", { fsLike = nodeFs, uuid = randomUUID } = {}) {
  const ledger = resolveRead(nodePath.join(root, SCOPE_STATE));
  let raced = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const have = readProjectId(root, { fsLike });
    if (have) return have;
    const cur = readJsonText(fsLike, ledger);
    if (!cur?.json || typeof cur.json !== "object" || Array.isArray(cur.json)) break;
    const id = uuid();
    if (writeIfUnchanged(fsLike, ledger, cur.text, { ...cur.json, projectId: id })) return id;
    raced = true;
  }
  if (raced) return readProjectId(root, { fsLike }); // the ledger kept changing: try next sync
  // No usable ledger (absent or unreadable): the id lives in its own file.
  const id = uuid();
  const p = nodePath.join(root, PROJECT_ID_FILE);
  fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify({ projectId: id }, null, 2)}\n`);
  return id;
}

// PLAYDREAMS_PROJECT_ID (opt-in, the Keys page): the id uploads name this project by, in place of
// the random UUID, e.g. the game's name. Trimmed, 1-64 of letters, digits, space and `._-`; unique
// only within the uploader's PD account (the collector keys a project by account + id). It changes
// the wire id only: row eventIds stay derived from the recorded UUID, so dedup never moves.
export const PROJECT_ID_ENV = "PLAYDREAMS_PROJECT_ID";
const NAMED_ID = /^[A-Za-z0-9 ._-]{1,64}$/;

/** `{ projectId, named }` or, for an unusable value, `{ projectId: uuid, invalid: true }`. Pure. */
export function wireProjectId(uuid, env = {}) {
  const raw = env[PROJECT_ID_ENV];
  const v = typeof raw === "string" ? raw.trim() : "";
  if (!v) return { projectId: uuid, named: false };
  return NAMED_ID.test(v) ? { projectId: v, named: true } : { projectId: uuid, invalid: true };
}

/** The id this sync uploads under: the override from the resolved env layers, else `uuid`. Never throws. */
export async function uploadProjectId(root, uuid, warn = () => {}, env = { ...process.env }) {
  try {
    const { loadEnvInto } = await import("./env-layers.mjs");
    loadEnvInto(root, env, { warn: () => {} });
  } catch {
    /* a broken env layer: the OS env alone decides */
  }
  const w = wireProjectId(uuid, env);
  if (w.invalid)
    warn(
      `${PROJECT_ID_ENV} must be 1-64 letters, digits, spaces or . _ - ; using the random project id.`,
    );
  return w.projectId;
}
