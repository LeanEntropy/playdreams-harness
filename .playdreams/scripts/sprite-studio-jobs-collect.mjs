// Restart COLLECTION: a job whose provider accepted it (its request id is on the record, the
// receipt runOne writes the moment the provider answers) is fetched BY THAT ID after a crash,
// instead of being handed to a human. It never submits: the only network calls are the
// provider's read endpoints (runcomfy-poll.mjs collectRunComfy: GET status / result / image).
//
// Decision table, per record the restart sweep (recoverJobs) calls "resume":
//   runcomfy + providerJobId + the stored request (resume.opts)
//       completed  -> bytes committed as the original call would have, billed, succeeded
//       pending    -> left as it is (submitted, lease released); the next sweep looks again
//       failed     -> provider-failed-unknown: the provider ended it, billing unconfirmed -> human
//       throws     -> left as it is; reported, the next sweep looks again
//   anything else (no id, another backend, no stored request) -> manual-reconciliation, untouched
// timed-out-unknown (a poll that ran out of time) is collected the same way WHEN its record holds
// the request id; every other record recoverJobs routes to a human (submitted-without-job-id,
// unreadable, ...) passes straight through: collection only ever NARROWS the manual set.
// The state is checked again under the lease (a record read before it may be stale), and one
// record's error is that record's outcome: its lease is released and the sweep carries on.
// A collected image is copied to the job's --out in its checkout, as a normal completion is.
// --dry-run is fully read-only: no lease, no patch, no lock (recoverJobs dryRun).
//
//   node .playdreams/scripts/sprite-studio-jobs-collect.mjs [--root <studio store>] [--dry-run]
// Exit: 0 after the report (records left for a human are LISTED, never a failure), 2 usage or no
// studio folder.
import "./lib/script-run.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deliver } from "./art-gen-deliver.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { tokenForSlot } from "./lib/runcomfy-tokens.mjs";
import { collectRunComfy } from "./runcomfy-poll.mjs";
import { applyBillingOutcome, ledgerEventFor } from "./sprite-studio-billing.mjs";
import { resolveItem } from "./sprite-studio-budget.mjs";
import { composePrompt } from "./sprite-studio-image-args.mjs";
import { commitImage } from "./sprite-studio-image-commit.mjs";
import { planFor } from "./sprite-studio-image-plan.mjs";
import {
  claimLease,
  finalizeJob,
  patchJobRecord,
  readJobRecord,
  releaseLease,
} from "./sprite-studio-jobs.mjs";
import { recoverJobs } from "./sprite-studio-jobs-recover.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

const COLLECTABLE_STATES = new Set(["submitted", "running", "downloading", "timed-out-unknown"]);
const BILLING_KEYS = ["estimatedUsd", "reservedUsd", "billingStatus", "actualUsd", "billingBasis"];
const isoOf = (now) => () => new Date(now()).toISOString();

/** Why a record cannot be collected automatically, or null when it can. */
export function notCollectable(rec) {
  if (!COLLECTABLE_STATES.has(rec?.jobState)) return `state ${rec?.jobState}`;
  if (!rec.providerJobId) return "no provider request id";
  if (rec.request?.backend !== "runcomfy") return `no collector for ${rec.request?.backend}`;
  if (!rec.resume?.opts || rec.resume.opts.job?.perception) return "no stored request";
  return null;
}

/** The default provider read: RunComfy by id, with the token slot that submitted it. */
export const runcomfyCollector =
  ({ chain = [], fetch: f = fetch, apiBase } = {}) =>
  (rec) =>
    collectRunComfy(rec.providerJobId, {
      apiBase,
      fetch: f,
      key: (tokenForSlot(chain, rec.tokenSlot ?? "primary") ?? chain[0])?.key ?? "",
    });

