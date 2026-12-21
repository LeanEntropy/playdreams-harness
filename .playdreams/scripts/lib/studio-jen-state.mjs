// The dedicated Jen session's state (one per repository, under the studio home):
//   .playdreams/var/state/studio/jen/session.json — generation, pending ticket, active leases and
//     credential hash, the observed session id + transcript, history (≤10), the orchestrator that
//     opened her, the permission decision, the last decline.
//   .../jen/lock — an exclusive lock file { pid, at }; taken over only when its holder is dead, or,
//     unreadable or malformed, once it is LOCK_STALE_MS old.
//   .../jen/tickets/<id>.json — a one-time launch ticket (mode 0600, 120 s TTL, 32-byte credential).
// Every change runs under the lock and bumps nothing it did not mean to: a writer passes the
// generation it read, and a mismatch changes nothing (CAS). A corrupt state file stops every change
// ("nothing was changed") until it is fixed or removed by hand. Node builtins only; never spawns.
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pidAlive, STUDIO_DIR_REL, studioHomeOf } from "./studio-host-live.mjs";

export const JEN_REL = `${STUDIO_DIR_REL}/jen`;
export const TICKET_TTL_MS = 120_000;
export const HISTORY_MAX = 10;
const TICKET_RE = /^[a-f0-9]{16}$/;

export const jenDir = (root) => join(studioHomeOf(root), JEN_REL);
const stateFile = (root) => join(jenDir(root), "session.json");
const lockFile = (root) => join(jenDir(root), "lock");
const ticketFile = (root, id) => join(jenDir(root), "tickets", `${id}.json`);

export const emptyState = () => ({ v: 1, generation: 0, history: [] });
export const credentialHash = (cred) => createHash("sha256").update(String(cred)).digest("hex");

/** → { ok: true, state } | { ok: false, error } (a corrupt file; a missing one is the empty state). */
export function readState(root) {
  let text;
  try {
    text = readFileSync(stateFile(root), "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { ok: true, state: emptyState() };
    return { ok: false, error: `unreadable: ${e?.message ?? e}` };
  }
  try {
    const s = JSON.parse(text);
    if (s?.v !== 1 || !Number.isSafeInteger(s.generation) || !Array.isArray(s.history))
      throw new Error("not a Jen session state");
    return { ok: true, state: s };
  } catch (e) {
    return { ok: false, error: `${stateFile(root)} is corrupt (${e.message}): fix or remove it` };
  }
}

function writeAtomic(file, text, mode) {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, mode ? { mode } : undefined);
  renameSync(tmp, file);
}

/** An unreadable or malformed lock counts as held until it is this old (a writer died mid-write). */
export const LOCK_STALE_MS = 30_000;

/** → { text, mtimeMs } of the lock, or null when it is gone. */
function lockSnapshot(file) {
  try {
    return { text: readFileSync(file, "utf8"), mtimeMs: statSync(file).mtimeMs };
  } catch {
    return null;
  }
}

function parseHolder(text) {
  try {
    const h = JSON.parse(text);
    return Number.isSafeInteger(h?.pid) && h.pid > 0 ? h : null;
  } catch {
    return null;
  }
}

/** May the lock be taken over? A parseable lock: only when its holder is dead. Else: only when old. */
function stealable(snap, { isAlive, now }) {
  const holder = parseHolder(snap.text);
  if (holder) return !isAlive(holder.pid);
  return now() - snap.mtimeMs >= LOCK_STALE_MS;
}

