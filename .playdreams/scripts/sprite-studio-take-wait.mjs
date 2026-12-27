// When a sent video job is asked about again, and when it is given up. A job with a number may be
// paid, so trouble never ends it: a dropped connection, a 5xx or a failed download only makes the
// next question wait longer. It ends without a clip only when the provider says for a day
// that it does not know the job, or when the provider's copy of it has expired. The money stays counted.
import { finalizeJob, patchJobRecord } from "./sprite-studio-jobs.mjs";

const HOUR = 60 * 60_000;
/** The rhythm of asking about a job that is being made. */
export const RUNNING_WAIT_MS = 5_000;
/** After this long without a result the job is shown as overdue and asked about less often. */
export const DEFAULT_TIMEOUT_MS = 15 * 60_000;
/** After this many failed questions in a row a polling loop ends; the studio's sweep goes on. */
export const DEFAULT_MAX_PROVIDER_ERRORS = 5;
export const defaultBackoff = (attempt) => Math.min(60_000, 2_000 * 2 ** Math.min(attempt, 5));
const OVERDUE_WAIT_MS = 60_000;
const MAX_WAIT_MS = HOUR;
const DEFAULT_LIFE_MS = 30 * 24 * HOUR; // for a provider that documents none
// A job ends without a clip only on evidence that lasts: at least this many questions, spread over a
// day, or a quarter of the storage time where that is shorter. Evidence is an answer that rules the
// clip out (`error.gone`: true, or why) or an age above the storage time.
const END_ANSWERS = 5;
const END_SPAN_MS = 24 * HOUR;
const MAX_CREDIT_MS = 2 * HOUR; // what one gap may count, so that no single clock reading can end a job
const NO_JOB = "the provider no longer knows this job";
const RETRY = "Reconcile can still try: node .playdreams/scripts/sprite-studio-reconcile.mjs";
const REQUEST_LIMIT_MS = 10 * 60_000;

const submittedMs = (rec) => {
  const t = Date.parse(rec.submittedAt ?? rec.createdAt);
  return Number.isFinite(t) ? t : 0; // unreadable: long ago, so it cannot be asked about for ever
};
const isoAt = (ms) => new Date(ms).toISOString();
// The older the job, the longer the wait: an outage of minutes costs seconds, one of a day an hour.
const waitFor = (least, age) => Math.max(least, Math.min(MAX_WAIT_MS, Math.round(age / 20)));

/** Milliseconds until the written time of the next question; 0 when it is due or not written. */
export function dueInMs(rec, now) {
  const wait = Date.parse(rec.nextPollAt ?? "") - now;
  return wait > 0 && wait <= MAX_WAIT_MS ? wait : 0; // a later time was written by a wrong clock
}

/** `ctx` for the free questions about one job: its request, and no single answer waits for ever. */
export const askCtx = (ctx, rec) => ({
  ...ctx,
  request: rec.request,
  ...(typeof ctx?.fetch === "function"
    ? {
        fetch: (url, init) =>
          ctx.fetch(url, { signal: AbortSignal.timeout(REQUEST_LIMIT_MS), ...init }),
      }
    : {}),
});

/** The job cannot be collected any more: closed as unresolved, its reservation retained. */
function giveUp(root, ids, why, { iso, loc }, saved = null) {
  const file = [ids.characterId, "actions", ids.actionId, "takes", ids.takeId, "clip.mp4"].join(
    "/",
  );
  const what = saved
    ? `${saved.problem.replace("is saved", () => `is saved as ${file}`)}, so the studio stopped trying`
    : `${why}, so the video can't be collected`;
  finalizeJob(root, ids.takeId, {
    jobState: "provider-failed-unknown",
    billing: { billingStatus: "unknown" },
    error: `${what}. It may have been charged and stays counted in the limits. ${RETRY}`,
    result: { providerTerminalState: "gone" },
    now: iso,
    locator: loc,
  });
  return { jobState: "provider-failed-unknown", providerTerminalState: "gone" };
}

const days = (ms) => Math.round((ms / (24 * HOUR)) * 10) / 10;

/** The evidence so far that the job is lost, with this question's; `why` once it is enough. */
function lost(rec, { now, provider }, gone) {
  const life = provider?.info?.jobLifeMs ?? DEFAULT_LIFE_MS;
  const tooOld = now() - submittedMs(rec) > life;
  const was = rec.lostSigns ?? null;
  if (!gone && !tooOld) return { signs: was, why: null };
  const gap = was ? Math.min(MAX_CREDIT_MS, Math.max(0, now() - was.at)) : 0;
  const signs = { count: (was?.count ?? 0) + 1, spanMs: (was?.spanMs ?? 0) + gap, at: now() };
  const enough = signs.count >= END_ANSWERS && signs.spanMs >= Math.min(END_SPAN_MS, life / 4);
  const why = gone ? (gone === true ? NO_JOB : gone) : `the job is older than ${days(life)} days`;
  return { signs, why: enough ? why : null };
}

/**
 * A question that brought no usable answer (`error`), or a clip that could not be downloaded. The
 * job stays open with the time of the next question; `handOver` tells the loop to leave it to the sweep.
 */
export function onProviderTrouble(root, ids, rec, opts, error) {
  const { iso, loc, now, maxProviderErrors, backoffMs } = opts;
  const providerErrorCount = (rec.providerErrorCount ?? 0) + 1;
  // A clip that can't be opened on this machine is no sign of a lost job: only its age counts.
  const savedClip = error?.saved ?? rec.savedClip;
  const { signs, why } = lost(rec, opts, error?.local ? false : error?.gone);
  if (why) return giveUp(root, ids, why, opts, savedClip);
  const lostSigns = error?.local && signs === rec.lostSigns ? null : signs;
  const waitMs = waitFor(backoffMs(providerErrorCount - 1), now() - submittedMs(rec));
  const patch = {
    ...{ providerErrorCount, lostSigns, lastPolledAt: iso() },
    ...(savedClip ? { savedClip } : {}),
    pollError: String(
      error?.message ?? error?.error?.message ?? "the provider answered with an unknown job state",
    ),
    pollAttempts: (rec.pollAttempts ?? 0) + 1,
    nextPollAt: isoAt(now() + waitMs),
  };
  patchJobRecord(root, ids.takeId, patch, { now: iso, locator: loc });
  const handOver = providerErrorCount >= maxProviderErrors || waitMs > OVERDUE_WAIT_MS;
  return { rescheduled: true, providerErrorCount, waitMs, handOver };
}

/** The provider says the job is still being made. */
export function onStillRunning(root, ids, rec, opts) {
  const { iso, loc, now, timeoutMs = DEFAULT_TIMEOUT_MS } = opts;
  const age = now() - submittedMs(rec);
  const { signs, why } = lost(rec, opts, false);
  if (why) return giveUp(root, ids, why, opts);
  const lostSigns = signs === rec.lostSigns ? null : signs; // unchanged: the job is known and not old
  const overdue = age > timeoutMs;
  const jobState = overdue ? "timed-out-unknown" : "running";
  const patch = {
    ...{ jobState, providerErrorCount: 0, lostSigns, pollError: null },
    pollAttempts: (rec.pollAttempts ?? 0) + 1,
    lastPolledAt: iso(),
    nextPollAt: isoAt(now() + (overdue ? waitFor(OVERDUE_WAIT_MS, age) : RUNNING_WAIT_MS)),
  };
  patchJobRecord(root, ids.takeId, patch, { now: iso, locator: loc });
  if (!overdue) return { rescheduled: true, jobState };
  return { jobState, again: rec.jobState === jobState };
}
