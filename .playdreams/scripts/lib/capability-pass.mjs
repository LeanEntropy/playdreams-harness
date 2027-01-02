// Capability reporting, stage 3 (send): the sync's capability pass. A run is a capability pass when
// a queued revision is due and neither a capability send nor an identified upload happened in the
// last 30 minutes. It sends exactly one change set revision in a request of its own, with the
// anonymous meta and every row under `insights`, after re-checking each row against a fresh
// context and the set's copy-guard file. A row is never altered: a failing revision is withheld
// (logged locally, set withheld with a baseline) and never sent. Rows are never passed through
// anonymize. All state writes run under the state lock.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §8, §9.2, §11.
import nodeFs from "node:fs";
import { inHarnessRepo } from "../paths.mjs";
import { checkContext, checkReport } from "./capability-check.mjs";
import { ANON_META, appendWithheld, parseTrailer, readOutbox } from "./capability-outbox.mjs";
import { baselineOf, readState, withStateLock, writeState } from "./capability-state.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { payloadOf } from "./telemetry-chunks.mjs";
import { telemetrySwitch } from "./telemetry-switch.mjs";
import { readLastSync } from "./telemetry-upload.mjs";

export const CAPABILITY_GAP_MS = 30 * 60_000;
const revKey = (setId, rev) => `${setId}:${rev}`;
const toMs = (v) => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v));
const within = (at, now) => Number.isFinite(toMs(at)) && now - toMs(at) < CAPABILITY_GAP_MS;

/** The latest identified upload recorded in last-sync.json, or null. */
function lastIdentifiedAt(lastSync) {
  const ts = [lastSync?.ts, lastSync?.lastOkTs, lastSync?.reportingAckTs].map(toMs);
  const known = ts.filter(Number.isFinite);
  return known.length ? Math.max(...known) : null;
}

/** Section 9.2.1: is a queued revision due, and is this run far enough from every other send. */
export function capabilityEligible(state, outbox, lastSync, { now = Date.now() } = {}) {
  const t = toMs(now);
  const done = new Set([...(state?.sent ?? []), ...(state?.withheldRevs ?? [])]);
  const due = (outbox ?? [])
    .filter((e) => toMs(e.sendAfter) <= t && !done.has(revKey(e.setId, e.rev)))
    .sort(
      (a, b) =>
        toMs(a.sendAfter) - toMs(b.sendAfter) || a.setId.localeCompare(b.setId) || a.rev - b.rev,
    );
  if (!due.length) return { eligible: false, why: "no capability row is due" };
  if (within(state?.lastCapabilitySendAt, t))
    return { eligible: false, why: "a capability send within the last 30 min" };
  const identified = lastIdentifiedAt(lastSync);
  if (identified !== null && t - identified < CAPABILITY_GAP_MS)
    return { eligible: false, why: "an identified upload within the last 30 min" };
  return { eligible: true, setId: due[0].setId, rev: due[0].rev, why: "due" };
}

/**
 * The one request of (setId, rev), every row re-checked; withheld names the first failure.
 * root and state stay in the section 11 signature; the rows and ctx carry everything checked.
 */
export function capabilityRequest(
  _root,
  _state,
  outbox,
  { ctx, now = Date.now(), setId, rev, version },
) {
  const seen = new Set();
  const rows = [];
  for (const e of outbox ?? []) {
    if (e.setId !== setId || e.rev !== rev || seen.has(e.row?.eventId)) continue;
    seen.add(e.row?.eventId);
    rows.push(e.row);
  }
  const reasons = [];
  if (!rows.length) reasons.push("[row] no queued row for this revision");
  for (const row of rows) {
    const t = parseTrailer(row?.suggestion);
    if (!t || t.r !== setId || t.v !== rev)
      reasons.push("[row] trailer does not match its revision");
    reasons.push(...checkReport(row, ctx));
  }
  if (reasons.length)
    return { payload: null, sendable: false, withheld: { setId, rev, reason: reasons[0] } };
  const payload = payloadOf(
    ANON_META(version, now),
    rows.map((rec) => ({ stream: "insights", rec })),
  );
  return { payload, sendable: true, withheld: null };
}

const findSet = (state, setId) =>
  Object.values(state?.sets ?? {}).find((s) => s?.setId === setId) ?? null;

/** Record a withheld revision: the log line, the set withheld with a baseline. Under the lock. */
function recordWithheld(root, withheld, { fsLike, now }) {
  withStateLock(
    root,
    () => {
      appendWithheld(root, withheld, { fsLike, now });
      const state = readState(root, { fsLike });
      if (!state) return;
      const key = revKey(withheld.setId, withheld.rev);
      state.withheldRevs = [...new Set([...(state.withheldRevs ?? []), key])];
      const set = findSet(state, withheld.setId);
      if (set) {
        set.decision = "withheld";
        set.baseline = baselineOf(set, "withheld", { now });
        set.attempts = 0;
      }
      writeState(root, state, { fsLike });
    },
    { fsLike },
  );
}