function acquire(root, { isAlive = pidAlive, now = Date.now, afterCreate } = {}) {
  mkdirSync(jenDir(root), { recursive: true });
  const file = lockFile(root);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      let written = false;
      try {
        afterCreate?.();
        writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date(now()).toISOString() }));
        written = true;
      } finally {
        closeSync(fd);
        if (!written) rmSync(file, { force: true });
      }
      return true;
    } catch (e) {
      if (e?.code !== "EEXIST") return false;
      const snap = lockSnapshot(file);
      if (!snap) continue;
      if (!stealable(snap, { isAlive, now })) return false;
      // Re-read right before removing: a lock that changed meanwhile belongs to someone new.
      const again = lockSnapshot(file);
      if (!again) continue;
      if (again.text !== snap.text || again.mtimeMs !== snap.mtimeMs) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

/**
 * Run `fn(state)` under the lock. `fn` returns { state?, result }: a returned state is written only
 * when `expect` (a generation) is unset or still current. → { ok, result?, error? }.
 */
export function withLock(root, fn, { expect, isAlive, now, afterCreate } = {}) {
  if (!acquire(root, { isAlive, now, afterCreate }))
    return { ok: false, error: "busy: another change runs" };
  try {
    const r = readState(root);
    if (!r.ok) return { ok: false, error: `nothing was changed: ${r.error}` };
    if (expect !== undefined && r.state.generation !== expect)
      return { ok: false, error: "nothing was changed: the session changed meanwhile, retry" };
    const out = fn(r.state) ?? {};
    if (out.state) {
      if (out.state.history?.length > HISTORY_MAX)
        out.state.history = out.state.history.slice(-HISTORY_MAX);
      writeAtomic(stateFile(root), `${JSON.stringify(out.state, null, 2)}\n`);
    }
    return { ok: true, result: out.result };
  } catch (e) {
    return { ok: false, error: `nothing was changed: ${e?.message ?? e}` };
  } finally {
    rmSync(lockFile(root), { force: true });
  }
}

/** A new ticket (written 0600). → { id, credential, ...fields }. */
export function writeTicket(root, fields, { now = Date.now } = {}) {
  const t = {
    id: randomBytes(8).toString("hex"),
    credential: randomBytes(32).toString("hex"),
    expiresAt: now() + TICKET_TTL_MS,
    ...fields,
  };
  writeAtomic(ticketFile(root, t.id), JSON.stringify(t), 0o600);
  return t;
}

/** Read and delete ticket `id` (one use). → the ticket, or { error }. Never throws. */
export function takeTicket(root, id, { now = Date.now } = {}) {
  if (!TICKET_RE.test(String(id))) return { error: "not a ticket id" };
  let t;
  try {
    t = JSON.parse(readFileSync(ticketFile(root, id), "utf8"));
  } catch {
    return { error: "no such ticket (already used or never written)" };
  } finally {
    rmSync(ticketFile(root, id), { force: true });
  }
  if (!t || t.id !== id) return { error: "not a ticket" };
  if (!(now() <= t.expiresAt)) return { error: "the ticket expired: open Jen again" };
  return t;
}

/**
 * True only when Claude Code positively no longer has conversation `sessionId`: the recorded
 * transcript is missing AND no `<id>.jsonl` sits under the config dir's projects/ (CLAUDE_CONFIG_DIR,
 * else ~/.claude). With no recorded path and no projects/ to look in it cannot tell: false, so a
 * resume is never dropped on a guess. `claude --resume=<gone id>` fails in Jen's new window.
 */
export function claudeTranscriptGone(sessionId, transcriptPath, { env = process.env } = {}) {
  if (transcriptPath && existsSync(transcriptPath)) return false;
  const projects = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  let dirs;
  try {
    dirs = readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return Boolean(transcriptPath);
  }
  return !dirs.some((d) => existsSync(join(projects, d.name, `${sessionId}.jsonl`)));
}

/**
 * Which conversation Jen's window resumes: `resumeId` when the caller names one (their choice, used
 * as given), else her saved one after an exit. A saved one Claude Code no longer has would fail
 * `--resume` silently in the new window, so it is dropped for a fresh session and reported.
 * → { resume: id | null, resumeDropped?: { sessionId, line } }
 */
export function resumeChoice(observed, { resumeId = null, exited = false, env } = {}) {
  if (resumeId != null) return { resume: resumeId };
  const saved = observed?.sessionId ?? null;
  if (!exited || !saved) return { resume: null };
  if (!claudeTranscriptGone(saved, observed?.transcriptPath ?? null, { env }))
    return { resume: saved };
  const line = `Jen's last conversation (${saved}) no longer exists: starting a fresh session.`;
  return { resume: null, resumeDropped: { sessionId: saved, line } };
}
