// Spend approvals: ONE durable record per paid job that needs the human's yes, the SOLE authority for
// it on both surfaces. The Claude chat (`approve spend <id>` typed by the person: approveFromChat,
// called only by hooks/prompt-record.mjs on UserPromptSubmit) and the studio card (studioDecider,
// the host's page key held in its closure and re-checked) decide the SAME record; whichever comes
// first wins. There is no generic decision writer: the route and the actor are fixed by the entry,
// and a decision is sealed to the request (id, operation digest, plan, quote), its lifetime and the
// decision itself (outcome, who, where, when), so a record edited after the yes approves nothing.
// Past the record cap only finished records are evicted. A retry is checked here
// (checkSpendApproval) but consumed only by reserve(), under the ledger lock, together with the
// first reservation (checkSpendClaim + markSpendUsed): a used approval only replays a reservation
// that exists. A missing, unparseable or malformed store or record fails closed. An approval never
// raises a cap. The file lives in the gitignored studio store; budget-guard denies tool writes to it
// and approval-entry-guard denies a shell command that names this module. RESIDUAL RISK: code an
// agent runs with the same file access can still forge the file (docs/costs-and-budget.md).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { humanActorId } from "./lib/human-identity.mjs";
import { withLock, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export const SPEND_FILE = "spend-approvals.json";
export const SPEND_TTL_MS = 10 * 60_000;
export const SPEND_ID_RE = /^spa_[0-9a-f]{24}$/; // never an in-memory card's apr_
export const APPROVE_SPEND_RE = /^approve spend (spa_[0-9a-f]{24})$/;
const MAX_RECORDS = 200;
const STATES = new Set(["pending", "approved", "rejected", "used"]);
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const refuse = (code, error) => ({ status: "refused", code, error });
const corrupt = (why) =>
  Object.assign(
    new StoreError(
      "SPEND_STORE_CORRUPT",
      `the spend approvals are unreadable (${why}): nothing is approved until they are fixed`,
    ),
    { status: 500 },
  );
const fileOf = (store) => join(store, SPEND_FILE);
const ms = (t) => (t instanceof Date ? t.getTime() : Number(t ?? Date.now()));
const sha = (s) => createHash("sha256").update(s).digest("hex");

/** A record whose every field this module relies on is well formed. */
const validRecord = (r) =>
  r &&
  typeof r === "object" &&
  SPEND_ID_RE.test(r.id ?? "") &&
  typeof r.name === "string" &&
  /^[0-9a-f]{64}$/.test(r.digest ?? "") &&
  Number.isFinite(r.quote?.usd) &&
  r.quote.usd >= 0 &&
  Number.isFinite(Date.parse(r.expiresAt)) &&
  STATES.has(r.state);

function readAll(store) {
  let text;
  try {
    text = readFileSync(fileOf(store), "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return [];
    throw corrupt(e?.code ?? "read failed");
  }
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    throw corrupt("it does not parse");
  }
  if (!v || !Array.isArray(v.records)) throw corrupt("no records list");
  return v.records;
}
// Past the cap only finished records are dropped, oldest first: never a pending or approved one.
function writeAll(store, records) {
  const live = (r) => ["pending", "approved"].includes(spendStatus(r));
  let extra = records.length - MAX_RECORDS;
  const kept = records.filter((r) => !(extra > 0 && !live(r) && extra-- > 0));
  writeJsonAtomic(fileOf(store), { records: kept }, store);
}
const locked = (store, fn) =>
  withLock(join(store, "spend-approvals.lock"), () => fn(readAll(store)));

/** The seal: the request, its lifetime, and the decision on it (outcome, who, where, when). */
const sealOf = (r) =>
  sha(
    JSON.stringify([
      r.id,
      r.name,
      r.digest,
      r.planDigest ?? null,
      r.quote.usd,
      r.createdAt ?? null,
      r.expiresAt,
      r.state,
      r.decidedBy ?? null,
      r.route ?? null,
      r.decidedAt ?? null,
      r.usedAt ?? null,
    ]),
  );
const ROUTES = new Set(["claude-chat", "studio-card"]);
/** A decided record carries well-formed decision metadata (and a used one its time). */
const validDecision = (r) =>
  r.state === "pending" ||
  (typeof r.decidedBy === "string" &&
    ROUTES.has(r.route) &&
    Number.isFinite(Date.parse(r.decidedAt)) &&
    (r.state !== "used" || Number.isFinite(Date.parse(r.usedAt))));

/** A record's status at `now`: its state, "expired" past its time, "invalid" when malformed. */
export function spendStatus(r, now = Date.now()) {
  if (!validRecord(r)) return "invalid";
  if (r.state !== "pending" && (r.seal !== sealOf(r) || !validDecision(r))) return "invalid";
  return (r.state === "pending" || r.state === "approved") && ms(now) > Date.parse(r.expiresAt)
    ? "expired"
    : r.state;
}

export const approvePhrase = (id) => `approve spend ${id}`;

/** Record a pending approval; `id` (optional) keeps one id across surfaces. → the record. */
export function createSpendApproval(store, o) {
  const now = ms(o.now);
  const r = {
    id: o.id && SPEND_ID_RE.test(o.id) ? o.id : `spa_${randomBytes(12).toString("hex")}`,
    name: String(o.name),
    digest: String(o.digest),
    planDigest: o.planDigest ?? null,
    quote: {
      usd: Number(o.quote?.usd),
      model: o.quote?.model ?? null,
      count: o.quote?.count ?? null,
    },
    reason: o.reason ?? "threshold",
    createdAt: new Date(now).toISOString(),
    expiresAt: o.expiresAt ?? new Date(now + SPEND_TTL_MS).toISOString(),
    state: "pending",
  };
  if (!validRecord(r))
    throw fail(400, "BAD_APPROVAL", "a spend approval needs a name, digest and quote");
  return locked(store, (all) => {
    writeAll(store, [...all.filter((x) => x.id !== r.id), r]);
    return r;
  });
}

export const getSpendApproval = (store, id) => readAll(store).find((r) => r?.id === id) ?? null;

export const pendingSpendApprovals = (store, now = Date.now()) =>
  readAll(store).filter((r) => spendStatus(r, now) === "pending");

function decide(store, id, decision, actor, route, now) {
  if (typeof id !== "string" || !SPEND_ID_RE.test(id))
    throw fail(400, "BAD_REQUEST_ID", "a spend approval id is spa_ and 24 hex digits");
  return locked(store, (all) => {
    const r = all.find((x) => x?.id === id);
    if (!r) throw fail(404, "UNKNOWN_APPROVAL", `no spend approval ${id}`);
    const status = spendStatus(r, now);
    if (status === "invalid") throw corrupt(`${id} is malformed`);
    if (status === "expired") throw fail(410, "APPROVAL_EXPIRED", `${id} expired: ask again`);
    if (status !== "pending")
      throw Object.assign(fail(409, "ALREADY_DECIDED", `${id} is already ${status}`), {
        state: status,
        route: r.route,
      });
    Object.assign(r, {
      state: decision === "approve" ? "approved" : "rejected",
      decidedAt: new Date(ms(now)).toISOString(),
      decidedBy: actor,
      route,
    });
    r.seal = sealOf(r);
    writeAll(store, all);
    return { ...r };
  });
}

/**
 * The chat's yes: the RAW UserPromptSubmit payload whose prompt is exactly the phrase. → the record,
 * or null when the payload is not that. Throws as decide does.
 */
export function approveFromChat(store, payload, { login = null, now = Date.now() } = {}) {
  if (payload?.hook_event_name !== "UserPromptSubmit" || typeof payload?.session_id !== "string")
    return null;
  const m = APPROVE_SPEND_RE.exec(
    String(payload.prompt ?? "")
      .trim()
      .toLowerCase(),
  );
  if (!m) return null;
  return decide(store, m[1], "approve", humanActorId(login, "human:chat"), "claude-chat", now);
}

/**
 * The studio card's decider, the host's page key held in its closure (`hostKey` a getter):
 * (id, decision, { pageKey, login, now }) → the record; the presented page key must match.
 */
export function studioDecider(store, hostKey) {
  return (id, decision, { pageKey, login = null, now = Date.now() } = {}) => {
    const key = typeof hostKey === "function" ? hostKey() : null;
    const same =
      typeof pageKey === "string" &&
      typeof key === "string" &&
      key.length > 0 &&
      timingSafeEqual(Buffer.from(sha(pageKey)), Buffer.from(sha(key)));
    if (!same) throw fail(403, "BAD_PAGE_KEY", "a studio decision needs the page key");
    if (decision !== "approve" && decision !== "reject")
      throw fail(400, "BAD_DECISION", "decision must be approve or reject");
    return decide(store, id, decision, humanActorId(login, "human:studio-ui"), "studio-card", now);
  };
}

// The operation each approved check in THIS process saw, by id: reserve() verifies the record it
// consumes still names that operation and plan (a replaced or evicted record refuses).
const checked = new Map();

/**
 * A retry's check (no write): { name, digest, planDigest, quoteUsd, now } against record `id`. →
 * { status: "approved", via, requestId, spend: true } or a refusal. A used record answers "replay":
 * reserve() then replays its reservation, or refuses when there is none.
 */
export function checkSpendApproval(store, id, o) {
  const r = getSpendApproval(store, id);
  if (!r)
    return refuse(
      "UNKNOWN_APPROVAL",
      "no such spend approval: call again without approval_request",
    );
  const status = spendStatus(r, o.now);
  const same = r.name === o.name && r.digest === o.digest;
  if (status === "invalid") return refuse("APPROVAL_INVALID", "this approval record is malformed");
  if (status === "used")
    return same
      ? { status: "approved", via: "replay", requestId: r.id, spend: true }
      : refuse("APPROVAL_USED", "this approval was already used");
  if (status === "expired")
    return refuse("APPROVAL_EXPIRED", "this approval expired: call again for a new quote");
  if (status === "rejected") return refuse("APPROVAL_REJECTED", "the human rejected it");
  if (status !== "approved")
    return refuse(
      "NOT_APPROVED",
      `not approved yet: the human types \`${approvePhrase(id)}\` in the chat or clicks Approve on the studio card`,
    );
  if (r.planDigest && r.planDigest !== (o.planDigest ?? null))
    return refuse("PLAN_CHANGED", "the plan changed since it was approved: call again");
  if (!same)
    return refuse(
      "APPROVAL_MISMATCH",
      "this request differs from the approved one: call again without approval_request for a new quote",
    );
  if (!(Number(o.quoteUsd) <= r.quote.usd))
    return refuse("QUOTE_RAISED", "the current quote is higher than the approved quote");
  const via = r.route === "claude-chat" ? "terminal" : "studio";
  checked.set(r.id, { name: r.name, digest: r.digest, planDigest: r.planDigest ?? null });
  return { status: "approved", via, requestId: r.id, spend: true };
}

/** True when a reservation key is a spend approval id. */
export const isSpendKey = (key) => typeof key === "string" && SPEND_ID_RE.test(key);

/**
 * Under the ledger lock, for a FIRST reservation: throws unless the record exists, is approved,
 * sealed and unexpired, names the operation and plan this process's check saw, and prices within.
 */
export function checkSpendClaim(store, id, { quoteUsd, now = Date.now() }) {
  const r = getSpendApproval(store, id);
  const status = r ? spendStatus(r, now) : "missing";
  const no = (code, msg) => {
    throw Object.assign(new StoreError(code, msg), { httpStatus: 402 });
  };
  if (status !== "approved")
    no(
      status === "used"
        ? "APPROVAL_USED"
        : status === "missing"
          ? "UNKNOWN_APPROVAL"
          : "NOT_APPROVED",
      `spend approval ${id} is ${status}: it cannot start a new reservation`,
    );
  const seen = checked.get(id);
  if (
    !seen ||
    seen.name !== r.name ||
    seen.digest !== r.digest ||
    seen.planDigest !== (r.planDigest ?? null)
  )
    no("APPROVAL_MISMATCH", `spend approval ${id} does not name the operation this call checked`);
  if (!(Number(quoteUsd) <= r.quote.usd))
    no("QUOTE_RAISED", `the quote is higher than approval ${id}`);
}

/** Mark the approval used (the reservation claim that consumed it is durable). */
export function markSpendUsed(store, id, now = Date.now()) {
  locked(store, (all) => {
    const r = all.find((x) => x?.id === id);
    if (!r || spendStatus(r, now) === "invalid") throw corrupt(`${id} vanished`);
    Object.assign(r, { state: "used", usedAt: new Date(ms(now)).toISOString() });
    r.seal = sealOf(r);
    writeAll(store, all);
  });
  checked.delete(id);
}
