// Budget requests: an agent ASKS for a looser limit; only a human applies it. A request records the
// change, the old raw value of every key it touches, who asked, why and when. It expires after 24h,
// applies once, and is refused when the config moved since it was asked (stale old value). The
// audit log (append-only JSONL) is the budget history: every applied change (an approved request,
// or a direct Settings or chat edit: one line per key, `key` set) and every request event
// (`event` requested / superseded / declined / deleted / expired: one per request, `changes` set).
// One pending request per key: a new one supersedes the old. `askedBy` comes from provenance, never
// the reason; the trigger (chat id / prompt time) can never approve its own request (SAME_MESSAGE).
// Decline = the human said no (state "rejected"); Delete = the human removed a stale or mistaken
// request from the pending list (state "deleted"). Neither touches the config.
// Files live in the gitignored studio store (.playdreams/var/jen/sprite-studio/); the agent-facing
// guard (hooks/budget-guard.mjs) denies tool writes to them and to costLedger raises.
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUDGET_FIELDS,
  configLimit,
  raisedKeys,
  rawOf,
  readConfig,
  validateChanges,
  withBudgetLock,
  withChanges,
  writeCostLedger,
} from "./budget-settings.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

export const REQUESTS_FILE = "budget-requests.json";
export const AUDIT_FILE = "budget-audit.jsonl";
export const REQUEST_TTL_MS = 24 * 60 * 60_000;
export const REQUEST_ID_RE = /^bgt_[0-9a-f]{16}$/;
const MAX_REQUESTS = 200;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const dir = (repoRoot) => storeRoot(repoRoot);
export const requestsPath = (repoRoot) => join(dir(repoRoot), REQUESTS_FILE);
export const auditPath = (repoRoot) => join(dir(repoRoot), AUDIT_FILE);

function readAll(repoRoot) {
  try {
    const v = JSON.parse(readFileSync(requestsPath(repoRoot), "utf8"));
    return Array.isArray(v?.requests) ? v.requests : [];
  } catch {
    return [];
  }
}

