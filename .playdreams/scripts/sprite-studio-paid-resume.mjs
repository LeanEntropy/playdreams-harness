// What a studio host does with the paid jobs another host left unfinished, at its start and every
// minute (a killed host leaves a lease that must run out first). It NEVER submits.
//   video with a saved job number      polled to its end and recorded (driveTakes); no second payment.
//                                      Also one that is overdue or had trouble, once the time
//                                      written for its next question is near
//   video cut off while being sent     outcome unknown: stays counted, listed for the user
//   video reserved and never sent      released once no batch can still be running: its record is
//                                      closed under its lease, so a late submit of it is refused
//   image reserved and never sent      only listed: it has no record to close, and a repeat of the
//                                      same request, from any tool on this ledger, may still send it
//   image with a RunComfy request id   collected by it (sprite-studio-jobs-collect.mjs)
//   image cut off while being sent     outcome unknown, as above
// Each job is worked under its own lease with an owner no other host has, so two hosts that sweep at
// once cannot collect or record one job twice.
import { randomUUID } from "node:crypto";
import { resolveItem } from "./sprite-studio-budget.mjs";
import { defaultImportFn, driveTakes, isDriven } from "./sprite-studio-generate-run.mjs";
import { claimLease, finalizeJob, readJobRecord, releaseLease } from "./sprite-studio-jobs.mjs";
import {
  collectAcceptedJobs,
  notCollectable,
  runcomfyCollector,
} from "./sprite-studio-jobs-collect.mjs";
import { images } from "./sprite-studio-paid-report.mjs";
import { scanTakes } from "./sprite-studio-reconcile.mjs";
import { providerForTake, realProviderCtx } from "./sprite-studio-take-plan.mjs";
import { billingOf } from "./sprite-studio-take-resolve.mjs";
import { recoverTake, takeLocator } from "./sprite-studio-take-run.mjs";
import { dueInMs } from "./sprite-studio-take-wait.mjs";

export const SWEEP_MS = 60_000;
/** Far longer than a whole batch of takes can need to be sent. */
export const STALE_RESERVED_MS = 60 * 60_000;
const COLLECT_TRIES = 5; // per host: an id the provider no longer knows is not asked for ever
const IN_FLIGHT = new Set(["submitted", "running", "downloading", "cancel-requested"]);
const OPEN_VIDEO = new Set([...IN_FLIGHT, "timed-out-unknown"]);

/** Give back the money of a take that was reserved and never sent. True when it was released. */
function releaseReserved(root, ids, now) {
  const locator = takeLocator(root, ids);
  const owner = `release_${randomUUID()}`;
  const iso = () => new Date(now()).toISOString();
  claimLease(root, ids.takeId, { owner, now, locator }); // a submit refuses a take with a live lease
  try {
    const rec = readJobRecord(root, ids.takeId, locator);
    if (rec.jobState !== "reserved" || rec.providerJobId) return false;
    const reason = "never sent: the studio closed first";
    const usd = rec.reservedUsd;
    resolveItem(root, { op: rec.operationId, kind: "released", usd, item: ids.takeId, reason });
    const free = { billingStatus: "not-charged", actualUsd: 0, reservedUsd: 0 };
    const billing = { ...billingOf(rec), ...free };
    finalizeJob(root, ids.takeId, {
      jobState: "failed",
      billing,
      error: reason,
      now: iso,
      locator,
    });
    return true;
  } finally {
    releaseLease(root, ids.takeId, { locator, owner });
  }
}

/** One take → "resume", "unknown", "released" or null (nothing to do here, or not ours to touch). */
function decide(root, t, now) {
  const { characterId, actionId, takeId, rec } = t;
  const ids = { characterId, actionId, takeId };
  if (rec.kind !== "take" || rec.lease?.expiresAt > now() || isDriven(root, ids)) return null;
  if (rec.providerJobId)
    return OPEN_VIDEO.has(rec.jobState) && dueInMs(rec, now()) <= SWEEP_MS ? "resume" : null;
  if (rec.jobState === "submitting")
    return recoverTake(root, ids, { now })?.jobState === "submitted-without-job-id"
      ? "unknown"
      : null;
  // An unreadable time is no proof that the reservation is old, so it is left alone.
  if (rec.jobState !== "reserved" || !(now() - Date.parse(rec.updatedAt) >= STALE_RESERVED_MS))
    return null;
  return releaseReserved(root, ids, now) ? "released" : null;
}

