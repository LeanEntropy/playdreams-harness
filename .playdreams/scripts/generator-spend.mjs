// THE SPENDING CAP, enforced where the money leaves: generate() (jen-generate.mjs) calls admitSpend
// before it contacts a paid provider, so an import by ANY route is held to the owner's limits. The
// shell guard (bypass-rules.mjs) is only an early hint; this is the enforcement.
//
// THE THREAT is an agent taking a shortcut or making a mistake: a wrong count, a stray variable, a
// run from another folder. It is not someone who edits the harness's own code, its ledger, or wraps
// the provider call to get round it; nothing in this process could stop that.
//
// Default deny. The two ways in, both decided under the ledger lock:
//
//   PD_SPEND_ITEM   the ledger's item              result
//   -------------   ----------------------------   ----------------------------------------------
//   not set         -                              reserve() under the caps and the approval line
//   set             missing or settled             refused
//   set             lists this exact call, unused  the call is marked used; the holder settles it
//   set             anything else                  refused (another model, a second run, no list)
//
// art-gen and the studio list the calls they reserved for (`calls`, spendCall below). The
// generator's own reservation lists none, so nobody can draw on it. The price is the harness's own
// table, or the figure a human approved for that call; never one the caller passes.
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateCostDetailed, priceKnown } from "./cost-ledger.mjs";
import { canonicalModelId } from "./image-model-profiles.mjs";
import { DEFAULT_OPENAI_IMAGE_MODEL, PRICING } from "./jen-config.mjs";
import { googleSizeFor } from "./jen-generate-gemini.mjs";
import { reservationShares } from "./model-budget.mjs";
import { markBatchSubmitted, reserve, resolveItem, spendCaps } from "./sprite-studio-budget.mjs";
import { refuseConfig } from "./sprite-studio-budget-refusals.mjs";
import { withLock } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { appendEvent, readEvents } from "./sprite-studio-ledger.mjs";
import { paths, storeRoot, studioMountRoot } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";
import { QUALITY_TIERS } from "./transparency.mjs";

export const SPEND_ITEM_ENV = "PD_SPEND_ITEM";
const STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString();
const EPSILON = 1e-6;
const INSTALL = fileURLToPath(new URL("../..", import.meta.url));
const refuse = (code, message) => {
  throw new StoreError(code, `${message}; nothing was sent to the provider`);
};

const real = (p) => realpathSync.native(p).toLowerCase();
const within = (parent, child) => `${real(child)}${sep}`.startsWith(`${real(parent)}${sep}`);

/** The project `cwd` is in: the nearest folder above it with a harness config or .git. */
function projectOf(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".playdreams", "config.json")) || existsSync(join(dir, ".git")))
      return studioMountRoot(dir);
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The project whose limits apply is the one this file is installed in (any of its worktrees is the
 * same project), never the one the caller happens to stand in. A test may use its own temp project
 * instead, and only when it hands in its own fetch. That stops a test, or a command run with the
 * variable below set, from spending by mistake. It is not proof that nothing is spent: code that
 * passes a real fetch as its stub is not caught here, just as code calling the provider itself is not.
 */
function governingProject({ env, cwd, stubbed }) {
  const own = studioMountRoot(INSTALL);
  const here = projectOf(cwd);
  if (env.NODE_TEST_CONTEXT && !within(tmpdir(), own)) {
    if (stubbed && here && within(tmpdir(), here)) return here;
    refuse("BUDGET_NOT_SET", "a test spends only from a temp project, with a stubbed network");
  }
  if (!within(INSTALL, cwd) && !(here && within(own, here)))
    refuse("WORKDIR_MISMATCH", `this generator belongs to ${own}, so run it from that project`);
  return own;
}

/** How many images a call makes: only OpenAI reads `n`, the others make one whatever it says. */
export function imageCount({ provider, n }) {
  if (!Number.isInteger(n ?? 1) || (n ?? 1) < 1)
    refuse("BAD_FIELD", "n must be a whole number from 1");
  return provider === "openai" ? (n ?? 1) : 1;
}

