// The dedicated Jen session: open, close and status, shared by the CLI (studio-jen.mjs) and the MCP
// tools (playdreams-mcp/jen-tools.mjs). One per repository; state under the studio home
// (lib/studio-jen-state.mjs). Open writes a one-time ticket and a tab script, then opens a terminal
// window (lib/terminal-plan.mjs) whose script runs the wrapper (studio-jen-run.mjs), which claims
// the ticket and starts claude. Close kills only what the wrapper leased (lib/proc-lease.mjs): the
// claude child first, then the wrapper if it outlives the grace; never a tab shell, never a process
// matched by name. The permission mode is never bypass unless studio.jen.allowBypass is set.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { channelPushEnabled, readConfig } from "../playdreams-mcp/config.mjs";
import { spawn } from "./env-child.mjs";
import { launchMode, readMode } from "./permission-mode.mjs";
import { readIdentity } from "./proc-identity.mjs";
import { checkLease, closeLease, readLeases, removeLease } from "./proc-lease.mjs";
import { studioHomeOf } from "./studio-host-live.mjs";
import {
  jenDir,
  readState,
  resumeChoice,
  TICKET_TTL_MS,
  withLock,
  writeTicket,
} from "./studio-jen-state.mjs";
import { spawnCandidate, terminalPlan, tmuxSessionName } from "./terminal-plan.mjs";
import { ps1Script, shScript, writeTabScript } from "./terminal-script.mjs";

export const WRAPPER_KIND = "studio-jen-wrapper";
export const CLAUDE_KIND = "studio-jen-claude";
export const START_PROMPT = "/jen Start the dedicated studio session.";
export const REOPEN_PROMPT = "/jen This window was reopened: catch up with chat_read.";
const WRAPPER = fileURLToPath(new URL("../studio-jen-run.mjs", import.meta.url));

export const JEN_DEFAULTS = Object.freeze({
  offerOnStudioOpen: true,
  terminal: "auto",
  permissionMode: "match",
  allowBypass: false,
  ownsChat: true,
  rearmAtCap: true,
  title: "Jen - Art Studio",
  briefFile: null,
});

/** studio.jen with defaults; unknown keys are ignored. */
export function jenConfig(config = {}) {
  const j = config?.studio?.jen && typeof config.studio.jen === "object" ? config.studio.jen : {};
  const out = { ...JEN_DEFAULTS };
  for (const k of Object.keys(JEN_DEFAULTS)) if (k in j) out[k] = j[k];
  if (typeof out.title !== "string" || !/^[\w .,()-]{1,60}$/.test(out.title))
    out.title = JEN_DEFAULTS.title;
  return out;
}

/** The only permission modes a Jen launch may carry (launchMode picks one; bypass needs allowBypass). */
export const JEN_MODES = Object.freeze(["default", "acceptEdits", "plan", "bypassPermissions"]);
const ID_RE = /^(?!-)[A-Za-z0-9_-]{1,128}$/;

/** Why `id` cannot be a claude session/resume id, or null. A UUID passes; a leading "-" never does. */
export function idProblem(id, what = "session id") {
  if (typeof id === "string" && ID_RE.test(id)) return null;
  const shown = JSON.stringify(String(id)).slice(0, 80);
  return `invalid ${what} ${shown}: use a UUID or 1-128 of A-Z a-z 0-9 _ - (not starting with "-")`;
}

/**
 * The argv after the launcher's own channel pair: session, mode, the fixed prompt last. Each value
 * is bound to its flag as one token (`--resume=<id>`), and is validated: a bad id or mode throws.
 */
export function jenArgv({ sessionId, resumeId, mode, reopen = false }) {
  const bad = resumeId ? idProblem(resumeId, "resume id") : idProblem(sessionId);
  if (bad) throw new Error(bad);
  if (mode && !JEN_MODES.includes(mode)) throw new Error(`invalid permission mode "${mode}"`);
  const out = [resumeId ? `--resume=${resumeId}` : `--session-id=${sessionId}`];
  if (mode) out.push(`--permission-mode=${mode}`);
  out.push(reopen || resumeId ? REOPEN_PROMPT : START_PROMPT);
  return out;
}

