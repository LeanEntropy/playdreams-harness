import nodeFs from "node:fs";
import nodePath from "node:path";
import {
  readBaseBlob,
  readBaseRecord,
  updateBaseRecord,
  writeBaseRecord,
} from "./install-base.mjs";

// Moving a file's recorded merge base forward once the project has resolved it. The base is
// always UPSTREAM's text (what the sidecar carried), never a merged candidate: the next 3-way merge
// must see the project's own edits as the project's, not as stock.
//
// `hash` is injected (hashContent) — importing install-into.mjs here would close an import cycle.

const SIDECAR_SUFFIX = ".harness-new";
const norm = (p) => String(p).replaceAll("\\", "/");

// entries: [{ rel, theirs, onDisk }] — base := hash(theirs); the blob is kept unless the file on
// disk IS that base (then the file itself is the base text).
export function advanceBase(
  root,
  entries,
  { fsLike = nodeFs, hash, version = null, commit = null },
) {
  const updates = new Map();
  for (const { rel, theirs, onDisk } of entries ?? []) {
    if (typeof theirs !== "string" || !rel) continue;
    const h = hash(theirs);
    updates.set(norm(rel), {
      hash: h,
      text: onDisk != null && hash(String(onDisk)) === h ? null : theirs,
    });
  }
  return updateBaseRecord(root, updates, { fsLike, version, commit });
}

// A sidecar written AFTER install finalized its record (an older updater's model-router sidecar):
// register its upstream bytes as pending directly. No record => nothing to attach it to.
export function registerPending(root, rel, theirs, { fsLike = nodeFs, hash }) {
  const rec = readBaseRecord(root, { fsLike });
  if (!rec || typeof theirs !== "string") return false;
  const h = hash(theirs);
  writeBaseRecord(
    root,
    { ...rec, blobs: new Map([[h, theirs]]), pending: { ...(rec.pending ?? {}), [norm(rel)]: h } },
    { fsLike },
  );
  return true;
}

// Pure. A pending path whose sidecar is gone and whose file exists was resolved by hand: its base
// becomes the pending (upstream) hash. A pending path whose file is gone is dropped, base untouched.
// A present sidecar means "not resolved yet" — never settled. Bytes are never consulted: "kept
// mine" leaves the file untouched and is a real resolution.
export function settlePending(record, { sidecarExists, fileExists }) {
  const pending = { ...(record?.pending ?? {}) };
  if (!record || !Object.keys(pending).length) return { record, settled: [], dropped: [] };
  const files = { ...record.files };
  const settled = [];
  const dropped = [];
  for (const [rel, h] of Object.entries(pending)) {
    if (!fileExists(rel)) {
      delete pending[rel];
      dropped.push(rel);
    } else if (!sidecarExists(rel)) {
      files[rel] = h;
      delete pending[rel];
      settled.push(rel);
    }
  }
  return {
    record: { ...record, files, pending },
    settled: settled.sort(),
    dropped: dropped.sort(),
  };
}

export const settleChecks = (root, fsLike = nodeFs) => ({
  sidecarExists: (rel) => fsLike.existsSync(nodePath.join(root, `${rel}${SIDECAR_SUFFIX}`)),
  fileExists: (rel) => fsLike.existsSync(nodePath.join(root, rel)),
});

// settlePending against the real tree, persisted unless write is false. Returns { settled, dropped }.
export function settleOnDisk(root, { fsLike = nodeFs, write = true } = {}) {
  const rec = readBaseRecord(root, { fsLike });
  const res = settlePending(rec, settleChecks(root, fsLike));
  if (write && (res.settled.length || res.dropped.length))
    writeBaseRecord(root, res.record, { fsLike });
  return { settled: res.settled, dropped: res.dropped };
}

// dryRun: nothing is written, so the line says "would record".
export function handResolvedLines(settled, prefix = "[update]", { dryRun = false } = {}) {
  if (!settled?.length) return [];
  return [
    `${prefix} ${dryRun ? "would record" : "recorded"} ${settled.length} hand-resolved file(s) (sidecar gone):`,
    ...[...settled].sort().map((p) => `  ${p}`),
  ];
}

const CONFLICT_MARKER = /^(<<<<<<< |=======|>>>>>>> )/m;