/** Is there an image job the collection could move? It locks every record, so not for nothing. */
const imageWork = (root, now, tries) =>
  images(root).some(({ id, rec }) => {
    if (rec.lease?.expiresAt > now() || (tries.get(id) ?? 0) >= COLLECT_TRIES) return false;
    if (rec.jobState === "submitting" && !rec.providerJobId) return true;
    return IN_FLIGHT.has(rec.jobState) && notCollectable(rec) === null;
  });

/**
 * One sweep over the store of `studio` (the Sprite Studio context: root, cfg, deps?, paidWork?).
 * → { resumed, unknown, released, waiting, images, driving }: ids per outcome, `waiting` for a video
 * whose provider key is missing, `driving` the promise of the polling it started.
 */
export async function resumePaidJobs(studio, { now = Date.now, tries = new Map(), log } = {}) {
  const { root } = studio;
  const out = { resumed: [], unknown: [], released: [], waiting: [], images: [], driving: null };
  const drives = [];
  for (const t of scanTakes(root)) {
    const ids = { characterId: t.characterId, actionId: t.actionId, takeId: t.takeId };
    const id = Object.values(ids).join("/");
    try {
      const verdict = decide(root, t, now);
      if (verdict === "unknown" || verdict === "released") out[verdict].push(id);
      if (verdict !== "resume") continue;
      const provider = providerForTake(studio, ids);
      const ctx = studio.deps?.providerCtx ?? realProviderCtx(studio, provider);
      if (!studio.deps?.provider && !provider.retired && !ctx?.apiKey) {
        out.waiting.push(id);
        continue;
      }
      out.resumed.push(id);
      const importFn = studio.deps?.importFn ?? defaultImportFn;
      const opts = {
        paid: studio.paidWork,
        firstWaitMs: dueInMs(t.rec, now()),
        ...studio.deps?.driveOpts,
      };
      drives.push(driveTakes(root, [ids], { provider, ctx, importFn }, opts));
    } catch (e) {
      if (e?.code !== "LEASE_HELD") log?.(`could not look at the video ${id}: ${e.message}`);
    }
  }
  out.driving = Promise.all(drives);
  if (!imageWork(root, now, tries)) return out;
  const chain = studio.cfg?.runcomfyChain ?? [];
  const collect = studio.deps?.collect ?? runcomfyCollector({ chain });
  const ask = async (rec) => {
    const n = tries.get(rec.itemId) ?? 0;
    if (n >= COLLECT_TRIES || (!studio.deps?.collect && !chain.length)) return { state: "pending" };
    try {
      return await collect(rec);
    } catch (e) {
      tries.set(rec.itemId, n + 1);
      throw e;
    }
  };
  for (const r of await collectAcceptedJobs(root, { collect: ask, now, timedOut: false })) {
    if (r.action === "collected") out.images.push(r.itemId);
    if (r.jobState === "submitted-without-job-id") out.unknown.push(r.itemId);
  }
  return out;
}

/** Sweep now and every `everyMs` until stop(); a closing host sweeps no more. */
export function startPaidResume(studio, { everyMs = SWEEP_MS, now = Date.now } = {}) {
  const log = (text) => console.error(`[playdreams] ${text}`);
  const tries = new Map();
  const told = new Set();
  let timer = null;
  let stopped = false;
  const sweep = async () => {
    if (stopped || studio.paidWork?.closing) return;
    try {
      const r = await resumePaidJobs(studio, { now, tries, log });
      if (r.resumed.length) log(`finishing paid videos from an earlier session: ${r.resumed}`);
      if (r.images.length) log(`collected paid images from an earlier session: ${r.images}`);
      const news = r.unknown.filter((id) => !told.has(id));
      for (const id of news) told.add(id);
      if (news.length)
        log(
          `the outcome of these paid jobs is unknown: ${news}. They may have been charged, stay counted in the limits and are never sent again (pd_status, unsettledPaidJobs)`,
        );
    } catch (e) {
      log(`could not look for unfinished paid jobs: ${e.message}`);
    }
    if (stopped) return;
    timer = setTimeout(sweep, everyMs);
    timer.unref?.();
  };
  timer = setTimeout(sweep, 0);
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
