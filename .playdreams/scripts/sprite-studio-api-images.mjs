// The image route's HTTP shape — the only surface in this system that can spend money. A
// generation submission is never queued or replayed by the client: the durable idempotency
// record on the server is the only replay-safe path, so the Idempotency-Key is REQUIRED rather
// than optional, and it is validated here before it becomes a filename.
//
// STATUS CODES ARE A MONEY DECISION, not a taxonomy exercise. There is exactly one line in the
// generate path — the moment `reserve()` commits — and it divides the status space:
//
//   BEFORE it, nothing has been spent or allocated, so a refusal is a plain HTTP error the
//   client may retry freely: 400 for a body this route will not accept, 402 for the cap, 503
//   NO_BACKEND when there is nothing configured to ask (the HTTP analogue of the CLI's exit 3 —
//   "we did not ask" is a different signal from "we asked and were refused").
//
//   AFTER it, money is at stake, and the response is ALWAYS 202 carrying per-item outcomes —
//   never a 5xx. A 5xx reads to every client and proxy as "this did not happen, try again", and
//   a bare retry with a fresh key spends the batch twice. A provider refusal is therefore a 202
//   whose `results[]` carries `ok:false` and the item's `billingStatus`, plus a top-level
//   `failedCount`, so the UI can tell "the provider refused" from "the batch succeeded" without
//   being told the request failed.
//
// EVERY ROUTE BELOW PASSES THROUGH checkRequest. The one intended exemption in this whole system
// is the shell's bootstrap GET, which lives in the dispatcher, not here.
import { randomUUID } from "node:crypto";
import { API_PREFIX, IMAGE_PATHS } from "./sprite-studio-api.mjs";
import { approvedKey, requireApprovals } from "./sprite-studio-api-approval.mjs";
import { readJsonBody, safeMessage, sendError, sendJson } from "./sprite-studio-api-http.mjs";
import {
  parseEstimateBody,
  parseGenerateBody,
  requestDigest,
  requireCharacterId,
  requireIdempotencyKey,
} from "./sprite-studio-api-image-body.mjs";
import { batchEnvelope } from "./sprite-studio-api-image-envelope.mjs";
import { checkRequest } from "./sprite-studio-auth.mjs";
import {
  DEFAULT_BACKEND,
  DEFAULT_MODEL,
  estimateBatchUsd,
  listBackends,
} from "./sprite-studio-backends.mjs";
import { costReport, spendCaps } from "./sprite-studio-budget.mjs";
import { ID_RE, StoreError } from "./sprite-studio-ids.mjs";
import { generateImage, readArtDirection, readImageJob } from "./sprite-studio-images.mjs";
import { runPaid } from "./sprite-studio-paid-work.mjs";
import { resolveOriginalSize } from "./sprite-studio-size-fit.mjs";

const DEFAULTS = { costReport, estimateBatchUsd, generateImage, listBackends, readImageJob };

// `deps` exists so a test can pin a boundary check with the real collaborator stubbed permissive.
// Without it, every validation this layer performs is invisible to the suite, because the store
// would refuse the same input anyway and the assertion would pass for the wrong reason.
const depsFor = (ctx) => ({ ...DEFAULTS, ...(ctx.deps ?? {}) });

const reads = (method) => method === "GET" || method === "HEAD";
const JOB_RE = /^images\/job\/([^/]+)\/([^/]+)$/;

/** Art direction is READ-ONLY here and never a gate; an unusable repoRoot means "absent". */
function artDirection(repoRoot) {
  try {
    return readArtDirection(typeof repoRoot === "string" ? repoRoot : ".");
  } catch {
    return { path: null, fingerprint: null };
  }
}

/**
 * Route one request. Returns `true` when this module answered, `false` when the path is not this
 * module's — in which case NOTHING has been written to `res` and the dispatcher tries the next
 * handler. `ctx = { root, port, token, repoRoot, cfg, now, runStartedAt, runCli, caps, deps }`.
 */