/** Why a ticket's argv is not exactly what jenArgv builds, or null (the wrapper checks it). */
export function jenArgvProblem(argv) {
  if (!Array.isArray(argv) || argv.length < 2 || argv.length > 3) return "malformed launch argv";
  const m = /^--(resume|session-id)=(.*)$/s.exec(String(argv[0]));
  if (!m) return "launch argv must start with --resume=<id> or --session-id=<id>";
  const bad = idProblem(m[2], m[1] === "resume" ? "resume id" : "session id");
  if (bad) return bad;
  if (argv.length === 3) {
    const pm = /^--permission-mode=(.*)$/s.exec(String(argv[1]));
    if (!pm || !JEN_MODES.includes(pm[1])) return `invalid permission mode in "${argv[1]}"`;
  }
  const prompt = argv[argv.length - 1];
  if (prompt !== START_PROMPT && prompt !== REOPEN_PROMPT)
    return "launch argv must end with the fixed prompt";
  return null;
}

const leaseOf = (home, kind, id) =>
  readLeases(home, { kind }).leases.find((l) => String(l.id) === String(id)) ?? null;

/**
 * → { state, generation, sessionId?, transcriptPath?, pid?, permission?, push?, line }. States:
 * absent, starting, waiting (claude runs; its studio link is not up yet, or an MCP prompt holds
 * it: cannot tell), live (a verified jen link is registered: `linked`), exited, stale (a lease
 * that cannot be verified).
 */
export function jenStatus(root, { linked = false, now = Date.now, check = checkLease } = {}) {
  const home = studioHomeOf(root);
  const r = readState(root);
  if (!r.ok) return { state: "stale", error: r.error, line: `Jen: ${r.error}` };
  const s = r.state;
  const base = {
    generation: s.generation,
    sessionId: s.observed?.sessionId ?? s.active?.sessionId ?? null,
    transcriptPath: s.observed?.transcriptPath ?? null,
    permission: s.permission ?? null,
  };
  const claude = s.active ? leaseOf(home, CLAUDE_KIND, s.generation) : null;
  if (claude) {
    const v = check(claude);
    if (v === "owned") {
      // Live: the host verified her link, or her own SessionStart verified the launch credential.
      const started = s.observed?.verifiedAt && s.observed.generation === s.generation;
      const state = linked || started ? "live" : "waiting";
      return { state, ...base, pid: claude.pid, line: `Jen is ${state} (pid ${claude.pid}).` };
    }
    if (v === "unverifiable")
      return { state: "stale", ...base, line: "Jen's process cannot be verified." };
  }
  if (s.pending && now() <= s.pending.expiresAt + 30_000 && s.pending.generation === s.generation)
    return { state: "starting", ...base, line: "Jen's window is opening." };
  if (!s.generation) return { state: "absent", ...base, line: "No dedicated Jen session." };
  return { state: "exited", ...base, line: "Jen's session has ended." };
}

/**
 * Open (or reopen) Jen's window. `caller` = { claudePid, identity } of the opening session (its
 * recorded permission mode is matched). → { ok, state, generation?, argv?, script?, terminal?,
 * permission?, error? }. `dryRun` writes nothing and starts nothing.
 */
