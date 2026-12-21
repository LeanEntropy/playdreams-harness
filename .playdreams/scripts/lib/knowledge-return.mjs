// THE RETURN PATH (general plan Wave R4) — what became of each lesson this project sent. A harness
// update ships the owner's decided records (with their `fromFingerprints` lineage) and the refusal
// feed (`refused.json`); reconcile maps every applied agent lesson/finding onto them and records the
// result on the candidate (`shared`) and in one map replay reads (`SHARED_MAP`):
//
//   local-only       kb.sendable false (failed a check, or refused before)
//   pending-send     sendable, not yet in exported.jsonl
//   sent             in exported.jsonl, no matching record or refusal
//   admitted         an approved record has this fingerprint and lists it in its lineage
//   admitted-edited  an approved record lists it first in its lineage under another fingerprint
//   merged           an approved record lists it later in its lineage (merge-into)
//   superseded       its record was retired and an approved successor exists (newest id)
//   retired          its record was retired with no successor
//   rejected         refused as not-general or already-covered (category recorded)
//   moved            rejected as not-general, and the owning agent wrote `moved: <L-id>`
//   withdrawn        refused as wrong or unsafe
//
// install() calls reconcileShared once per update; the automatic apply calls reconcileOne after each
// apply. Writes only under .playdreams/var/lessons/ (the map lives in a subdirectory, because every
// .json directly in var/lessons/ is a candidate). Locked, idempotent (a rerun writes nothing), never
// throws.
import nodeFs from "node:fs";
import { join } from "node:path";
import { candidatePath, readCandidate, writeCandidate } from "../lesson-events.mjs";
import { LESSONS_DIR } from "../paths.mjs";
import { AGENT_KINDS, MARKS } from "./agent-lesson-store.mjs";
import { readRefused, readStore } from "./field-knowledge-store.mjs";
import { withLock } from "./memory-lock.mjs";

export const SHARED_MAP = `${LESSONS_DIR}/shared/map.json`;
export const STATES = [
  "local-only",
  "pending-send",
  "sent",
  "admitted",
  "admitted-edited",
  "merged",
  "superseded",
  "retired",
  "rejected",
  "moved",
  "withdrawn",
];
// The owner decided it: never sent again, whatever its sendable flag says.
export const DECIDED = STATES.slice(3);
// The shared record replaces the local entry at replay.
export const IN_KB = ["admitted", "admitted-edited", "merged", "superseded"];
const EXPORTED = ".playdreams/var/knowledge/exported.jsonl";

const readText = (fsLike, root, rel) => {
  try {
    return fsLike.readFileSync(join(root, rel), "utf8");
  } catch {
    return null;
  }
};
const jsonLines = (text, onBad = () => {}) => {
  const out = [];
  for (const l of String(text ?? "").split(/\r?\n/)) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      onBad();
    }
  }
  return out;
};

/** Everything the mapping reads, once: store records, refusals, exported fingerprints, moved marks. */
export function loadShared(root, { fsLike = nodeFs, onSkip = () => {} } = {}) {
  const s = { records: [], refused: new Map(), exported: new Set(), moved: new Set(), skipped: 0 };
  try {
    const store = readStore(root, fsLike);
    s.skipped += store.skipped.length;
    for (const { text } of store.files)
      s.records.push(...jsonLines(text, () => s.skipped++).filter((r) => r?.id));
    s.refused = readRefused(root, { fsLike, onSkip });
    for (const e of jsonLines(readText(fsLike, root, EXPORTED))) s.exported.add(e?.fingerprint);
    for (const m of jsonLines(readText(fsLike, root, MARKS)))
      if (m?.mark === "moved" && m.id) s.moved.add(m.id);
    const v = JSON.parse(readText(fsLike, root, ".playdreams/harness-version.json") ?? "{}");
    s.version = typeof v?.version === "string" ? v.version : null;
  } catch {
    /* whatever loaded stands */
  }
  return s;
}

/** The newest approved successor of a retired record, following the supersede chain. */
function successorOf(records, id, seen = new Set()) {
  if (seen.has(id)) return null;
  seen.add(id);
  const next = records.find((r) => r.supersedes === id);
  if (!next) return null;
  const later = successorOf(records, next.id, seen);
  return later ?? (next.status === "approved" ? next : null);
}

/** `{ state, recordId, category?, rev? }` for one candidate. Pure. */
export function stateOf(c, s) {
  const fp = c.fingerprint;
  const lists = (r) => Array.isArray(r.fromFingerprints) && r.fromFingerprints.includes(fp);
  const hits = s.records.filter((r) => r.fingerprint === fp || lists(r));
  const live = hits.find((r) => r.status === "approved");
  if (live) {
    const at = live.fromFingerprints?.indexOf(fp) ?? -1;
    const state = at > 0 ? "merged" : live.fingerprint === fp ? "admitted" : "admitted-edited";
    return { state, recordId: live.id, rev: live.rev };
  }
  const gone = hits.find((r) => r.status === "retired");
  if (gone) {
    const next = successorOf(s.records, gone.id);
    return next
      ? { state: "superseded", recordId: next.id, rev: next.rev }
      : { state: "retired", recordId: gone.id, rev: gone.rev };
  }
  const category = s.refused.get(fp);
  if (category === "wrong" || category === "unsafe")
    return { state: "withdrawn", recordId: null, category };
  if (category) {
    const moved = category === "not-general" && s.moved.has(c.id);
    return { state: moved ? "moved" : "rejected", recordId: null, category };
  }
  if (s.exported.has(fp)) return { state: "sent", recordId: null };
  if (c.kb?.sendable !== true) return { state: "local-only", recordId: null };
  return { state: "pending-send", recordId: null };
}