function writeAll(repoRoot, requests) {
  mkdirSync(dir(repoRoot), { recursive: true });
  const file = requestsPath(repoRoot);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ requests: requests.slice(-MAX_REQUESTS) }, null, 2)}\n`);
  renameSync(tmp, file);
}

// The ONE interprocess lock every costLedger read-modify-write takes (budget-settings.mjs).
const locked = withBudgetLock;

/** A request's status at `now`: its stored state, or "expired" for a pending one past its time. */
export const statusOf = (r, now) =>
  r.state === "pending" && now > Date.parse(r.expiresAt) ? "expired" : r.state;

export function appendAudit(repoRoot, entry, now = new Date()) {
  mkdirSync(dir(repoRoot), { recursive: true });
  appendFileSync(auditPath(repoRoot), `${JSON.stringify({ at: now.toISOString(), ...entry })}\n`);
}

function readLines(repoRoot) {
  let text = "";
  try {
    text = readFileSync(auditPath(repoRoot), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const l of text.split("\n")) {
    try {
      if (l) out.push(JSON.parse(l));
    } catch {}
  }
  return out;
}

/** The last `limit` applied changes (one per key), oldest first. */
export const readAudit = (repoRoot, limit = 20) =>
  readLines(repoRoot)
    .filter((a) => typeof a.key === "string")
    .slice(-limit);

export const HISTORY_MAX = 500;
/**
 * The budget history, newest first: { entries, total }. Each entry has `event`: approved | edited
 * (applied changes; a line written before events existed reads as one of them by its requestId)
 * or requested | declined | deleted | expired.
 */
export function readHistory(repoRoot, { limit = 20, offset = 0 } = {}) {
  const all = readLines(repoRoot).map((a) =>
    a.event ? a : { ...a, event: a.requestId ? "approved" : "edited" },
  );
  const n = Math.min(Math.max(1, Math.floor(Number(limit) || 20)), HISTORY_MAX);
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return { entries: all.reverse().slice(from, from + n), total: all.length };
}

/** A request event in the history: the request's change, who asked and who decided. */
const requestEvent = (r, event, extra = {}) => ({
  event,
  requestId: r.id,
  changes: r.changes,
  from: r.from,
  fromEffective: r.fromEffective,
  reason: r.reason,
  requester: r.requester,
  askedBy: r.askedBy ?? null,
  filedVia: r.filedVia ?? null,
  ...extra,
});

/** Read-modify-write the request list under the one lock; `fn(all)` → true when it changed it. */
export function editRequests(repoRoot, fn) {
  return locked(repoRoot, () => {
    const all = readAll(repoRoot);
    const changed = fn(all);
    if (changed) writeAll(repoRoot, all);
    return changed;
  });
}

/** Mark every pending request past its time "expired" and record it once. → how many. */
export function expireStale(repoRoot, now = new Date()) {
  const due = (all) =>
    all.filter((r) => statusOf(r, now.getTime()) === "expired" && r.state === "pending");
  if (!due(readAll(repoRoot)).length) return 0;
  return locked(repoRoot, () => {
    const all = readAll(repoRoot);
    const hit = due(all);
    for (const r of hit) {
      Object.assign(r, { state: "expired", decidedAt: r.expiresAt });
      appendAudit(repoRoot, requestEvent(r, "expired", { actor: "system", route: "expiry" }), now);
    }
    if (hit.length) writeAll(repoRoot, all);
    return hit.length;
  });
}

// human = an artist chat message; session = a turn of the human's terminal session (not proof the
// person asked for this raise); unverified = a terminal we cannot prove is a person; agent = default.
const ASKED_BY = new Set(["human", "session", "unverified", "agent"]);
/**
 * Record a pending first budget or raise. `changes` { key: number | null } must enable spending
 * or loosen a limit. Provenance comes from the CALLER's own evidence
 * (budget-provenance.mjs: the artist chat message or human prompt that triggered it), never from
 * the reason text: `askedBy` { by: human | session | unverified | agent, surface?, agent? }, `trigger` (the triggering
 * message: { kind: chat, chatId } | { kind: prompt, pid, promptAt }; it can never approve), and
 * `filedVia`. One pending request per limit: a pending one touching any of these keys is
 * superseded (recorded in the history), never stacked. → the request (+ `supersedes`).
 */
export function createRequest(repoRoot, o) {
  const { changes, reason, requester, askedBy, trigger, filedVia, now = new Date() } = o;
  const valid = validateChanges(changes);
  const why = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  if (!why) throw fail(400, "NO_REASON", "a budget request needs --reason");
  const { ledger } = readConfig(repoRoot);
  if (!raisedKeys(ledger, withChanges(ledger, valid)).length)
    throw fail(400, "NOT_A_RAISE", "The owner can lower this budget in Studio Settings.");
  const keys = Object.keys(valid);
  const r = {
    id: `bgt_${randomBytes(8).toString("hex")}`,
    changes: valid,
    from: Object.fromEntries(keys.map((k) => [k, rawOf(ledger, k)])),
    fromEffective: Object.fromEntries(keys.map((k) => [k, finite(configLimit(k, ledger))])),
    reason: why,
    requester: String(requester ?? "unknown").slice(0, 80),
    askedBy: ASKED_BY.has(askedBy?.by) ? askedBy : { by: "agent" },
    trigger: trigger ?? null,
    filedVia: typeof filedVia === "string" ? filedVia : null,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + REQUEST_TTL_MS).toISOString(),
    state: "pending",
  };
  const supersedes = [];
  editRequests(repoRoot, (all) => {
    for (const old of all) {
      if (statusOf(old, now.getTime()) !== "pending") continue;
      if (!Object.keys(old.changes).some((k) => keys.includes(k))) continue;
      Object.assign(old, { state: "superseded", decidedAt: now.toISOString(), supersededBy: r.id });
      supersedes.push(old.id);
      const ev = requestEvent(old, "superseded", { actor: r.requester, route: "request" });
      appendAudit(repoRoot, { ...ev, supersededBy: r.id }, now);
    }
    all.push(r);
    appendAudit(
      repoRoot,
      requestEvent(r, "requested", { actor: r.requester, route: "request" }),
      now,
    );
    return true;
  });
  return supersedes.length ? { ...r, supersedes } : r;
}
const finite = (v) => (Number.isFinite(v) ? v : null);

/** Every request with its status at `now`, newest last. A confirm code's hash never leaves here. */
export const listRequests = (repoRoot, now = new Date()) =>
  readAll(repoRoot).map(({ confirm, ...r }) => ({
    ...r,
    hasCode: Boolean(confirm),
    status: statusOf(r, now.getTime()),
  }));

export const pendingRequests = (repoRoot, now = new Date()) =>
  listRequests(repoRoot, now).filter((r) => r.status === "pending");

/**
 * The message that FILED a request never decides it (a request is never its own approval): a
 * deciding chat message must be another message, a deciding prompt one submitted after the filing.
 */
function sameMessage(r, source) {
  if (!source) return false;
  if (source.chatId) return r.trigger?.chatId === source.chatId;
  if (Number.isFinite(source.promptAt)) return source.promptAt < Date.parse(r.createdAt);
  return false;
}

function decideRequest(repoRoot, id, { decision, actor, route, source, now = new Date() }) {
  if (typeof id !== "string" || !REQUEST_ID_RE.test(id))
    throw fail(400, "BAD_REQUEST_ID", "a budget request id is bgt_ and 16 hex digits");
  return locked(repoRoot, () => {
    const all = readAll(repoRoot);
    const r = all.find((x) => x.id === id);
    if (!r) throw fail(404, "UNKNOWN_REQUEST", `no budget request ${id}`);
    const status = statusOf(r, now.getTime());
    if (status === "expired") throw fail(410, "REQUEST_EXPIRED", `${id} expired: ask again`);
    if (status !== "pending") throw fail(409, "ALREADY_DECIDED", `${id} is already ${status}`);
    if (sameMessage(r, source))
      throw fail(409, "SAME_MESSAGE", "the message that asked for this change cannot decide it");
    const by = String(actor ?? "human");
    let result = null;
    if (decision === "approve") {
      // Stale: the config moved since the request; the human approved a change from another value.
      result = writeCostLedger(repoRoot, r.changes, { expect: r.from });
      for (const k of Object.keys(r.changes))
        appendAudit(
          repoRoot,
          {
            event: "approved",
            key: k,
            from: rawOf(result.before, k).value,
            fromDefault: !rawOf(result.before, k).present,
            to: r.changes[k],
            actor: by,
            route,
            requestId: id,
            requester: r.requester,
            askedBy: r.askedBy ?? null,
          },
          now,
        );
    } else {
      const event = decision === "delete" ? "deleted" : "declined";
      appendAudit(repoRoot, requestEvent(r, event, { actor: by, route }), now);
    }
    Object.assign(r, {
      state: STATE[decision],
      decidedAt: now.toISOString(),
      decidedBy: by,
      route,
    });
    delete r.confirm; // a terminal confirm code is single-use (budget-confirm.mjs)
    writeAll(repoRoot, all);
    return { request: { ...r, status: r.state }, ledger: result?.after ?? null };
  });
}
const STATE = { approve: "applied", reject: "rejected", delete: "deleted" };

/** Apply a pending request (a human's decision): writes costLedger, audits, marks it applied. */
export const applyRequest = (repoRoot, id, o = {}) =>
  decideRequest(repoRoot, id, { ...o, decision: "approve" });
/** Decline (the human's no) or delete (a stale or mistaken request): recorded, config untouched. */
export const rejectRequest = (repoRoot, id, o = {}) =>
  decideRequest(repoRoot, id, { ...o, decision: "reject" });
export const deleteRequest = (repoRoot, id, o = {}) =>
  decideRequest(repoRoot, id, { ...o, decision: "delete" });

const money = (v) => (v === null ? "off" : `$${v}`);
/** One line: "monthlyBudgetUsd $10 -> $20". `from` values are raw ({present, value}). */
export function changeText(r) {
  return Object.entries(r.changes)
    .map(([k, to]) => {
      const f = r.from?.[k];
      const was = f?.present ? money(f.value) : "default";
      return `${k} ${was} -> ${money(to)}`;
    })
    .join(", ");
}

export const fieldLabel = (k) => BUDGET_FIELDS[k]?.label ?? k;
