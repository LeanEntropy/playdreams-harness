// The paid jobs that are not settled: their money stays counted in the limits, and nothing sends
// them again. pd_status lists them all, and withPaidJobs tells a session once about the recent ones
// that may have been lost, with its next art or studio answer. Read-only; never throws.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { liveHostSync, STUDIO_DIR_REL, studioHomeOf } from "./lib/studio-host-live.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { isImageId } from "./sprite-studio-ids.mjs";
import { outcomeOf, TERMINAL } from "./sprite-studio-jobs.mjs";
import { inspectJobRecord } from "./sprite-studio-jobs-recover.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { isTakeId, paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { scanTakes } from "./sprite-studio-reconcile.mjs";
import { choiceNow } from "./sprite-studio-take-choice.mjs";
import { uncollectable } from "./video-providers/retired-models.mjs";

const LISTED = 20;
const RECENT_MS = 7 * 24 * 60 * 60_000;
const ARRIVED_MS = 24 * 60 * 60_000;
const TELLS = /^(?:art_|studio_open$)/;

// What an agent must know per job, the most urgent first. "running" also covers a job whose host was
// just killed (until its claim runs out, up to 10 minutes, nobody can tell the two apart), and one
// that only the ledger knows, such as a direct generator call.
const OUTCOME = {
  unknown: "unknown: the provider may have charged for it; don't send it again",
  running: "still running or unknown: don't send it again",
  collecting: "sent; its result is still being collected: don't send it again",
  unsent: "reserved and not sent: not charged, but it counts in your limits",
};
const URGENCY = Object.keys(OUTCOME);
const TOLD = new Set(["unknown", "running"]);

// Settled record files by path, with the size and time they had: such a file is not read again.
const settled = new Map();
// Videos that arrived and were not chosen, by record file (sprite-studio-take-choice.mjs).
const kept = new Map();
const isSettled = (rec) => TERMINAL.has(rec.jobState) && rec.reconcileNeeded !== true;

/** The record in `file` through `read`, or null when it is settled or cannot be read. */
function openRecord(file, read) {
  let stamp;
  try {
    const s = statSync(file);
    stamp = `${s.mtimeMs}:${s.size}:${s.ino}`;
  } catch {
    return null;
  }
  if (settled.get(file) === stamp) return null;
  const rec = read(file);
  if (!rec || !isSettled(rec)) return rec ?? null;
  settled.set(file, stamp);
  if (rec.result?.import?.keptTake) kept.set(file, rec);
  return null;
}

/** Every image job record that is not settled, as { kind, id, rec }. No lock is taken. */
export function images(root) {
  const dir = paths(root).jobsDir;
  let files = [];
  try {
    files = readdirSync(dir);
  } catch {}
  return files
    .filter((f) => f.endsWith(".json") && isImageId(f.slice(0, -5)))
    .map((f) =>
      openRecord(
        join(dir, f),
        (record) => inspectJobRecord(root, f.slice(0, -5), { record }).rec ?? null,
      ),
    )
    .filter(Boolean)
    .map((rec) => ({ kind: "image", id: rec.itemId, rec }));
}

const readTake = (file) => openRecord(file, (f) => JSON.parse(readFileSync(f, "utf8")));
const videos = (root) =>
  scanTakes(root, readTake)
    .filter((t) => t.rec.kind === "take" && t.rec.jobState)
    .map((t) => ({ kind: "video", id: `${t.characterId}/${t.actionId}/${t.takeId}`, rec: t.rec }));

function verdictOf(rec, now) {
  if (rec.reconcileNeeded === true) return "unknown";
  // An overdue video with a number is asked about again by itself.
  if (rec.kind === "take" && rec.providerJobId && rec.jobState === "timed-out-unknown")
    return uncollectable(rec.request?.modelId) ? "unknown" : "collecting";
  try {
    if (outcomeOf(rec.jobState) === "unresolved") return "unknown";
  } catch {
    return "unknown";
  }
  if (rec.providerJobId) return isSettled(rec) ? null : "collecting";
  if (rec.jobState !== "submitting") return null;
  return rec.lease?.expiresAt > now ? "running" : "unknown";
}

/** Does the item of this ledger row have a job record that can be read, settled or not? */
function hasRecord(root, { op, item }, takes) {
  const of = (rec) => rec?.operationId === op;
  if (isImageId(item)) return of(inspectJobRecord(root, item).rec);
  return isTakeId(item) && takes().some((t) => t.takeId === item && of(t.rec));
}

/**
 * What only the ledger knows: reservations that were never sent, such as the rest of a batch after
 * a crash, and sent jobs without a readable record. A direct generator call never has one.
 */
function ledgerOnly(root, known) {
  let events = [];
  try {
    events = readEvents(root);
  } catch {
    return []; // the limits refuse every paid job then, and say why
  }
  const at = new Map(events.filter((e) => e.kind === "reserved").map((e) => [e.op, e.t]));
  let scanned = null;
  const takes = () => {
    scanned ??= scanTakes(root);
    return scanned;
  };
  return replayLedger(events)
    .unresolved.filter((u) => !known.has(`${u.op}/${u.item}`))
    .filter((u) => !u.submitted || !hasRecord(root, u, takes))
    .map((u) => ({
      ...{ kind: "reservation", id: `${u.op}/${u.item}`, usd: u.usd, jobNumber: null },
      ...{ state: u.submitted ? "submitted" : "reserved", updatedAt: at.get(u.op) ?? null },
      verdict: u.submitted ? "running" : "unsent",
    }));
}

