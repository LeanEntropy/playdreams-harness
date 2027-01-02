// Shared by the grant hook and the writer resolver. Keep lookup independent of the hook's
// prompt classifiers and of ownership.mjs, which the hook imports for the track registry.
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { STATE_DIR } from "../paths.mjs";

export const GRANTS_DIR = `${STATE_DIR}/ownership-grants`;
export const GRANT_TTL_MS = 6 * 60 * 60 * 1000;
export const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// Grant files live with the PROJECT the session runs in, so the main session (which records) and a
// subagent working in a worktree (which reads) agree on one location.
export const grantRoot = () => process.env.HARNESS_PROJECT_DIR || process.cwd();

const isStr = (v) => typeof v === "string" && v.length > 0;
const fold = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
export const grantFile = (root, toolUseId) => join(root, GRANTS_DIR, `${toolUseId}.json`);
// A dot cannot occur in a dispatch ID. A binding can never replace a grant, in either order.
export const roleFile = (root, toolUseId) => join(root, GRANTS_DIR, `${toolUseId}.role.json`);

// The runtime's subagents/ dir for a transcript path (main transcript or a subagent's own).
const subagentsDir = (tp) =>
  basename(dirname(tp)) === "subagents"
    ? dirname(tp)
    : join(dirname(tp), basename(tp, ".jsonl"), "subagents");

// agent_id -> { toolUseId, dir } of the dispatch that spawned it, via the runtime's meta sidecar.
export function dispatchRefFor(payload) {
  const id = String(payload?.agent_id ?? "").replace(/^agent-/, "");
  if (!ID_RE.test(id)) return null;
  for (const tp of [payload.agent_transcript_path, payload.transcript_path]) {
    if (!isStr(tp)) continue;
    const dir = subagentsDir(tp);
    try {
      const meta = JSON.parse(readFileSync(join(dir, `agent-${id}.meta.json`), "utf8"));
      if (isStr(meta.toolUseId) && ID_RE.test(meta.toolUseId))
        return { toolUseId: meta.toolUseId, dir };
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}
export const dispatchIdFor = (payload) => dispatchRefFor(payload)?.toolUseId ?? null;

// A record counts only when it is bound to THIS dispatch (the sidecar's tool_use_id), THIS session
// and the transcript whose subagents/ dir holds that sidecar, and its clock is sane. Honest-mistake
// prevention with fail-closed defaults, not crypto: the store itself is write-protected from
// subagents (isGrantStoreWrite), and anything that does not check out grants nothing.
const CLOCK_SKEW_MS = 60 * 1000;
function recordValid(rec, ref, payload, now) {
  if (!rec || rec.toolUseId !== ref.toolUseId) return false;
  if (!isStr(rec.sessionId) || rec.sessionId !== payload.session_id) return false;
  if (!isStr(rec.transcriptPath) || fold(subagentsDir(rec.transcriptPath)) !== fold(ref.dir))
    return false;
  const ts = Date.parse(rec.ts ?? "");
  const exp = Date.parse(rec.expires ?? "");
  if (!Number.isFinite(ts) || !Number.isFinite(exp)) return false;
  if (ts > now + CLOCK_SKEW_MS || exp - ts > GRANT_TTL_MS || now > exp) return false;
  return true;
}

export function dispatchRecord(payload, file, { root = grantRoot(), now = Date.now() } = {}) {
  const ref = dispatchRefFor(payload);
  if (!ref) return null;
  try {
    const rec = JSON.parse(readFileSync(file(root, ref.toolUseId), "utf8"));
    return recordValid(rec, ref, payload, now) ? rec : null;
  } catch {
    return null;
  }
}

export function roleBindingFor(payload, opts) {
  const rec = dispatchRecord(payload, roleFile, opts);
  if (rec?.role === "reviewer" && rec.track === undefined) return { role: "reviewer" };
  if (rec?.track === "dev" && rec.role === undefined) return { track: "dev" };
  return null;
}