export async function jenOpen(
  root,
  {
    caller = {},
    resumeId = null,
    dryRun = false,
    config = readConfig(root),
    platform = process.platform,
    env = process.env,
    now = Date.now,
    spawnImpl = spawn,
    resolve,
    node = process.execPath,
  } = {},
) {
  const home = studioHomeOf(root);
  const cfg = jenConfig(config);
  const st = jenStatus(root, { now });
  if (["live", "waiting", "starting"].includes(st.state) && !dryRun)
    return { ok: true, already: true, ...st };
  if (st.state === "stale" && st.error) return { ok: false, error: st.error };
  const rec = caller.claudePid
    ? readMode(root, caller.claudePid, { identity: caller.identity })
    : null;
  const perm = launchMode(cfg, rec);
  if (perm.refused) return { ok: false, error: perm.reason };
  const push = channelPushEnabled(config);
  if (resumeId != null && idProblem(resumeId, "resume id"))
    return { ok: false, error: idProblem(resumeId, "resume id") };
  const pick = resumeChoice(readState(root).state?.observed, {
    resumeId,
    exited: st.state === "exited",
    env,
  });
  const { resume, resumeDropped } = pick;
  const sessionId = resume ? null : randomUUID();
  let argv;
  try {
    argv = jenArgv({ sessionId, resumeId: resume, mode: perm.mode });
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const permission = { requested: cfg.permissionMode, source: perm.source, mode: perm.mode };
  if (perm.reason) permission.reason = perm.reason;
  const fields = { title: cfg.title, cwd: home, node, wrapper: WRAPPER, ticket: "<ticket>" };
  if (dryRun) {
    const script = (platform === "win32" ? ps1Script : shScript)(fields);
    const plan = terminalPlan({
      platform,
      script: "<tab script>",
      title: cfg.title,
      cwd: home,
      terminal: cfg.terminal,
      env,
      resolve,
      session: tmuxSessionName(home, st.generation + 1),
    });
    return {
      ok: true,
      dryRun: true,
      push,
      argv,
      permission,
      script,
      terminal: plan,
      ...(resumeDropped && { resumeDropped }),
    };
  }
  let ticket = null;
  const lock = withLock(root, (s) => {
    const generation = s.generation + 1;
    ticket = writeTicket(root, { generation, argv, channel: push, cwd: home }, { now });
    const next = { ...s, generation, permission, closing: null, active: null };
    next.pending = { ticketId: ticket.id, generation, expiresAt: now() + TICKET_TTL_MS };
    next.orchestrator = caller.claudePid
      ? { claudePid: caller.claudePid, identity: caller.identity ?? null }
      : null;
    if (sessionId) next.observed = { generation, sessionId, transcriptPath: null };
    return { state: next, result: generation };
  });
  if (!lock.ok) return { ok: false, error: lock.error };
  const script = writeTabScript(
    `${jenDir(root)}/tab`,
    { ...fields, ticket: ticket.id },
    { platform },
  );
  const plan = terminalPlan({
    platform,
    script,
    title: cfg.title,
    cwd: home,
    terminal: cfg.terminal,
    env,
    resolve,
    session: tmuxSessionName(home, lock.result),
  });
  const tried = [];
  for (const c of plan.candidates) {
    const r = await spawnCandidate(spawnImpl, c, home);
    if (r.ok)
      return {
        ok: true,
        state: "starting",
        generation: lock.result,
        push,
        argv,
        permission,
        terminal: c.name,
        ...(resumeDropped && { resumeDropped }),
      };
    tried.push(`${c.name}: ${r.error}`);
  }
  const why = plan.error ?? `no terminal started (${tried.join("; ")})`;
  return {
    ok: false,
    generation: lock.result,
    error: why,
    manual: `node "${WRAPPER}" ${ticket.id}`,
  };
}

/**
 * Close Jen: mark the generation closing (the wrapper then exits without a pause), kill the leased
 * claude child, then the wrapper if it is still up. → { ok, closed: [{ kind, verdict }], line }.
 */
export async function jenClose(root, { closeFn = closeLease, now = Date.now } = {}) {
  const home = studioHomeOf(root);
  const mark = withLock(root, (s) => {
    if (!s.active && !s.pending) return { result: null };
    return { state: { ...s, closing: s.generation, pending: null }, result: s.generation };
  });
  if (!mark.ok) return { ok: false, error: mark.error };
  if (mark.result == null)
    return { ok: true, closed: [], line: "No dedicated Jen session is running." };
  const gen = mark.result;
  const closed = [];
  for (const kind of [CLAUDE_KIND, WRAPPER_KIND]) {
    const l = leaseOf(home, kind, gen);
    if (!l) continue;
    const r = await closeFn(l);
    if (r.verdict !== "unverifiable") removeLease(home, kind, l.id);
    closed.push({ kind, pid: l.pid, verdict: r.verdict });
  }
  withLock(root, (s) => {
    if (s.generation !== gen) return {};
    const entry = {
      generation: gen,
      sessionId: s.observed?.sessionId ?? null,
      transcriptPath: s.observed?.transcriptPath ?? null,
      closedAt: new Date(now()).toISOString(),
    };
    return { state: { ...s, active: null, history: [...s.history, entry] } };
  });
  const kept = closed.filter((c) => c.verdict === "unverifiable");
  const line = kept.length
    ? `Jen's process ${kept.map((c) => c.pid).join(", ")} could not be verified: left running.`
    : "Jen's session was closed.";
  return { ok: true, closed, line };
}

export { readIdentity };