export async function handleImageApi(req, res, ctx) {
  // A null or malformed ctx becomes an empty object and lands as 500 BAD_CONFIG out of the gate
  // rather than as a TypeError escaping past the caller's own error handling.
  const cfg = ctx ?? {};
  // Routing reads the RAW path, never url.pathname. `new URL()` decodes `%2e%2e` and then
  // resolves the dot-segments, so `/images/job/goblin/%2e%2e/%2e%2e/cost` arrives at
  // url.pathname as `/api/art-studio/cost` — the path an ACL or a reader sees would differ
  // from the path that runs, on the one surface where the difference is a spend.
  const rawPath = (typeof req?.url === "string" ? req.url : "").split("#")[0].split("?")[0];
  if (!rawPath.startsWith(API_PREFIX)) return false;
  const rest = rawPath.slice(API_PREFIX.length);
  // A path inside the prefix but outside THIS surface is DECLINED, not answered: the library
  // router owns those, and answering here would be this module serving a route it does not
  // implement.
  //
  // The condition is the library router's deferral condition, spelled the same way on purpose.
  // IMAGE_PATHS is that router's own expression, IMPORTED rather than copied, and the
  // raw-equals-parsed test is the OTHER HALF of it. That router hands over only a path whose raw
  // and parsed forms agree — so on a non-normalized path it keeps the request, and claiming it
  // here as well would leave both routers answering one URL, with the winner decided by whichever
  // the dispatcher happens to try first. Matching both halves makes the partition exact for every
  // input, not only for the already-normalized ones.
  let normalized = false;
  try {
    normalized = rawPath === new URL(req.url, "http://127.0.0.1").pathname;
  } catch {
    return false;
  }
  if (!normalized || !IMAGE_PATHS.test(rest)) return false;
  const job = JOB_RE.exec(rest);

  const gate = checkRequest(req, { port: cfg.port, token: cfg.token });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, cfg),
    });
    return true;
  }

  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  try {
    const d = depsFor(cfg);
    if (reads(method) && rest === "images/backends") return backendsRoute(res, cfg, d);
    if (method === "POST" && rest === "images/estimate")
      return await estimateRoute(req, res, cfg, d);
    if (method === "POST" && rest === "images/generate")
      return await generateRoute(req, res, cfg, d);
    if (reads(method) && job) return jobRoute(res, cfg, d, job);
    if (reads(method) && rest === "cost") return costRoute(req, res, cfg, d);
    // The message does NOT echo the method or the path back: reflecting request-controlled text
    // into a response body buys a line of debugging and costs the one thing a 404 should never
    // be — a place a caller can put content of its own choosing.
    sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "no route for that request" });
  } catch (e) {
    // sendError scrubs the message (no filesystem path, no session token) and turns anything
    // that is not a StoreError into a bare INTERNAL.
    sendError(res, e, cfg);
  }
  return true;
}

function backendsRoute(res, ctx, d) {
  const art = artDirection(ctx.repoRoot);
  sendJson(res, 200, {
    ok: true,
    backends: d.listBackends(ctx.cfg ?? {}),
    defaultBackend: DEFAULT_BACKEND,
    defaultModel: DEFAULT_MODEL,
    artDirection: { present: Boolean(art.path), fingerprint: art.fingerprint },
  });
  return true;
}

async function estimateRoute(req, res, ctx, d) {
  // size "original" resolves to the priced size actually generated; the quote prices THAT size.
  const { body, fit } = resolveOriginalSize(await readJsonBody(req), ctx, { forEstimate: true });
  const b = parseEstimateBody(body);
  // A quote, not a reservation: nothing here touches the ledger or allocates an id.
  // The quote names WHAT it priced. A figure with no model beside it cannot be checked against
  // what is then bought, which is the whole reason a client asks for an estimate first.
  // The named fields go LAST, for the same reason batchEnvelope puts its computed ones last: the
  // estimator returns cost figures today, and if it ever returns one of these keys the
  // authoritative answer is the request this route actually resolved, not the estimator's copy.
  sendJson(res, 200, {
    ok: true,
    ...d.estimateBatchUsd({ ...b, cfg: ctx.cfg ?? {} }),
    count: b.count,
    backend: b.backend,
    model: b.model,
    size: b.size,
    quality: b.quality,
    ...(fit ? { fit } : {}),
  });
  return true;
}

/**
 * The CLI distinguishes "the provider refused" (exit 1) from "there is nothing configured to
 * ask" (exit 3, NO_BACKEND). This is the HTTP half of that distinction, and it runs BEFORE the
 * reservation so a misconfigured box never allocates ids or holds a share of the cap.
 *
 * It establishes exactly one thing: the backend's key env var is set, or the backend needs none
 * (comfyui-local). It does NOT establish that the backend is reachable, or that the requested
 * pair is priced — that is estimateBatchUsd's UNPRICED_MODEL, also pre-reservation.
 */
function assertBackendConfigured(ctx, d, backend) {
  const entry = d.listBackends(ctx.cfg ?? {}).find((b) => b.backend === backend);
  if (entry?.keyPresent) return;
  throw new StoreError(
    "NO_BACKEND",
    entry?.disabledReason ?? `no key configured for backend "${backend}"`,
  );
}