// The collected bytes -> a stored image, billed as the original call would have been.
function settle(root, rec, got, now) {
  const iso = isoOf(now);
  const opts = rec.resume.opts;
  const plan = planFor(root, opts, rec.itemId);
  writeFileSync(plan.outPath, got.bytes);
  const before = Object.fromEntries(BILLING_KEYS.map((k) => [k, rec[k]]));
  const usd = rec.resume.perItemUsd ?? rec.estimatedUsd ?? null;
  const billing = { status: "charged", usd, basis: "declared" };
  const item = { ok: true, outPath: plan.outPath, estCostUsd: usd };
  const committed = commitImage(root, opts, plan, rec.itemId, item, composePrompt(plan), {
    billing,
    now: iso,
  });
  const after = applyBillingOutcome(before, { status: "charged", usd });
  const event = ledgerEventFor(after, before, { op: rec.operationId, item: rec.itemId });
  if (event) resolveItem(root, event);
  const ok = Boolean(committed.stored) && !committed.failure;
  finalizeJob(root, rec.itemId, {
    jobState: ok ? "succeeded" : "failed",
    billing: after,
    error: committed.failure ?? null,
    result: committed.stored
      ? { imageId: rec.itemId, slug: committed.stored.slug, boundTo: committed.stored.boundTo }
      : null,
    now: iso,
  });
  if (!ok) return { action: "collected-rejected", reason: committed.failure, kept: plan.outPath };
  return { action: "collected", ...deliverOut(root, rec, opts) };
}

// The project home that holds a studio store (<home>/STORE_REL).
const homeOf = (root) => resolve(root, ...STORE_REL.split("/").map(() => ".."));

// The job's --out, written in the checkout the job was run in (resume.targetRoot), as art-gen-job
// delivers a normal completion. No --out or no recorded checkout: nothing to copy. The recorded
// root is a record field, not a trusted path: it must resolve to a LIVE working copy of this
// project (resolveWriteTarget), else the copy is refused with the reason and the image stays stored.
function deliverOut(root, rec, opts) {
  const out = opts.job?.out ?? null;
  const targetRoot = rec.resume?.targetRoot;
  if (!out || !targetRoot) return { imageId: rec.itemId, out: null };
  const home = homeOf(root);
  let target;
  try {
    target = resolveWriteTarget(home, { workdir: targetRoot });
  } catch (e) {
    const error = `stored ${rec.itemId} but did not write ${out}: ${e.code ?? "REFUSED"} ${e.message}`;
    return { imageId: rec.itemId, out: null, error };
  }
  const ctx = { target, repoRoot: home, actor: opts.actor };
  const r = deliver(ctx, root, { imageId: rec.itemId, ok: true }, out);
  return { imageId: rec.itemId, out: r.out, ...(r.error ? { error: r.error } : {}) };
}

async function collectOne(root, itemId, o) {
  const seen = readJobRecord(root, itemId);
  const why = notCollectable(seen);
  if (why) return { jobState: seen.jobState, action: "manual-reconciliation", reason: why };
  if (o.dryRun) return { jobState: seen.jobState, action: "would-collect", id: seen.providerJobId };
  const owner = `collect_${randomUUID()}`;
  o.beforeLease?.(itemId); // test seam: another process acting between the read and the lease
  try {
    claimLease(root, itemId, { owner, ttlMs: 5 * 60_000, now: o.now });
  } catch (e) {
    if (e.code === "LEASE_HELD") return { jobState: seen.jobState, action: "owned-elsewhere" };
    throw e;
  }
  try {
    return await collectLeased(root, itemId, owner, o);
  } catch (e) {
    // One record's failure (planFor, the image save, a refused write) is that record's outcome.
    tryRelease(root, itemId, owner);
    return { jobState: seen.jobState, action: "error", reason: e.message };
  }
}

/** Releases the lease only while it is still ours. Never throws. */
function tryRelease(root, itemId, owner) {
  try {
    if (readJobRecord(root, itemId).lease?.owner === owner) releaseLease(root, itemId);
  } catch (e) {
    console.error(`[jobs-collect] could not release ${itemId}'s lease: ${e.message}`);
  }
}