// The SOURCE path a destination maps back from: the inverse of install's resolveDest (a
// game-facing seed lives under gameDir in the project, at its manifest path in the harness).
export function sourceRelFor(rel, { candidates = [], resolveDest = (r) => r, gameDir = "." }) {
  const r = norm(rel);
  if (resolveDest(r, gameDir) === r && candidates.includes(r)) return r;
  return candidates.find((c) => resolveDest(c, gameDir) === r) ?? r;
}

// --mark-resolved: the project resolved these files by hand (the sidecar may already be gone).
// The incoming bytes come from the first source that exists: the sidecar on disk, the pending
// entry, or the upstream clone at record.commit — the last accepted only when its hash is a known
// stock/seed hash of the SOURCE path. No source, or merge-conflict markers still in the file:
// refused, named. Returns { lines, resolved, refused, removedTracked }.
export function markResolved(
  root,
  paths,
  {
    fsLike = nodeFs,
    hash,
    upstreamDir = null,
    gitRunner = null,
    stockHashes = null,
    seedHashes = null,
    gameDir = ".",
    resolveDest = (r) => r,
    tracked = new Set(),
  },
) {
  const record = readBaseRecord(root, { fsLike });
  const read = (p) => {
    try {
      return String(fsLike.readFileSync(nodePath.join(root, p), "utf8"));
    } catch {
      return null;
    }
  };
  const known = (src, h) =>
    [stockHashes?.[src], seedHashes?.[src]].some((l) => Array.isArray(l) && l.includes(h));
  const candidates = [...Object.keys(stockHashes ?? {}), ...Object.keys(seedHashes ?? {})];
  const lines = [];
  const accepted = [];
  const refused = [];
  for (const raw of paths) {
    const rel = norm(raw).replace(/\.harness-new$/, "");
    const refuse = (why) => {
      refused.push({ rel, why });
      lines.push(`[resolve-sidecars] REFUSED ${rel}: ${why}`);
    };
    // A real dotenv file (not an example) is never opened (lib/env-example-merge.mjs's rule).
    if (/(^|\/)\.env($|\.)/.test(rel) && !/\/?\.env[^/]*\.(example|sample|template)$/.test(rel)) {
      refuse("a dotenv file — never read or recorded automatically");
      continue;
    }
    const onDisk = read(rel);
    if (onDisk == null) {
      refuse("no file at that path");
      continue;
    }
    if (CONFLICT_MARKER.test(onDisk)) {
      refuse("the file still contains merge-conflict markers — finish the merge first");
      continue;
    }
    let theirs = read(`${rel}${SIDECAR_SUFFIX}`);
    let source = theirs != null ? "sidecar" : null;
    const ph = record?.pending?.[rel];
    if (theirs == null && ph) {
      const t = readBaseBlob(root, ph, { fsLike });
      if (t != null && hash(t) === ph) [theirs, source] = [t, "pending"];
    }
    if (theirs == null && record?.commit && upstreamDir && typeof gitRunner === "function") {
      const src = sourceRelFor(rel, { candidates, resolveDest, gameDir });
      try {
        const t = String(gitRunner(["show", `${record.commit}:${src}`], upstreamDir));
        if (known(src, hash(t))) [theirs, source] = [t, "upstream"];
      } catch {
        /* not in the clone at that commit — no source */
      }
    }
    if (theirs == null) {
      refuse("no incoming version found (no sidecar, no pending entry, no verified upstream copy)");
      continue;
    }
    accepted.push({ rel, theirs, onDisk, source });
  }
  const removedTracked = [];
  if (accepted.length) {
    advanceBase(root, accepted, { fsLike, hash });
    for (const a of accepted) {
      if (a.source === "sidecar") {
        fsLike.rmSync(nodePath.join(root, `${a.rel}${SIDECAR_SUFFIX}`), { force: true });
        if (tracked.has(`${a.rel}${SIDECAR_SUFFIX}`))
          removedTracked.push(`${a.rel}${SIDECAR_SUFFIX}`);
      }
      lines.push(`[resolve-sidecars] marked resolved: ${a.rel} (base from the ${a.source})`);
    }
  }
  if (removedTracked.length)
    lines.push(
      `[resolve-sidecars] NOTE: ${removedTracked.length} removed sidecar(s) were TRACKED in git and will appear as deletions in your next commit: ${removedTracked.join(", ")}`,
    );
  return { lines, resolved: accepted.map((a) => a.rel), refused, removedTracked };
}
