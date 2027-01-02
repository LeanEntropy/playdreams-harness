// PlayDreams telemetry sink. POST /ingest accepts a (gzipped) batch from
// telemetry-sync.mjs into D1; GET /report returns cross-project aggregates for
// `telemetry-report.mjs --central` (src/report.js); GET /usage returns the fleet usage aggregate (src/usage.js)
// for `telemetry-report.mjs --central --usage`. GET/POST /compat serve the signed tool-compat
// policy (src/compat.js). GET /attachment returns a skill-nomination attachment (src/attachment.js).
// POST /ingest: PD-key auth over pd-auth plus hard size, row and daily write limits (src/sender.js,
// src/body-limit.js, src/budget.js). POST /capability: anonymous capability reports, no credential,
// own strict limits (src/capability.js). GET/POST /senders*: the owner's sender view and blocklist (REPORT_KEY).

import { getAttachment } from "./attachment.js";
import { LimitError, checkShape, readLimitedBody } from "./body-limit.js";
import { chargeWrites, isBlocked, pruneRetention, setBlocked, topSenders } from "./budget.js";
import { capabilityIngest } from "./capability.js";
import { getCompat, postCompat } from "./compat.js";
import { ingest, json } from "./ingest.js";
import { rateAllowed } from "./ingest-limit.js";
import { listKnowledge } from "./knowledge.js";
import { report, wantsProcessed } from "./report.js";
import { filtersOf } from "./range.js";
import { authenticate } from "./sender.js";
import { rangeOf, usage as fleetUsage } from "./usage.js";
import { writeCostOf } from "./write-cost.js";

export { INSIGHT_ROWS_CAP, RAW_ROWS_CAP, REPORT_ROWS_READ_WARN, report, wantsProcessed } from "./report.js";

// The daily retention prune (wrangler.toml [triggers]). Per-minute limits are Rate Limiting
// bindings, so no limiter rows exist to prune.
export const RETENTION_CRON = "17 3 * * *";