async function collectLeased(root, itemId, owner, o) {
  // Re-read UNDER the lease: another collector, or the original run, may have moved it on since.
  const rec = readJobRecord(root, itemId);
  const stale = rec.lease?.owner !== owner ? "lease lost" : notCollectable(rec);
  if (stale) {
    tryRelease(root, itemId, owner);
    return {
      jobState: rec.jobState,
      action: "skipped",
      reason: `changed under the lease: ${stale}`,
    };
  }
  let got;
  try {
    got = await o.collect(rec);
  } catch (e) {
    releaseLease(root, itemId);
    return { jobState: rec.jobState, action: "retry-later", reason: e.message };
  }
  if (got?.state === "completed")
    return { jobState: "succeeded", ...settle(root, rec, got, o.now) };
  if (got?.state === "failed") {
    patchJobRecord(
      root,
      itemId,
      { jobState: "provider-failed-unknown", error: got.reason, lease: null },
      { now: isoOf(o.now) },
    );
    return {
      jobState: "provider-failed-unknown",
      action: "manual-reconciliation",
      reason: got.reason,
    };
  }
  releaseLease(root, itemId);
  return { jobState: rec.jobState, action: "pending-at-provider" };
}

/**
 * The restart sweep, then collection of every record it would resume. Returns one entry per record
 * that is not terminal: { itemId, jobState, action, reason? }.
 * o = { collect(rec) -> {state,...}, now?, dryRun?, timedOut? }  (collect defaults to RunComfy, no
 * tokens; timedOut: false leaves a poll that ran out of time to the command: the host's own sweep)
 */
export async function collectAcceptedJobs(root, o = {}) {
  const now = o.now ?? Date.now;
  const collect = o.collect ?? runcomfyCollector();
  const out = [];
  for (const d of recoverJobs(root, { now, dryRun: Boolean(o.dryRun) })) {
    const manual = o.timedOut !== false && d.action === "manual-reconciliation";
    const timedOut = manual && d.jobState === "timed-out-unknown";
    if (d.action !== "resume" && !timedOut) {
      out.push(d);
      continue;
    }
    out.push({ itemId: d.itemId, ...(await collectOne(root, d.itemId, { ...o, now, collect })) });
  }
  return out;
}

async function main(argv) {
  const known = new Set(["--root", "--dry-run", "--help", "-h"]);
  const bad = argv.find((a, i) => a.startsWith("-") && !known.has(a) && argv[i - 1] !== "--root");
  const rootAt = argv.indexOf("--root");
  const usage =
    "usage: sprite-studio-jobs-collect.mjs [--root <studio store>] [--dry-run]\n" +
    "  collects accepted image jobs by their provider request id; never resubmits";
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage);
    return;
  }
  if (bad || (rootAt >= 0 && !argv[rootAt + 1])) {
    console.error(usage);
    process.exit(2); // usage error (a report CLI, not a gate)
  }
  const { storeRoot } = await import("./sprite-studio-paths.mjs");
  const { loadJenConfig } = await import("./jen-config.mjs");
  const root = rootAt >= 0 ? argv[rootAt + 1] : storeRoot(process.cwd());
  if (!existsSync(root)) {
    console.error(
      `[jobs-collect] no Art Studio folder at ${resolve(root)}: nothing was checked. Run this in the project folder, or name the studio with --root <studio store>`,
    );
    process.exit(2);
  }
  const chain = loadJenConfig(".").runcomfyChain ?? [];
  const results = await collectAcceptedJobs(root, {
    collect: runcomfyCollector({ chain }),
    dryRun: argv.includes("--dry-run"),
  });
  console.log(JSON.stringify(results, null, 2));
  const manual = results.filter((r) => r.action === "manual-reconciliation").length;
  console.error(`[jobs-collect] ${results.length} open record(s), ${manual} need a human`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main(process.argv.slice(2));