async function generateRoute(req, res, ctx, d) {
  // The key is read before the body: a submission with no replay-safe identity must be refused
  // without the process having read, parsed or acted on anything it carries.
  if (!requireApprovals(res, ctx)) return true;
  ctx.paidWork?.open(); // a closing host refuses before it asks for an approval
  const clientKey = requireIdempotencyKey(req.headers);
  const { body, fit } = resolveOriginalSize(await readJsonBody(req), ctx);
  const b = parseGenerateBody(body);
  // The stored image is cover-cropped to the source's exact dimensions after generation.
  if (fit?.targetSize) b.targetSize = fit.targetSize;
  assertBackendConfigured(ctx, d, b.backend);
  // Paid approval: nothing below runs until the artist approved this quote (or clicked it).
  const usd = d.estimateBatchUsd({ ...b, cfg: ctx.cfg ?? {} }).upperBoundUsd;
  const idempotencyKey = await approvedKey(req, res, ctx, {
    name: "sprite_studio_images_generate",
    opArgs: b,
    quote: { usd, model: b.model, count: b.count },
    idempotencyKey: clientKey,
  });
  if (!idempotencyKey) return true;
  // The boundary is the only layer that knows the request as the client stated it, so it is the
  // only one that can fingerprint it for the idempotency record.
  const digest = requestDigest(b);
  const art = artDirection(ctx.repoRoot);
  // `b` carries `fromImageId` (validated in parseGenerateBody), which the spread threads into
  // generateImage's opts and on to planFor — so a chained request reaches the provider chained.
  const generate = () =>
    d.generateImage(
      ctx.root,
      {
        ...b, // carries characterId and fromImageId, now inside opts rather than positional
        artDirectionPath: art.path,
        artDirectionFingerprint: art.fingerprint,
        idempotencyKey,
        requestDigest: digest,
        operationId: `op_${randomUUID().replace(/-/g, "")}`,
        runStartedAt: ctx.runStartedAt,
        caps: ctx.caps ?? spendCaps(ctx.repoRoot ?? ".", process.env),
        approved: true, // approvedKey answered only after the artist's approval
        cfg: ctx.cfg,
        now: ctx.now,
      },
      { runCli: ctx.runCli, repoRoot: ctx.repoRoot, now: ctx.now, paid: ctx.paidWork },
    );
  const label = `image for ${b.characterId ?? b.subject ?? "the gallery"}`;
  const out = await runPaid(ctx.paidWork, label, generate);
  sendJson(res, 202, batchEnvelope(out));
  return true;
}

function jobRoute(res, ctx, d, job) {
  requireCharacterId(job[1]);
  if (!ID_RE.test(job[2])) throw new StoreError("BAD_ID", `imageId must match ${ID_RE.source}`);
  // Job records are store-level now; the character segment is still validated, never an address.
  const rec = d.readImageJob(ctx.root, job[2]);
  // The four billing numbers travel together, always. Collapsing them into one would lose the
  // distinction billing.mjs exists to hold: a provider can bill for compute the local side then
  // failed to store, and a local timeout says nothing at all about whether the provider billed.
  sendJson(res, 200, {
    ok: true,
    jobState: rec.jobState,
    // What was BOUGHT, not only what it cost. On a surface whose job is to explain a charge the
    // model is the first thing anyone asks about — and it is what makes an applied default that
    // disagrees with the advertised one visible instead of silent.
    backendUsed: rec.request?.backend ?? null,
    model: rec.request?.model ?? null,
    size: rec.request?.size ?? null,
    quality: rec.request?.quality ?? null,
    estimatedUsd: rec.estimatedUsd,
    reservedUsd: rec.reservedUsd,
    billingStatus: rec.billingStatus,
    actualUsd: rec.actualUsd,
    billingBasis: rec.billingBasis,
    error: rec.error ?? null,
    result: rec.result ?? null,
  });
  return true;
}

function costRoute(req, res, ctx, d) {
  const query = (typeof req.url === "string" ? req.url : "").split("#")[0].split("?")[1] ?? "";
  const since = new URLSearchParams(query).get("since");
  // Three totals, never a sum: charged is money gone, reserved is money held, unknown is money
  // that may or may not have been spent — and only the caps care about their total.
  sendJson(res, 200, { ok: true, ...d.costReport(ctx.root, { since: since ?? undefined }) });
  return true;
}
