// OWNERSHIP-GRANT sent to a RUNNING agent via SendMessage (insights A12a). ownership-grant.mjs keys a
// dispatch grant by the dispatch's tool_use_id; a message has no dispatch, so this keys by AGENT.
//
// WHAT THE PAYLOADS CARRY. PreToolUse(SendMessage), main session: tool_input.to (a teammate/agent
// NAME, or the agent's raw id, optionally followed by " [ref]") + tool_input.message, plus
// session_id / transcript_path. The runtime's sidecar <session>/subagents/agent-<id>.meta.json
// carries that agent's `name` (when it was given one); the agent's own later tool calls carry
// agent_id. So `to` -> id is resolved from the sidecars of THIS session only. The sidecar also
// carries the spawning dispatch's `toolUseId` and, once the agent completes, `finished: true`.
// Resolution: a raw id names its sidecar; a NAME must match exactly one unfinished sidecar — two
// live namesakes are AMBIGUOUS and refused (address one by its raw id). A finished recipient, or one
// whose sidecar carries no toolUseId (an in-process teammate), is refused. The record binds id +
// toolUseId + session + transcript, and every use re-reads the live sidecar: finished, or a
// different toolUseId (the id reused by another dispatch), voids the grant. Anything unresolvable
// FAILS CLOSED: the send is refused with the reason, never a silent no-op. Same parse rules as
// dispatch grants (whole line, upper case, outside fences).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { TRACKS } from "../scripts/ownership.mjs";
import {
  GRANT_TTL_MS,
  GRANTS_DIR,
  globProblem,
  grantRoot,
  msgGrantFile as msgFile,
  parseGrantLines,
} from "./ownership-grant.mjs";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const isStr = (v) => typeof v === "string" && v.length > 0;
const fold = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
const deny = (why) => ({ block: true, reason: `BLOCKED (ownership-grant): ${why}` });
const subagentsDir = (tp) =>
  basename(dirname(tp)) === "subagents"
    ? dirname(tp)
    : join(dirname(tp), basename(tp, ".jsonl"), "subagents");
const agentIdOf = (payload) => String(payload?.agent_id ?? "").replace(/^agent-/, "");

const readMeta = (dir, id) => {
  try {
    return JSON.parse(readFileSync(join(dir, `agent-${id}.meta.json`), "utf8"));
  } catch {
    return null;
  }
};

// `to` -> { id, meta } of the ONE agent it names in this session, or { error } saying why not.
export function resolveRecipient(to, transcriptPath) {
  const want = String(to ?? "")
    .replace(/\s*\[[^\]]*\]\s*$/, "")
    .trim();
  if (!want || !isStr(transcriptPath)) return { error: "no recipient" };
  const dir = subagentsDir(transcriptPath);
  const rawId = want.replace(/^agent-/, "");
  const rawMeta = ID_RE.test(rawId) ? readMeta(dir, rawId) : null;
  let hit = rawMeta ? { id: rawId, meta: rawMeta } : null;
  if (!hit) {
    const named = [];
    try {
      for (const n of readdirSync(dir)) {
        const m = /^agent-(.+)\.meta\.json$/.exec(n);
        const meta = m && ID_RE.test(m[1]) ? readMeta(dir, m[1]) : null;
        if (meta?.name === want) named.push({ id: m[1], meta });
      }
    } catch {
      /* no sidecars: unresolvable */
    }
    const live = named.filter((c) => c.meta.finished !== true);
    if (live.length > 1)
      return {
        error: `'${want}' is ambiguous — ${live.length} live agents carry that name (${live.map((c) => c.id).join(", ")}); address one by its raw agent id`,
      };
    hit = live[0] ?? named[0] ?? null;
  }
  if (!hit) return { error: `no subagent sidecar of this session names '${want}'` };
  if (hit.meta.finished === true) return { error: `agent ${hit.id} has finished` };
  if (!ID_RE.test(String(hit.meta.toolUseId ?? "")))
    return {
      error: `agent ${hit.id}'s sidecar carries no toolUseId, so the grant cannot be bound to its dispatch`,
    };
  return hit;
}

// PreToolUse(SendMessage) core. Records the grant for the recipient agent; refuses a bad one.
export function recordMessageGrant(payload, { root = grantRoot(), now = Date.now() } = {}) {
  if (payload?.tool_name !== "SendMessage") return { block: false };
  const ti = payload.tool_input ?? {};
  if (typeof ti.message !== "string") return { block: false };
  const { grants, errors } = parseGrantLines(ti.message);
  if (!grants.length && !errors.length) return { block: false };
  if (errors.length)
    return deny(`malformed OWNERSHIP-GRANT line(s) — nothing granted:\n  ${errors.join("\n  ")}`);
  if (payload.agent_id)
    return deny(
      "only the main session may issue OWNERSHIP-GRANT; a subagent cannot widen ownership.",
    );
  if (!isStr(payload.session_id) || !isStr(payload.transcript_path))
    return deny("the message carries no session_id/transcript_path to bind the grant to.");
  const r = resolveRecipient(ti.to, payload.transcript_path);
  if (r.error)
    return deny(
      `cannot resolve '${ti.to}' to one live agent of this session: ${r.error} — nothing granted.`,
    );
  const id = r.id;
  mkdirSync(join(root, GRANTS_DIR), { recursive: true });
  const rec = {
    agentId: id,
    toolUseId: r.meta.toolUseId,
    sessionId: payload.session_id,
    transcriptPath: payload.transcript_path,
    grants,
    ts: new Date(now).toISOString(),
    expires: new Date(now + GRANT_TTL_MS).toISOString(),
  };
  writeFileSync(msgFile(root, id), `${JSON.stringify(rec)}\n`);
  return { block: false, recorded: rec };
}

// The live message grants for the agent THIS tool call runs in. [] whenever anything is uncertain.
export function messageGrantsFor(payload, { root = grantRoot(), now = Date.now() } = {}) {
  const id = agentIdOf(payload);
  if (!ID_RE.test(id)) return [];
  try {
    const rec = JSON.parse(readFileSync(msgFile(root, id), "utf8"));
    if (rec?.agentId !== id || rec.sessionId !== payload.session_id) return [];
    const own = [payload.agent_transcript_path, payload.transcript_path].filter(isStr);
    const dir = fold(subagentsDir(rec.transcriptPath));
    if (!own.some((tp) => fold(subagentsDir(tp)) === dir)) return [];
    // The live sidecar must still be the dispatch the grant was sent to, and still running.
    const meta = readMeta(subagentsDir(rec.transcriptPath), id);
    if (!isStr(rec.toolUseId) || meta?.toolUseId !== rec.toolUseId || meta.finished === true)
      return [];
    const ts = Date.parse(rec.ts ?? "");
    const exp = Date.parse(rec.expires ?? "");
    if (!(ts <= now + 60_000) || !(exp - ts <= GRANT_TTL_MS) || !(now <= exp)) return [];
    return (rec.grants ?? []).filter(
      (g) => TRACKS.includes(g?.track) && typeof g.glob === "string" && !globProblem(g.glob),
    );
  } catch {
    return [];
  }
}
