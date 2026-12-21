// Dispatch-scoped ownership grants and role bindings. A dispatch prompt line
//
//     OWNERSHIP-GRANT: jen scripts/rooms/**
//
// grants that track that glob for the life of THAT dispatch and no other. Uses:
//   - PreToolUse(Task|Agent), main session only: parse the prompt, record the grant keyed by the
//     dispatch's tool_use_id (routed from pretool-dispatch — no extra process per tool call);
//   - PreToolUse(Write|Edit|Bash|PowerShell) inside the subagent: ownership-guard asks grantsFor();
//   - SubagentStop: clear that dispatch's grant and role (wired directly — one process per subagent end),
//     and, in the same process, file the subagent's `insight:` lines (scripts/auto-insights.mjs).
//
// DISPATCH IDENTITY. The PreToolUse(Task) payload carries tool_use_id + the prompt but not the
// agent id the subagent will get; the subagent's own tool calls carry agent_id (+ transcript_path)
// but not the parent tool_use_id. Claude Code joins the two in the subagent's sidecar
// `<session>/subagents/agent-<agent_id>.meta.json` ({ toolUseId, agentType, ... }), next to the
// session transcript. grantsFor() reads that file to map agent_id -> tool_use_id -> grant. Every
// failure (no agent_id, no transcript_path, no meta, no grant, expired) resolves to NO grant, so a
// grant can never leak to the main session or to another dispatch: it only ever narrows refusals
// for the one dispatch whose own sidecar names its tool_use_id.
//
// PARSING mirrors AUTHORED-BY (model-routing-gate.mjs): the token must be the WHOLE line, upper
// case, outside ``` / ~~~ fences. A mid-sentence or backticked mention declares nothing, and the
// documented placeholder form `OWNERSHIP-GRANT: <track> <glob>` is documentation, not a grant.
// A real grant line that does not parse (unknown track, wrong arity, absolute/`..`/wildcard-led
// glob) FAILS CLOSED: the dispatch is refused with the reason, rather than silently granting nothing.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  dispatchIdFor,
  dispatchRecord,
  GRANT_TTL_MS,
  GRANTS_DIR,
  grantFile,
  grantRoot,
  ID_RE,
  roleFile,
} from "../scripts/lib/ownership-dispatch.mjs";
import { TRACKS } from "../scripts/ownership.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { isImplRole } from "./implementer-brief.mjs";
import { isDeclaredReview } from "./model-routing-gate.mjs";

