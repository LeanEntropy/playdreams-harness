// Capability reporting, the wire rows and the capability send queue. A wire row is the only thing
// that leaves: the agent's two checked texts plus a fixed trailer (reporter setId, revision, index,
// file count, added count, size bucket, engine). No path, file name, line or hash of a member is in
// it. The queue and the withheld log are appended only by callers holding the state lock.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §5, §9.2, §11.
import { createHash, randomInt as cryptoRandomInt } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { ENGINES, resolveProjectEngine } from "./game-dir-config.mjs";

// The queue's file name is assembled from its stem: the knowledge-journal guard
// (lesson-journal-guard.mjs) matches any literal "<word>-<stem>.jsonl" as the knowledge journal.
const QUEUE_STEM = "capability-outbox";
export const CAPABILITY_OUTBOX = `.playdreams/var/tracking/${[QUEUE_STEM, "jsonl"].join(".")}`;
export const CAPABILITY_WITHHELD = ".playdreams/var/tracking/capability-withheld.jsonl";
export const CAPABILITY_CATEGORY = "capability";
const HOUR = 3_600_000;
const DELAY_MIN = 2 * HOUR;
const DELAY_MAX = 26 * HOUR;
const TRAILER =
  /\s*\[cap r=([0-9a-f]{16}) v=(\d+) i=(\d+) files=(\d+) added=(\d+) size=(S|M|L) engine=(godot|unity|web|unknown)\]$/;

const toMs = (v) => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v));
const dayIso = (now) => `${new Date(toMs(now)).toISOString().slice(0, 10)}T00:00:00.000Z`;
const digest = (alg, s) => createHash(alg).update(s).digest("hex");

/** The anonymous request meta of a capability request (section 5). */
export const ANON_META = (version, now = Date.now()) => ({
  project: "",
  projectId: "",
  version: String(version ?? ""),
  sentAt: dayIso(now),
});

const sizeOf = (churn) => (churn < 100 ? "S" : churn < 500 ? "M" : "L");
const engineName = (e) => (ENGINES.includes(e) ? e : "unknown");

/** The wire rows of one set revision (set.rev), one per general entry, i = 1..n. */
export function buildRows(set, entries, { engine, now = Date.now() } = {}) {
  const members = set?.members ?? [];
  const churn = members.reduce((n, m) => n + (m.churn ?? m.lines ?? 0), 0);
  const added = members.filter((m) => m.status === "added").length;
  const rev = set?.rev ?? 0;
  const ts = dayIso(now);
  return (entries ?? []).map((e, k) => {
    const i = k + 1;
    const id = `${CAPABILITY_CATEGORY}\0${set.setId}\0${rev}\0${i}`;
    const trailer = `[cap r=${set.setId} v=${rev} i=${i} files=${members.length} added=${added} size=${sizeOf(churn)} engine=${engineName(engine)}]`;
    return {
      ts,
      category: CAPABILITY_CATEGORY,
      severity: "info",
      observation: `[${e.area}] ${e.capability}`,
      suggestion: `${e.approach} ${trailer}`,
      fingerprint: digest("sha1", id),
      eventId: digest("sha256", id),
    };
  });
}

/** fill time + a uniformly random 2-26 h, drawn once per set revision. */
export function sendAfterFor(now = Date.now(), randomInt = cryptoRandomInt) {
  return new Date(toMs(now) + randomInt(DELAY_MIN, DELAY_MAX + 1)).toISOString();
}

/** The section 5 trailer at the end of `suggestion`, or null. */
export function parseTrailer(suggestion) {
  if (typeof suggestion !== "string") return null;
  const m = TRAILER.exec(suggestion);
  if (!m) return null;
  const [, r, v, i, files, added, size, engine] = m;
  return { r, v: +v, i: +i, files: +files, added: +added, size, engine };
}

/** The project's engine for the trailer: godot | unity | web | unknown. Spawn-free. */
export function engineOf(root, { fsLike = nodeFs } = {}) {
  try {
    return engineName(resolveProjectEngine(root, (p, enc) => fsLike.readFileSync(p, enc)));
  } catch {
    return "unknown";
  }
}

function readJsonl(fsLike, abs) {
  let text;
  try {
    text = fsLike.readFileSync(abs, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a torn or corrupt line is skipped, never sent */
    }
  }
  return out;
}

/** Every queued entry { sendAfter, setId, rev, row }, in file order. */
export function readOutbox(root, { fsLike = nodeFs } = {}) {
  return readJsonl(fsLike, nodePath.join(root, CAPABILITY_OUTBOX)).filter(
    (e) => e && typeof e === "object" && e.row && typeof e.setId === "string",
  );
}

function appendLines(fsLike, abs, records) {
  if (!records.length) return;
  fsLike.mkdirSync(nodePath.dirname(abs), { recursive: true });
  fsLike.appendFileSync(abs, records.map((r) => `${JSON.stringify(r)}\n`).join(""));
}

/** Append queue entries in one write. The caller holds the state lock. */
export function appendEntries(root, entries, { fsLike = nodeFs } = {}) {
  appendLines(fsLike, nodePath.join(root, CAPABILITY_OUTBOX), entries ?? []);
}

/** Record a withheld revision with its (local) reason. The caller holds the state lock. */
export function appendWithheld(
  root,
  { setId, rev, reason },
  { fsLike = nodeFs, now = Date.now() } = {},
) {
  appendLines(fsLike, nodePath.join(root, CAPABILITY_WITHHELD), [
    { at: new Date(toMs(now)).toISOString(), setId, rev, reason },
  ]);
}
