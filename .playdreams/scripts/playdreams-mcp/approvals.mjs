// Paid approval (plan contract "Paid approval"): every path through the server that can reach the
// cost ledger's reserve() asks here first — the paid action-registry entries (tools and buttons)
// and the two studio routes that spend. A paid call without an approval gets needs_confirmation and
// a quote, and the host pushes an `approval` card to the page; the artist's Approve is a page-key
// route, and the caller retries with the requestId. The retry must match the approved request's
// digest, be unexpired (10 min), be unused (only a PAID retry of the very same request replays it
// under the same key; a destructive confirm runs once), and cost no more than the approved quote. A request
// carrying the page key is its own approval (the artist's own click). The auto-approve cap is per
// link: keyed by the linkId the host authenticated (the link route's path), default 0 (off); a
// request with no link identity (a page route, a button) never touches a cap. Records live only in this
// host worker's memory: after a takeover a retry is asked again. Builtins only, so the
// studio-secret-gate hook can import the route names cheaply.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { applyDefaults } from "./action-schema.mjs";

export const PAGE_KEY_HEADER = "x-pd-page-key";
export const APPROVAL_HEADER = "x-pd-approval";
export const APPROVE_ROUTE = "/api/approve/";
export const BOOTSTRAP_ROUTE = "/api/bootstrap";
export const CAP_ROUTE = "/api/approvals/cap";
/** The Settings page's spend-limit route (budget-routes.mjs): its POST needs the page key. */
export const BUDGET_ROUTE = "/api/settings/budget";
export const ENV_ROUTE = "/api/settings/env"; // the Keys page (env-settings-routes.mjs), owner-only
export const APPROVAL_TTL_MS = 10 * 60_000;
export const MAX_CAP_USD = 100;
/**
 * Fields that carry a call, never describe the operation: never part of the digest. `pd_actor` is
 * the art-actor-gate hook's stamp (playdreams-mcp/art-actor.mjs).
 */
export const TRANSPORT_FIELDS = Object.freeze(["approval_request", "chat_id", "pd_actor"]);
/** A destructive confirm: the same card and page-key Approve, priced at zero, never auto-approved. */
const CONFIRM_QUOTE = Object.freeze({ usd: 0, model: null, count: null });
const MAX_RECORDS = 500;
const isLinkId = (v) => typeof v === "string" && /^lnk_[A-Za-z0-9_-]{1,64}$/.test(v);

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/**
 * The operation's arguments: `args` minus TRANSPORT_FIELDS, with the schema's defaults applied (the
 * caller has validated them). Route callers pass no schema: their parsers already apply defaults.
 */
export function operationArgs(_name, args, schema) {
  const out = {};
  for (const [k, v] of Object.entries(args ?? {})) if (!TRANSPORT_FIELDS.includes(k)) out[k] = v;
  return schema ? applyDefaults(schema, out) : out;
}

/** sha256 of canonical { name, operationArgs[, planDigest] }: one function at quote and retry. */
export const approvalDigest = (name, opArgs, planDigest = null) =>
  createHash("sha256")
    .update(canonical({ name, operationArgs: opArgs, ...(planDigest ? { planDigest } : {}) }))
    .digest("hex");

const sha = (s) => createHash("sha256").update(s).digest();
const sameSecret = (presented, expected) =>
  typeof presented === "string" &&
  typeof expected === "string" &&
  expected.length > 0 &&
  timingSafeEqual(sha(presented), sha(expected));
const headerOf = (headers, name) =>
  typeof headers?.[name] === "string" ? headers[name] : undefined;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const refuse = (code, error) => ({ status: "refused", code, error });
const planOf = (meta) => ({ planDigest: meta.planDigest, plan: meta.plan });

function normalizeQuote(q) {
  if (!q || !Number.isFinite(q.usd) || q.usd < 0) return null;
  return {
    usd: q.usd,
    model: typeof q.model === "string" ? q.model : null,
    count: Number.isInteger(q.count) ? q.count : null,
  };
}

/**
 * createApprovals({ pageKey (string or getter), broadcast(event, data) (the SSE card), now (ms),
 * ttlMs, tainted(linkId) (peer taint: no cap) }) → { check, confirm, decide, getCap, caps, setCap, … }.
 */