export { dispatchIdFor, GRANT_TTL_MS, GRANTS_DIR, grantRoot };
export { dispatchRefFor, roleBindingFor } from "../scripts/lib/ownership-dispatch.mjs";
export const GRANT_LINE_RE = /^[ \t]*OWNERSHIP-GRANT[ \t]*:(.*)$/;
const FENCE_RE = /^[ \t]*(?:```|~~~)/;

// A glob must name a scoped, project-relative subtree: forward slashes, no absolute/drive/UNC
// form, no `..`, and a LITERAL first segment (`**`, `*.gd`, `**/x` would grant everything).
export function globProblem(glob) {
  if (!glob) return "missing glob";
  if (glob.includes("\\")) return "use forward slashes";
  if (glob.startsWith("/") || /^[A-Za-z]:/.test(glob)) return "glob must be project-relative";
  const segs = glob.replace(/^\.\//, "").split("/");
  if (segs.some((s) => s === "..")) return "glob must not contain '..'";
  if (!segs[0] || /[*?[\]{}]/.test(segs[0])) return "glob must start with a literal directory";
  return null;
}

// glob -> RegExp: `**` spans segments, `*` and `?` stay within one. Nothing else is special.
export function globToRegExp(glob) {
  let re = "";
  const g = glob.replace(/^\.\//, "");
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

// { grants:[{track,glob}], errors:[string] } for one dispatch text.
export function parseGrantLines(text) {
  const grants = [];
  const errors = [];
  if (typeof text !== "string" || !text.includes("OWNERSHIP-GRANT")) return { grants, errors };
  let fenced = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (FENCE_RE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = GRANT_LINE_RE.exec(line);
    if (!m) continue;
    const body = m[1].trim();
    if (/<[^>]*>/.test(body)) continue; // the documented placeholder form, not a grant
    const parts = body.split(/[ \t]+/).filter(Boolean);
    const [track, glob] = parts;
    if (parts.length !== 2) errors.push(`"${line.trim()}": expected exactly <track> <glob>`);
    else if (!TRACKS.includes(track))
      errors.push(`"${line.trim()}": unknown track '${track}' (one of: ${TRACKS.join(", ")})`);
    else {
      const p = globProblem(glob);
      if (p) errors.push(`"${line.trim()}": ${p}`);
      else grants.push({ track, glob: glob.replace(/^\.\//, "") });
    }
  }
  return { grants, errors };
}

const isStr = (v) => typeof v === "string" && v.length > 0;
const fold = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
const deny = (why) => ({ block: true, reason: `BLOCKED (ownership-grant): ${why}` });

function pruneExpired(root, now) {
  try {
    for (const n of readdirSync(join(root, GRANTS_DIR))) {
      const p = join(root, GRANTS_DIR, n);
      if (now - statSync(p).mtimeMs > GRANT_TTL_MS) rmSync(p, { force: true });
    }
  } catch {
    /* nothing to prune */
  }
}

// PreToolUse(Task|Agent) core. Records the grant; refuses a malformed or unkeyable one.
export function recordGrant(payload, { root = grantRoot(), now = Date.now() } = {}) {
  if (!isDispatchTool(payload?.tool_name)) return { block: false };
  const ti = payload.tool_input ?? {};
  const { grants, errors } = parseGrantLines(`${ti.prompt ?? ""}\n${ti.description ?? ""}`);
  if (!grants.length && !errors.length) return { block: false };
  if (errors.length)
    return deny(`malformed OWNERSHIP-GRANT line(s) — nothing granted:\n  ${errors.join("\n  ")}`);
  if (payload.agent_id)
    return deny(
      "only the main session may issue OWNERSHIP-GRANT; a subagent cannot widen ownership.",
    );
  if (!isStr(payload.tool_use_id) || !ID_RE.test(payload.tool_use_id))
    return deny("the dispatch carries no tool_use_id, so the grant cannot be scoped to it.");
  if (!isStr(payload.session_id) || !isStr(payload.transcript_path))
    return deny("the dispatch carries no session_id/transcript_path to bind the grant to.");
  return saveRecord(payload, grantFile, { grants }, root, now);
}

// Classify once at dispatch. Both roles can carry ROLE: impl for engineering memory.
export function recordRoleBinding(payload, { root = grantRoot(), now = Date.now() } = {}) {
  if (!isDispatchTool(payload?.tool_name)) return { block: false };
  const ti = payload.tool_input ?? {};
  const reviewer = isDeclaredReview(ti);
  if (!reviewer && !isImplRole(ti.prompt)) return { block: false };
  if (!isStr(payload.tool_use_id) || !ID_RE.test(payload.tool_use_id)) return { block: false };
  if (!isStr(payload.session_id) || !isStr(payload.transcript_path)) return { block: false };
  const binding = reviewer ? { role: "reviewer" } : { track: "dev" };
  return saveRecord(payload, roleFile, binding, root, now);
}

function saveRecord(payload, file, fields, root, now) {
  pruneExpired(root, now);
  mkdirSync(join(root, GRANTS_DIR), { recursive: true });
  const rec = {
    toolUseId: payload.tool_use_id,
    sessionId: payload.session_id,
    transcriptPath: payload.transcript_path,
    ...fields,
    ts: new Date(now).toISOString(),
    expires: new Date(now + GRANT_TTL_MS).toISOString(),
  };
  writeFileSync(file(root, payload.tool_use_id), `${JSON.stringify(rec)}\n`);
  return { block: false, recorded: rec };
}

// The live grants for the dispatch THIS tool call runs in. [] whenever anything is uncertain.
export function grantsFor(payload, opts) {
  const rec = dispatchRecord(payload, grantFile, opts);
  if (!Array.isArray(rec?.grants)) return [];
  return rec.grants.filter(
    (g) => TRACKS.includes(g?.track) && typeof g.glob === "string" && !globProblem(g.glob),
  );
}

// True when every refusing track in an ownershipDecision verdict holds a grant covering the path.
export function excusedByGrants(verdict, paths, grants) {
  if (!verdict?.block || !grants?.length || !verdict.tracks?.length) return false;
  return verdict.tracks.every((t) =>
    grants.some((g) => g.track === t && paths.some((p) => globToRegExp(g.glob).test(p))),
  );
}

// The grant store is written by THIS hook only. A subagent tool call that names it — a Write/Edit/
// NotebookEdit path, or a shell command that mentions it at all (cp/mv/rm/sed/tee and scripts are
// not all parseable, so the spelling is enough) — is refused. The main session is unaffected.
const STORE_RE = /(?:^|[\\/])\.playdreams[\\/]var[\\/]state[\\/]ownership-grants(?:[\\/]|$)/i;
export function isGrantStoreWrite(payload, { root = grantRoot() } = {}) {
  if (!payload?.agent_id) return false;
  const ti = payload.tool_input ?? payload;
  const p = ti.file_path ?? ti.notebook_path;
  if (isStr(p)) {
    const abs = fold(p);
    const stores = [process.cwd(), root].map((r) => fold(join(r, GRANTS_DIR)));
    if (STORE_RE.test(p) || stores.some((st) => abs === st || abs.startsWith(st + sep)))
      return true;
  }
  return isStr(ti.command) && /ownership-grants/i.test(ti.command);
}

// SubagentStop: clear exactly the stopping dispatch's grant and role binding.
export function clearGrant(payload, { root = grantRoot() } = {}) {
  const toolUseId = dispatchIdFor(payload);
  if (!toolUseId) return false;
  rmSync(grantFile(root, toolUseId), { force: true });
  rmSync(roleFile(root, toolUseId), { force: true });
  return true;
}

// A grant sent by SendMessage is keyed by AGENT, not dispatch (ownership-grant-message.mjs, A12a).
export const msgGrantFile = (root, agentId) => join(root, GRANTS_DIR, `msg-agent-${agentId}.json`);
export function clearMessageGrant(payload, { root = grantRoot() } = {}) {
  const id = String(payload?.agent_id ?? "").replace(/^agent-/, "");
  if (!ID_RE.test(id)) return false;
  rmSync(msgGrantFile(root, id), { force: true });
  return true;
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson } = await import("./hook-io.mjs");
    const payload = await readStdinJson();
    // First duty (plan 1.1): a harness dispatch's return must carry its RESULT block. A block sends
    // the subagent back to work, so nothing below runs: its grant stays live, and insights and
    // lessons are filed at the stop that really ends it (handback-gate.mjs; it never loops).
    try {
      const { decideHandback, recordAttemptClaim } = await import("./handback-gate.mjs");
      const h = decideHandback(payload, { root: grantRoot() });
      await recordAttemptClaim(payload, h, dispatchIdFor(payload)); // Phase 2.3: the claim row
      if (h.action === "block") {
        process.stdout.write(`${JSON.stringify({ decision: "block", reason: h.reason })}\n`);
        process.exit(0);
      }
      if (h.action === "flag")
        process.stdout.write(`${JSON.stringify({ systemMessage: h.reason })}\n`);
    } catch {
      /* the hand-back check never fails SubagentStop */
    }
    try {
      clearGrant(payload);
      clearMessageGrant(payload);
    } catch {
      /* the TTL is the backstop */
    }
    // Same process, second duty (plan 3.7): file the subagent's `insight:` lines (untrusted text,
    // capped and stripped — auto-insights.mjs). Lazy import: only SubagentStop pays for it.
    const { fileSubagentInsights } = await import("../scripts/auto-insights.mjs");
    fileSubagentInsights(payload);
    // Third duty: stage the subagent's `lesson:` lines and marks — from its final message and from
    // any SubagentHandback report in its transcript. This is the ONLY point that sees a background
    // dispatch's result (its PostToolUse carries the launch receipt). The staging modules load only
    // when a text carries a marker (agent-lesson-hooks.mjs checks first).
    try {
      await (await import("../scripts/lib/agent-lesson-hooks.mjs")).onSubagentStop(payload);
    } catch {
      /* lesson capture never fails SubagentStop */
    }
    // Fourth + fifth duties: Civi's design-log merge (3.3) and a feature review's durable findings
    // (plan 8.1) — lib/stop-duties.mjs; never throws.
    const { runStopDuties } = await import("./lib/stop-duties.mjs");
    await runStopDuties(payload, { root: grantRoot(), toolUseId: dispatchIdFor(payload) });
  } catch {
    /* SubagentStop must never fail the session */
  }
  process.exit(0);
}