const NOTE =
  "Every job here stays counted in your spending limits. Never repeat a call for one that may have been sent: tell the user. With a job number, ask the provider: node .playdreams/scripts/sprite-studio-reconcile.mjs (videos) or sprite-studio-jobs-collect.mjs (images). Without one, only the provider's own bill tells.";

// The recorded jobs that are not settled, and the keys the ledger knows them by.
function recorded(root, now) {
  const known = new Set();
  const jobs = [];
  for (const { kind, id, rec } of [...images(root), ...videos(root)]) {
    const verdict = verdictOf(rec, now);
    if (!verdict) continue;
    const reason = kind === "video" ? (uncollectable(rec.request?.modelId) ?? rec.pollError) : null;
    known.add(`${rec.operationId}/${rec.itemId}`);
    jobs.push({
      ...{ kind, id, state: rec.jobState, usd: rec.reservedUsd ?? null },
      ...{ jobNumber: rec.providerJobId ?? null, updatedAt: rec.updatedAt ?? null, verdict },
      ...(reason ? { reason } : {}),
      createdAt: rec.createdAt,
    });
  }
  return { jobs, known };
}

/** → { count, usd, jobs (the most urgent first, at most 20), note }, or null when all is settled. */
export function unsettledPaidJobs(root, { now = Date.now } = {}) {
  const { jobs, known } = recorded(root, now());
  const all = [...jobs, ...ledgerOnly(root, known)].sort(
    (a, b) =>
      URGENCY.indexOf(a.verdict) - URGENCY.indexOf(b.verdict) ||
      String(b.updatedAt).localeCompare(String(a.updatedAt)),
  );
  if (!all.length) return null;
  const usd = Number(all.reduce((s, j) => s + (j.usd ?? 0), 0).toFixed(4));
  const listed = all
    .slice(0, LISTED)
    .map(({ verdict, createdAt: _c, ...j }) => ({ ...j, outcome: OUTCOME[verdict] }));
  return { count: all.length, usd, jobs: listed, note: NOTE };
}

/**
 * Since when the live studio host runs the studio, in ms, or null when that cannot be told. It is
 * the time of its host.json, which it writes when it takes over and removes when it stops: the
 * `startedAt` inside is the start of its session, often long before that.
 */
function hostSince(root) {
  try {
    const home = studioHomeOf(resolve(root, ...STORE_REL.split("/").map(() => "..")));
    return liveHostSync(home) ? statSync(join(home, STUDIO_DIR_REL, "host.json")).mtimeMs : null;
  } catch {
    return null;
  }
}

// A "running" job is healthy, as far as anyone can tell, when the live host was there before it.
const healthy = (j, since) =>
  j.verdict === "running" && since !== null && Date.parse(j.createdAt ?? "") >= since;

/** The videos of `root` that arrived in the last day and wait, unchosen, for the user to look. */
function arrivals(root, now) {
  const inRoot = (file) => !escapesDir(relative(root, file));
  return [...kept].flatMap(([file, rec]) => {
    if (!inRoot(file) || !(now - Date.parse(rec.updatedAt) < ARRIVED_MS)) return [];
    const [characterId, , actionId, , takeId] = relative(root, file).split(/[\\/]/);
    const chosen = choiceNow(root, { characterId, actionId }, checkoutOf(root, rec.checkout));
    if (!chosen || chosen.selectedTake === takeId) return [];
    const id = `${characterId}/${actionId}/${takeId}`;
    return [{ id, verdict: "arrived", text: `${id} (${chosen.selectedTake} stays chosen)` }];
  });
}
const ARRIVED_NOTE =
  "arrived after another take was chosen or the choice could not be told, so it is saved but not chosen. Tell the user; art_approve_take chooses it.";

/** `call` with a line about each recent job that may be lost, once per session and outcome. */
export function withPaidJobs(call, rootOf, { now = Date.now } = {}) {
  const told = new Set();
  const key = (j) => `${j.id}|${j.verdict}`;
  return async (name, args, ctx) => {
    const res = await call(name, args, ctx);
    if (!TELLS.test(name) || !Array.isArray(res?.content)) return res;
    let fresh = [];
    let late = [];
    try {
      const root = rootOf();
      const since = hostSince(root);
      fresh = recorded(root, now()).jobs.filter(
        (j) =>
          TOLD.has(j.verdict) &&
          !told.has(key(j)) &&
          !healthy(j, since) &&
          now() - Date.parse(j.updatedAt ?? "") < RECENT_MS,
      );
      late = arrivals(root, now()).filter((j) => !told.has(key(j)));
    } catch {}
    for (const j of [...fresh, ...late]) told.add(key(j));
    const lines = [];
    if (late.length) lines.push(`[videos] ${late.map((j) => j.text).join("; ")}: ${ARRIVED_NOTE}`);
    const list = fresh
      .slice(0, LISTED)
      .map((j) => `${j.kind} ${j.id} ($${j.usd ?? "?"}): ${OUTCOME[j.verdict]}`)
      .join("; ");
    if (fresh.length) lines.push(`[paid jobs] ${list}. ${NOTE}`);
    if (!lines.length) return res;
    return { ...res, content: [...res.content, ...lines.map((text) => ({ type: "text", text }))] };
  };
}