/** What a paid call is, in the one form both the reservation and the generator state it. */
export function spendCall({ provider, model, size, quality }) {
  const id = canonicalModelId(model ?? (provider === "openai" ? DEFAULT_OPENAI_IMAGE_MODEL : ""));
  const tiered = provider === "openai" || Boolean(PRICING[id]?.perQualityUsd);
  return {
    provider,
    model: id,
    size: provider === "google" ? googleSizeFor(id, size) : (size ?? "1024x1024"),
    quality: tiered ? (quality ?? "auto") : null, // only these models are asked for a quality
  };
}
const sameCall = (a, b) =>
  ["provider", "model", "size", "quality", "seconds"].every(
    (k) => (a[k] ?? null) === (b[k] ?? null),
  );

/** The table price of one image, or null when the table has none. */
function priceOf(call, { refCount = 0, perception } = {}) {
  // RunComfy's flat rate is a guess for a model the harness does not list, so it is no price here.
  if (call.provider === "runcomfy" && !PRICING[call.model]) return null;
  const ask = { ...call, perception, refCount, pricing: PRICING };
  const usd = priceKnown(ask) ? estimateCostDetailed(ask).estCostUsd : null;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

/** The most one image can cost: an "auto" quality is priced at its dearest tier. */
function worstPriceOf(call, extras) {
  if (call.quality !== "auto") return priceOf(call, extras);
  const tiers = QUALITY_TIERS.map((quality) => priceOf({ ...call, quality }, extras));
  return Math.max(...tiers.filter(Boolean), 0) || null;
}

/**
 * Use up one call the held item `ref` lists, or refuse. `price` is the call's known price, null when
 * only a human-approved figure exists. `e.drawn`: the money may already have been spent.
 */
function draw(root, ref, call, count, price) {
  const deny = (why, drawn = false) => {
    const message = `the spend reservation ${ref} ${why}; nothing was sent to the provider`;
    throw Object.assign(new StoreError("RESERVATION_INVALID", message), { drawn });
  };
  const cut = ref.indexOf("/");
  const [op, item] = [ref.slice(0, cut), ref.slice(cut + 1)];
  withLock(paths(root).ledgerLock, () => {
    let left = null;
    let calls = [];
    const used = new Set();
    for (const e of readEvents(root)) {
      if (e.op !== op) continue;
      const at = e.kind === "reserved" ? (e.items ?? []).indexOf(item) : -1;
      if (at >= 0) {
        left = reservationShares(e)[at];
        calls = e.calls?.[at] ?? [];
      } else if (e.item === item && e.kind === "drawn") {
        left -= e.usd;
        used.add(e.call);
      } else if (e.item === item) deny("is already settled", true);
    }
    if (left === null) deny("is not in the ledger");
    const k = calls.findIndex((c, i) => !used.has(i) && count === 1 && sameCall(c, call));
    if (k < 0) {
      const what = Object.values(call).filter((v) => v != null);
      const drawn = calls.some((c, i) => used.has(i) && sameCall(c, call));
      deny(`holds no unused call for ${count} x ${what.join(" ")}`, drawn);
    }
    const usd = price ?? calls[k].approvedUsd;
    if (!Number.isFinite(usd) || usd <= 0) deny(`has no known price for ${call.model}`);
    if (usd > left + EPSILON) deny(`has $${left.toFixed(4)} left of the $${usd} this costs`);
    appendEvent(root, { op, kind: "drawn", usd, item, call: k });
  });
}

/**
 * admitSpend(request) -> settle({ status, usd }), or throws before any provider call.
 * status: "charged" (usd: the billed figure, else the estimate), "released" (certainly not billed),
 * or "unknown" (it may have been billed: the reservation keeps counting against the cap).
 * `stubbed`: the caller injected its own fetch (tests).
 */
export function admitSpend(
  request,
  { env = process.env, cwd = process.cwd(), stubbed = false } = {},
) {
  if (request.provider === "comfyui-local") return () => {}; // runs on this computer: free
  const count = imageCount(request);
  const call = spendCall(request);
  const project = governingProject({ env, cwd, stubbed });
  const root = storeRoot(project);
  if (env[SPEND_ITEM_ENV]) {
    // References are left out, as in the quote the reservation was made from.
    draw(root, env[SPEND_ITEM_ENV], call, count, priceOf(call, { perception: request.perception }));
    return () => {}; // the holder settles its own reservation
  }
  const each = worstPriceOf(call, request);
  if (each == null)
    refuse(
      "UNPRICED_MODEL",
      `no known price for ${call.model || "this model"} (${call.size}, ${call.quality ?? "no quality"}), so the spending cap cannot be checked. Use art-gen.mjs: a declared price needs a human's approval`,
    );
  return hold(project, root, call.model, each * count, env);
}

/**
 * admitCall(call, usd) -> settle: admitSpend for a call another module prices (video-spend.mjs).
 * `ref` names the ledger item that already holds this call's money.
 */
export function admitCall(
  call,
  usd,
  { ref, env = process.env, cwd = process.cwd(), stubbed = false } = {},
) {
  const project = governingProject({ env, cwd, stubbed });
  const root = storeRoot(project);
  if (!Number.isFinite(usd) || usd <= 0)
    refuse("UNPRICED_MODEL", `no known price for ${call.model}, so the cap cannot be checked`);
  if (!ref) return hold(project, root, call.model, usd, env);
  draw(root, ref, call, 1, usd);
  return () => {}; // the holder settles its own reservation
}

/** Reserve `usd` for one call under the project's limits; returns its settle. */
function hold(project, root, model, usd, env) {
  const caps = spendCaps(project, env);
  if (caps.configError) refuseConfig(caps.configError, caps.configCode); // before creating a store
  if (!existsSync(root)) initStore(root, { cwd: project });
  const op = `gen_${randomUUID().replaceAll("-", "")}`;
  const item = "g-001";
  reserve(root, {
    operationId: op,
    idempotencyKey: op,
    count: 1,
    worstCaseUsd: usd,
    caps,
    runStartedAt: STARTED_AT,
    models: [model],
    itemUsd: [usd],
    allocate: () => [item],
  });
  markBatchSubmitted(root, { operationId: op, items: [item] });
  return ({ status, usd: billed }) => {
    if (status === "unknown") return;
    try {
      resolveItem(root, { op, kind: status, usd: billed ?? usd, item });
    } catch (e) {
      console.error(`[jen-generate] could not settle ${op}: ${e.message} (it still counts)`);
    }
  };
}

// The ONE rule for "this cost nothing", used for the cap and the cost ledger alike: the provider
// said no before doing any work, or was never reached. Every other failure (a 5xx, 408, a timeout,
// a dropped connection, an answer that cannot be read) may have been billed, so it counts.
const REFUSED = new Set([400, 401, 402, 403, 404, 422, 429]);
const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/**
 * `fetch` that remembers what a failure would mean for the bill: `seen.status` is "released" until
 * a POST is sent and while every one was refused, and "unknown" for good once one may have run.
 */
export function trackBilling(fetchFn) {
  const seen = { status: "released" };
  const tracked = async (url, init) => {
    if (init?.method !== "POST") return fetchFn(url, init);
    const before = seen.status;
    seen.status = "unknown";
    try {
      const res = await fetchFn(url, init);
      if (!res.ok && REFUSED.has(res.status)) seen.status = before;
      return res;
    } catch (e) {
      if (NEVER_SENT.has(e?.cause?.code)) seen.status = before;
      throw e;
    }
  };
  return { fetch: tracked, seen };
}