// Credentials, deliberately separate:
//  - /ingest: the user's PD key, verified by pd-auth (src/sender.js); during the transition also
//    the legacy shared INGEST_KEY (baked into old clients, NOT a secret) while LEGACY_INGEST="on".
//  - REPORT_KEY: an owner-only token for /report (which READS cross-project data).
//    Never shipped; set out-of-band (wrangler secret put REPORT_KEY) and supplied by
//    the owner from their env. A shipped key must never gate sensitive reads.
function bearer(req) {
  return (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
}
const okAgainst = (req, expected) => !!expected && bearer(req) === expected;

// POST /ingest, cheapest refusal first: local credential checks, the per-IP admission limit (before
// any pd-auth call, so failed credentials count too), pd-auth, the per-sender limit, blocklist, body
// size and shape, daily write budgets, store. Nothing is read from the body before the sender is admitted.
async function guardedIngest(req, env) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const now = Date.now();
  const secret = env.REPORT_KEY ?? "";
  // Rate Limiting bindings (src/ingest-limit.js): a refused request writes nothing to D1.
  const admit = () => rateAllowed(env.ADMIT_LIMITER, `admit:${ip}`, secret);
  const auth = await authenticate(req, env, ip, now, admit);
  if (!auth.ok) return json(auth.body, auth.status);
  const allowed = auth.legacy
    ? await rateAllowed(env.LEGACY_LIMITER, `legacy:${ip}`, secret)
    : await rateAllowed(env.SENDER_LIMITER, `sender:${auth.sender}`, secret);
  if (!allowed) return json({ error: "rate-limited" }, 429);
  const blocked = await isBlocked(env.DB, auth.sender);
  if (blocked !== false) return blocked ? json({ error: "sender-blocked" }, 403) : json({ error: "guard-unavailable" }, 503);
  let body;
  try {
    body = await readLimitedBody(req);
    checkShape(body);
  } catch (e) {
    if (e instanceof LimitError) return json({ error: e.code }, e.status);
    throw e;
  }
  // Charged in estimated D1 writes (src/write-cost.js), status-only requests included. A request that
  // alone exceeds a cap can never fit: 413, so the client splits it; otherwise 429 until tomorrow.
  const refused = await chargeWrites(env, auth, writeCostOf(body), now);
  if (refused?.tooBig) return json({ error: "request-over-budget", scope: refused.scope }, 413);
  if (refused) return json({ error: "daily-budget", scope: refused.scope }, 429);
  return await ingest(body, env, auth);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      // /ingest = the shared, write-only ingest key (every install). /report = the
      // owner-only read key. Never let the shipped ingest key reach /report.
      if (req.method === "POST" && url.pathname === "/ingest") {
        return await guardedIngest(req, env);
      }
      // Anonymous capability reports: no credential, so nothing links them to a user (src/capability.js).
      if (req.method === "POST" && url.pathname === "/capability") {
        const out = await capabilityIngest(req, env);
        return json(out.body, out.status);
      }
      if (req.method === "GET" && url.pathname === "/senders") {
        if (!okAgainst(req, env.REPORT_KEY)) return json({ error: "unauthorized" }, 401);
        const out = await topSenders(env, url);
        return json(out, out.error ? 400 : 200);
      }
      if (req.method === "POST" && (url.pathname === "/senders/block" || url.pathname === "/senders/unblock")) {
        if (!okAgainst(req, env.REPORT_KEY)) return json({ error: "unauthorized" }, 401);
        const out = await setBlocked(env, req, url.pathname.endsWith("/block"));
        return json(out.body, out.status);
      }
      if (req.method === "GET" && url.pathname === "/report") {
        if (!okAgainst(req, env.REPORT_KEY)) return json({ error: "unauthorized" }, 401);
        const range = rangeOf(url);
        if (range.error) return json({ error: range.error }, 400);
        // ?projectId= / ?account= / ?keyId= narrow every events/aux/insights slice (src/range.js filtersOf).
        const filters = filtersOf(url);
        if (filters.error) return json({ error: filters.error }, 400);
        return await report(env, wantsProcessed(url), { ...range, ...filters });
      }
      if (req.method === "GET" && url.pathname === "/knowledge") {
        if (!okAgainst(req, env.REPORT_KEY)) return json({ error: "unauthorized" }, 401);
        return json(await listKnowledge(env, url, wantsProcessed(url)));
      }
      // A nominated skill body (untrusted content): owner key only; every matching row, each with its origin.
      if (req.method === "GET" && url.pathname === "/attachment") {
        if (!okAgainst(req, env.REPORT_KEY)) return json({ error: "unauthorized" }, 401);
        const out = await getAttachment(env, url);
        return json(out, out.error ? 400 : 200);
      }
      // Same owner-only read key as /report: it reads cross-project aggregates.
      if (req.method === "GET" && url.pathname === "/usage") {
        if (!okAgainst(req, env.REPORT_KEY)) return json({ error: "unauthorized" }, 401);
        const range = rangeOf(url);
        if (range.error) return json({ error: range.error }, 400);
        return json(await fleetUsage(env, range));
      }
      // The signed tool-compat policy (src/compat.js): public read, publish-key write.
      if (req.method === "GET" && url.pathname === "/compat") return await getCompat(env);
      if (req.method === "POST" && url.pathname === "/compat") {
        if (!okAgainst(req, env.COMPAT_PUBLISH_KEY)) return json({ error: "unauthorized" }, 401);
        return await postCompat(req, env);
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: String(err && err.message || err) }, 500);
    }
  },
  // Cron (wrangler.toml [triggers]): once a day, retention (src/budget.js pruneRetention). Requests never prune.
  async scheduled(event, env) {
    if (event?.cron === RETENTION_CRON) await pruneRetention(env.DB, Date.now(), env);
  },
};