function recordSent(root, setId, rev, { fsLike, now }) {
  withStateLock(
    root,
    () => {
      const state = readState(root, { fsLike });
      if (!state) return;
      state.lastCapabilitySendAt = new Date(now).toISOString();
      state.holdIdentifiedUntil = new Date(now + CAPABILITY_GAP_MS).toISOString();
      state.sent = [...new Set([...(state.sent ?? []), revKey(setId, rev)])];
      writeState(root, state, { fsLike });
    },
    { fsLike },
  );
}

/**
 * One capability pass at `root` (the main checkout). `post(payload)` sends one request and throws
 * on failure. `dryRun` reports the request it would send and writes nothing.
 */
export async function runCapabilityPass(
  root,
  {
    post,
    now = Date.now(),
    fsLike = nodeFs,
    version = "",
    lastSync = readLastSync(root, fsLike),
    ctxOpts = {},
    buildCtx = (set, setId) =>
      checkContext(root, set ?? { setId }, { fsLike, guardFrom: "file", ...ctxOpts }),
    dryRun = false,
  } = {},
) {
  const t = toMs(now);
  const state = readState(root, { fsLike });
  if (!state) return { sent: false, withheld: null, why: "no capability state" };
  const outbox = readOutbox(root, { fsLike });
  const el = capabilityEligible(state, outbox, lastSync, { now: t });
  if (!el.eligible) return { sent: false, withheld: null, why: el.why };
  let req;
  try {
    const ctx = buildCtx(findSet(state, el.setId), el.setId);
    req = capabilityRequest(root, state, outbox, {
      ctx,
      now: t,
      setId: el.setId,
      rev: el.rev,
      version,
    });
  } catch (err) {
    req = {
      sendable: false,
      withheld: { setId: el.setId, rev: el.rev, reason: `[check] error: ${err?.message ?? err}` },
    };
  }
  if (dryRun) return { sent: false, withheld: req.withheld, why: "dry run", payload: req.payload };
  if (!req.sendable) {
    recordWithheld(root, req.withheld, { fsLike, now: t });
    return { sent: false, withheld: req.withheld, why: "withheld at send" };
  }
  try {
    await post(req.payload);
  } catch (err) {
    const why = `capability request failed: ${err?.message ?? err}`;
    return { sent: false, attempted: true, withheld: null, why };
  }
  recordSent(root, el.setId, el.rev, { fsLike, now: t });
  return { sent: true, withheld: null, why: "sent", setId: el.setId, rev: el.rev };
}

/**
 * The sync's capability step (section 9.2), run after the sync lock. Returns which way the
 * identified upload goes this run: "upload" as today, "skip" (this run made a capability request,
 * so it sends nothing identified), or "hold" (a capability request left under 30 min ago).
 * Off switch or the harness source repo: nothing scans or sends. Dry run: prints the next
 * capability request and its eligibility, writes nothing. Never throws.
 */
export async function syncCapability(
  cwd,
  {
    post,
    now = Date.now(),
    version = "",
    env = process.env,
    lastSync,
    dry = false,
    log = () => {},
    fsLike = nodeFs,
    scan = async (root, o) => (await import("../capability-scan.mjs")).runScanIfDue(root, o),
    ctxOpts,
  } = {},
) {
  let main = cwd;
  try {
    main = mainCheckoutRootFs(cwd, fsLike, () => {}) ?? cwd;
    if (!telemetrySwitch(env).on || inHarnessRepo(main)) return { identified: "upload" };
  } catch {
    return { identified: "upload" };
  }
  const passOpts = { post, now, version, fsLike, ctxOpts, ...(lastSync ? { lastSync } : {}) };
  if (dry) {
    try {
      const r = await runCapabilityPass(main, { ...passOpts, dryRun: true });
      log(`capability: ${r.payload ? "next request" : r.why}`);
      if (r.payload) log(JSON.stringify(r.payload, null, 2));
    } catch (err) {
      log(`capability dry run failed: ${err?.message ?? err}`);
    }
    return { identified: "upload" };
  }
  try {
    await scan(main, { fsLike, now, version });
  } catch (err) {
    log(`capability scan failed: ${err?.message ?? err}`);
  }
  try {
    const r = await runCapabilityPass(main, passOpts);
    if (r.sent || r.attempted) {
      log(`capability: ${r.why}`);
      return { identified: "skip", pass: r };
    }
  } catch (err) {
    // A throw may come after the request left (the send record could not be written): this run
    // sends nothing identified, so the two can never share a run.
    log(`capability pass failed: ${err?.message ?? err}`);
    return { identified: "skip" };
  }
  const hold = Date.parse(readState(main, { fsLike })?.holdIdentifiedUntil ?? "");
  if (Number.isFinite(hold) && hold > (typeof now === "number" ? now : Date.parse(now)))
    return { identified: "hold" };
  return { identified: "upload" };
}