const mapEntry = ({ state, recordId, category }) => ({
  state,
  recordId,
  ...(category ? { category } : {}),
});

/** Set `shared` on one applied agent candidate under its lock; `{ shared, changed }` or null. */
function markCandidate(root, id, s, fsLike) {
  const { value } = withLock(
    candidatePath(root, id),
    () => {
      const c = readCandidate(root, id, { fsLike });
      if (!c || !AGENT_KINDS.includes(c.kind) || c.status !== "applied") return null;
      const shared = { ...stateOf(c, s), harness: s.version ?? null };
      const changed = c.shared?.state !== shared.state;
      if (JSON.stringify(c.shared) !== JSON.stringify(shared))
        writeCandidate(root, { ...c, shared }, { fsLike });
      return { shared, changed };
    },
    { fsLike },
  );
  return value;
}

const writeIfChanged = (fsLike, root, rel, text) => {
  if (readText(fsLike, root, rel) === text) return;
  fsLike.mkdirSync(join(root, rel, ".."), { recursive: true });
  fsLike.writeFileSync(join(root, rel), text);
};
const mapText = (map) => {
  const sorted = Object.fromEntries(
    Object.keys(map)
      .sort()
      .map((k) => [k, map[k]]),
  );
  return `${JSON.stringify(sorted, null, 2)}\n`;
};
const readMap = (fsLike, root) => {
  try {
    const m = JSON.parse(readText(fsLike, root, SHARED_MAP) ?? "{}");
    return m && typeof m === "object" && !Array.isArray(m) ? m : {};
  } catch {
    return {};
  }
};

/** Applied agent candidate ids in var/lessons/; a torn file is counted, never read. */
function agentIds(root, fsLike, onTorn) {
  let names = [];
  try {
    names = fsLike.readdirSync(join(root, LESSONS_DIR)).filter((n) => /^L-.*\.json$/.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort()) {
    try {
      const c = JSON.parse(fsLike.readFileSync(join(root, LESSONS_DIR, n), "utf8"));
      if (AGENT_KINDS.includes(c?.kind) && c.status === "applied") out.push(c.id);
    } catch {
      onTorn();
    }
  }
  return out;
}

const bump = (o, k) => {
  o[k] = (o[k] ?? 0) + 1;
};

/**
 * Map every applied agent candidate after an update. Returns the counts for the install report:
 * `{ states, rejected, changed, changedRejected, skipped }` (changed* = this run's transitions,
 * which the update prints once). No candidates -> no map written. Never throws.
 */
export function reconcileShared(root, { fsLike = nodeFs, onSkip = () => {} } = {}) {
  const report = { states: {}, rejected: {}, changed: {}, changedRejected: {}, skipped: 0 };
  try {
    const ids = agentIds(root, fsLike, () => report.skipped++);
    if (!ids.length) return report;
    const s = loadShared(root, { fsLike, onSkip });
    report.skipped += s.skipped;
    withLock(
      join(root, SHARED_MAP),
      () => {
        const map = {};
        for (const id of ids) {
          const r = markCandidate(root, id, s, fsLike);
          if (!r) continue;
          map[id] = mapEntry(r.shared);
          const { state, category } = r.shared;
          bump(report.states, state);
          if (state === "rejected") bump(report.rejected, category);
          if (!r.changed) continue;
          bump(report.changed, state);
          if (state === "rejected") bump(report.changedRejected, category);
        }
        if (Object.keys(map).length) writeIfChanged(fsLike, root, SHARED_MAP, mapText(map));
      },
      { fsLike },
    );
  } catch {
    /* reconcile never fails an update */
  }
  return report;
}

/** Map one candidate right after its apply. Returns its `shared` value, or null. Never throws. */
export function reconcileOne(root, id, { fsLike = nodeFs } = {}) {
  try {
    const s = loadShared(root, { fsLike });
    let shared = null;
    withLock(
      join(root, SHARED_MAP),
      () => {
        const r = markCandidate(root, id, s, fsLike);
        if (!r) return;
        shared = r.shared;
        const map = readMap(fsLike, root);
        map[id] = mapEntry(r.shared);
        writeIfChanged(fsLike, root, SHARED_MAP, mapText(map));
      },
      { fsLike },
    );
    return shared;
  } catch {
    return null;
  }
}

/** install()'s one call: reconcile, name a skipped feed once on stderr, attach the update line. */
export function reconcileForInstall(root, fsLike = nodeFs) {
  const onSkip = (s) => console.error(`[knowledge] ${s.file} ignored: ${s.reason}`);
  const report = reconcileShared(root, { fsLike, onSkip });
  return { ...report, line: knowledgeReturnLine(report) };
}

/** The one update line, from this run's transitions; null when there is nothing to say. */
export function knowledgeReturnLine(report) {
  const ch = report?.changed ?? {};
  const rej = report?.changedRejected ?? {};
  const inKb = IN_KB.reduce((n, k) => n + (ch[k] ?? 0), 0);
  const parts = [];
  if (inKb) parts.push(`${inKb} lesson(s) from this project are now in the harness KB`);
  if (rej["not-general"]) parts.push(`${rej["not-general"]} rejected as not general`);
  if (rej["already-covered"]) parts.push(`${rej["already-covered"]} rejected as already covered`);
  if (ch.withdrawn) parts.push(`${ch.withdrawn} withdrawn`);
  if (ch.retired) parts.push(`${ch.retired} retired`);
  return parts.length ? `[knowledge] ${parts.join("; ")}` : null;
}