export function createApprovals({
  pageKey,
  broadcast = () => {},
  now = Date.now,
  ttlMs = APPROVAL_TTL_MS,
  tainted = () => false,
} = {}) {
  const records = new Map();
  const caps = new Map(); // linkId → { usd, spentUsd }
  const capOf = (linkId) => ({ linkId, usd: 0, spentUsd: 0, ...caps.get(linkId) });
  const key = () => (typeof pageKey === "function" ? pageKey() : pageKey);
  const iso = (t) => new Date(t).toISOString();
  const card = (r) => ({
    requestId: r.requestId,
    name: r.name,
    kind: r.kind,
    state: r.state,
    quote: r.quote,
    expiresAt: iso(r.expiresAt),
    ...(r.planDigest ? { planDigest: r.planDigest, plan: r.plan } : {}),
  });
  const push = (data) => {
    try {
      broadcast("approval", data);
    } catch {}
  };
  function prune() {
    const t = now();
    for (const [id, r] of records) if (t > r.expiresAt + ttlMs) records.delete(id);
    while (records.size >= MAX_RECORDS) records.delete(records.keys().next().value);
  }

  function decideOp({
    name,
    opArgs,
    quote,
    pageKey: presented,
    approvalRequest,
    linkId,
    kind = "paid",
    planDigest = null,
    plan = null,
  }) {
    const q = normalizeQuote(quote);
    if (!q)
      return refuse("BAD_QUOTE", "the operation has no usable quote, so it cannot be approved");
    if (sameSecret(presented, key()))
      return { status: "approved", via: "page-key", requestId: null };
    const digest = approvalDigest(name, opArgs, planDigest);
    if (typeof approvalRequest === "string" && approvalRequest) {
      const r = records.get(approvalRequest);
      if (!r)
        return refuse(
          "UNKNOWN_APPROVAL",
          "no such approval on this studio host (it may have restarted): call again without approval_request for a new quote",
        );
      // Expiry first: no record, used or not, approves anything after its 10 minutes.
      if (now() > r.expiresAt)
        return refuse("APPROVAL_EXPIRED", "this approval expired: call again for a new quote");
      // A used PAID approval replays the SAME request under the same idempotency key: the paid
      // reserve path is idempotent by requestId (the ledger and the job store answer from disk,
      // nothing is reserved twice). A destructive confirm has no such layer and never runs twice.
      if (r.state === "used")
        return r.kind === "paid" && r.digest === digest
          ? { status: "approved", via: "replay", requestId: r.requestId }
          : refuse("APPROVAL_USED", "this approval was already used");
      if (r.state === "rejected") return refuse("APPROVAL_REJECTED", "the artist rejected it");
      if (r.state !== "approved")
        return refuse("NOT_APPROVED", "the artist has not approved this request in the studio yet");
      // The content moved since the card (a ref's bytes, the art direction): a new card is needed.
      if (r.planDigest && r.planDigest !== planDigest)
        return refuse("PLAN_CHANGED", "the plan changed since it was approved: call again");
      if (r.digest !== digest)
        return refuse(
          "APPROVAL_MISMATCH",
          "this request differs from the approved one: call again without approval_request for a new quote",
        );
      if (q.usd > r.quoteUsd)
        return refuse("QUOTE_RAISED", "the current quote is higher than the approved quote");
      r.state = "used";
      r.usedAt = now();
      push(card(r));
      return { status: "approved", via: "browser", requestId: r.requestId };
    }
    const cap = isLinkId(linkId) && !tainted(linkId) ? caps.get(linkId) : undefined;
    if (kind === "paid" && cap && cap.usd > 0 && cap.spentUsd + q.usd <= cap.usd) {
      cap.spentUsd += q.usd;
      push({ name, state: "auto", quote: q, linkId, cap: capOf(linkId) });
      return { status: "approved", via: "auto", requestId: null };
    }
    prune();
    const t = now();
    const r = {
      requestId: `apr_${randomBytes(12).toString("hex")}`,
      name,
      kind,
      digest,
      planDigest,
      plan,
      quoteUsd: q.usd,
      quote: q,
      createdAt: t,
      expiresAt: t + ttlMs,
      state: "pending",
      approvedAt: null,
      via: null,
      usedAt: null,
    };
    records.set(r.requestId, r);
    push(card(r));
    return {
      status: "needs_confirmation",
      requestId: r.requestId,
      quote: q,
      expiresAt: iso(r.expiresAt),
    };
  }

  return {
    /** The action-registry seam: invoke calls it for a `paid` entry. */
    async check({ entry, name, args, meta = {}, deps = {} }) {
      const opArgs = operationArgs(name, args, entry?.schema);
      let quote;
      try {
        quote = await entry.quote(opArgs, deps);
      } catch (e) {
        return refuse(
          typeof e?.code === "string" ? e.code : "QUOTE_FAILED",
          String(e?.message ?? e),
        );
      }
      return decideOp({
        name,
        opArgs,
        quote,
        pageKey: meta.pageKey,
        approvalRequest: meta.approvalRequest,
        linkId: meta.linkId,
        ...planOf(meta),
      });
    },
    /**
     * The destructive seam: invoke calls it for a `destructive` entry that is not paid. The same
     * records, card and page-key Approve as a paid request, at zero cost and outside the cap.
     */
    async confirm({ entry, name, args, meta = {} }) {
      return decideOp({
        name,
        opArgs: operationArgs(name, args, entry?.schema),
        quote: CONFIRM_QUOTE,
        pageKey: meta.pageKey,
        approvalRequest: meta.approvalRequest,
        kind: "destructive",
        ...planOf(meta),
      });
    },
    /** The route seam: the page key or `x-pd-approval` travel in the request headers. */
    async gateRequest(headers, { name, opArgs, quote }) {
      return decideOp({
        name,
        opArgs,
        quote,
        pageKey: headerOf(headers, PAGE_KEY_HEADER),
        approvalRequest: headerOf(headers, APPROVAL_HEADER),
      });
    },
    /** The destructive route seam ($0 card, page-key Approve); a frozen plan joins digest and card. */
    async confirmRequest(headers, { name, opArgs, planDigest = null, plan = null }) {
      return decideOp({
        ...{ name, opArgs, quote: CONFIRM_QUOTE, kind: "destructive", planDigest, plan },
        pageKey: headerOf(headers, PAGE_KEY_HEADER),
        approvalRequest: headerOf(headers, APPROVAL_HEADER),
      });
    },
    /** POST /api/approve/<requestId> (page key checked by the route): { decision }. */
    decide(requestId, body) {
      const d = body?.decision;
      if (d !== "approve" && d !== "reject")
        throw fail(400, "BAD_DECISION", "decision must be approve or reject");
      const r = records.get(requestId);
      if (!r) throw fail(404, "UNKNOWN_APPROVAL", "no such approval on this studio host");
      if (now() > r.expiresAt) throw fail(410, "APPROVAL_EXPIRED", "this approval expired");
      if (r.state !== "pending") throw fail(409, "ALREADY_DECIDED", `this request is ${r.state}`);
      r.state = d === "approve" ? "approved" : "rejected";
      if (d === "approve") {
        r.approvedAt = now();
        r.via = "browser";
      }
      push(card(r));
      return { ok: true, requestId, state: r.state };
    },
    getCap: (linkId) => (tainted(linkId) ? { linkId, usd: 0, spentUsd: 0 } : capOf(linkId)),
    caps: () => [...caps.keys()].map(capOf),
    /**
     * One link's auto-approve cap (a page-key route only, which checks the link is registered):
     * { linkId, usd } with usd in [0, MAX_CAP_USD]. A cap with no target link is refused.
     */
    setCap(body) {
      if (!isLinkId(body?.linkId))
        throw fail(400, "NO_TARGET_LINK", "name the session (linkId) this cap is for");
      const usd = body.usd;
      if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0 || usd > MAX_CAP_USD)
        throw fail(400, "BAD_CAP", `usd must be a number between 0 and ${MAX_CAP_USD}`);
      caps.set(body.linkId, { usd, spentUsd: capOf(body.linkId).spentUsd });
      return capOf(body.linkId);
    },
    pending: () =>
      [...records.values()].filter((r) => r.state === "pending" && now() <= r.expiresAt).map(card),
  };
}
