// The append-only PUBLISH LEDGER — the durable record of what the harness actually pushed to a
// store, and the before-push snapshot of the listing tree it pushed from.
//
// WHY IT EXISTS: `fastlane supply` uploads the ENTIRE fastlane metadata tree as a side effect of a
// binary upload, and Play listing text/images are APP-LEVEL, not per-track. An internal-track AAB
// upload therefore republished unreviewed WIP screenshots to the PRODUCTION listing, and it went
// unnoticed for days because NOTHING recorded what the publisher had published. The revert had to be
// reconstructed from git history and one slot could never be established at all. store-deploy.mjs now
// defaults to skipping metadata (see fastfileContent/supplyfileContent/uploadArgs), and every push it
// makes lands here first.
//
// TWO ROWS PER PUSH, both appended, never edited:
//   1. `publish`  — written BEFORE the spawn, so an interrupted or crashed push is still on the record.
//   2. `result`   — written after, carrying the exit status, linked by `id`.
//
// HONEST SCOPE: the snapshot captures the LOCAL fastlane tree the push is about to send. It is not a
// read of the live store — that needs an API round-trip this module deliberately does not make. What
// it gives you is (a) exactly what was sent, hashed, and (b) for anything pushed through this tool
// before, the previous push's snapshot IS the prior store state, which is what makes an unintended
// overwrite diagnosable and revertible.
//
// Ledger + snapshots live under the neutral release dir `.playdreams/var/release/`, single-written by
// the release tool (hooks/release-guard.mjs denies tool writes there), and are COMMITTED with the
// game — an audit trail nobody can read is not an audit trail. They used to live in Dani's var dir;
// lib/release-ledger-migrate.mjs moves an old ledger (update step + store-deploy's first write), and
// readLedger reads the old home until then. Snapshots copy TEXT verbatim (small, and the
// irreplaceable part) and record images by hash + size only.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  appendLedgerRow,
  LEGACY_LEDGER,
  RELEASE_LEDGER,
  RELEASE_SNAPSHOTS,
} from "./lib/release-ledger-migrate.mjs";

export const PUBLISH_LEDGER = RELEASE_LEDGER;
export const PUBLISH_SNAPSHOT_DIR = RELEASE_SNAPSHOTS;

const TEXT_RE = /\.(txt|md|json|ya?ml)$/i;
const IMAGE_RE = /\.(png|jpe?g|mp4|mov|m4v)$/i;

export function ledgerPath(root) {
  return path.join(root, PUBLISH_LEDGER);
}
export function snapshotRoot(root) {
  return path.join(root, PUBLISH_SNAPSHOT_DIR);
}

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function hashFile(abs) {
  return sha256(readFileSync(abs));
}

// Walk a metadata tree, newest-first-irrelevant, returning a STABLE (sorted) list. Absent dir ⇒ [].
// `kind` decides whether the snapshot copies the bytes or only records their hash.
export function collectMetadataFiles(dirAbs, relBase = "") {
  if (!existsSync(dirAbs)) return [];
  const out = [];
  let entries;
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of entries) {
    const abs = path.join(dirAbs, e.name);
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.isDirectory()) {
      out.push(...collectMetadataFiles(abs, rel));
      continue;
    }
    if (!e.isFile()) continue;
    let bytes = 0;
    try {
      bytes = statSync(abs).size;
    } catch {
      /* unreadable ⇒ recorded at 0 bytes rather than dropped */
    }
    let digest = null;
    try {
      digest = hashFile(abs);
    } catch {
      digest = null;
    }
    out.push({
      rel,
      abs,
      bytes,
      sha256: digest,
      kind: TEXT_RE.test(e.name) ? "text" : IMAGE_RE.test(e.name) ? "image" : "other",
    });
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// One hash over the whole tree: `rel:sha256` lines, sorted, so two pushes are comparable by a single
// value and a per-file diff is available underneath it.
export function treeHash(files) {
  const body = files.map((f) => `${f.rel}:${f.sha256 ?? "unreadable"}`).join("\n");
  return sha256(Buffer.from(body, "utf8"));
}

export function snapshotId(store, track, now = new Date()) {
  const t = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  return `${t}-${store ?? "unknown"}-${String(track ?? "none").replace(/[^\w.-]/g, "_")}`;
}

// Capture the before-push state of the listing tree. Returns `{ ok:false, reason }` rather than
// throwing — the CALLER decides whether a failed snapshot blocks (a metadata push: yes; see
// publishGate). Idempotent per id: a colliding id gets a `-2`, `-3` … suffix, never an overwrite.
export function captureSnapshot({
  root,
  metadataRoot,
  dirs,
  store,
  track,
  id = null,
  write = true,
  now = new Date(),
}) {
  const files = [];
  const scanned = [];
  for (const d of dirs ?? []) {
    const abs = path.join(metadataRoot, d);
    scanned.push({ dir: d, exists: existsSync(abs) });
    for (const f of collectMetadataFiles(abs)) files.push({ ...f, rel: `${d}/${f.rel}` });
  }
  if (!files.length)
    return {
      ok: false,
      reason: `no listing files found under ${dirs?.join(", ") ?? "(no dirs)"} in ${metadataRoot}`,
      dirs: scanned,
      files: [],
      treeHash: null,
    };
  const th0 = treeHash(files);
  // A rehearsal (--dry-run) sends nothing, so it leaves no snapshot on disk — but it still resolves
  // the tree and its hash, so the rehearsal proves the real push would have something to snapshot.
  if (!write)
    return {
      ok: true,
      id: null,
      dir: null,
      treeHash: th0,
      fileCount: files.length,
      textCopied: 0,
      files,
      dirs: scanned,
      written: false,
    };
  let snapId = id ?? snapshotId(store, track, now);
  let dir = path.join(snapshotRoot(root), snapId);
  for (let n = 2; existsSync(dir) && n < 100; n++) {
    snapId = `${id ?? snapshotId(store, track, now)}-${n}`;
    dir = path.join(snapshotRoot(root), snapId);
  }
  const th = th0;
  const copied = [];
  try {
    mkdirSync(dir, { recursive: true });
    for (const f of files) {
      if (f.kind !== "text") continue;
      const dst = path.join(dir, "text", f.rel);
      mkdirSync(path.dirname(dst), { recursive: true });
      copyFileSync(f.abs, dst);
      copied.push(f.rel);
    }
    writeFileSync(
      path.join(dir, "manifest.json"),
      `${JSON.stringify(
        {
          id: snapId,
          ts: now.toISOString(),
          store,
          track,
          metadataRoot,
          dirs: scanned,
          treeHash: th,
          fileCount: files.length,
          textCopied: copied.length,
          // Images are recorded by hash + size, never copied — a snapshot must stay committable.
          files: files.map((f) => ({ rel: f.rel, bytes: f.bytes, sha256: f.sha256, kind: f.kind })),
        },
        null,
        2,
      )}\n`,
    );
  } catch (e) {
    return {
      ok: false,
      reason: `snapshot write failed: ${String((e && e.message) || e)}`,
      dirs: scanned,
      files,
      treeHash: th,
    };
  }
  return {
    ok: true,
    id: snapId,
    dir,
    treeHash: th,
    fileCount: files.length,
    textCopied: copied.length,
    files,
    dirs: scanned,
    written: true,
  };
}

// Pure, fail-closed: a push that SENDS METADATA refuses to run without a captured before-snapshot.
// A binary-only push ships no listing bytes, so it is allowed through with the snapshot merely
// recorded — there is nothing to overwrite and nothing to revert to.
export function publishGate({ publishMetadata, snapshot, dryRun = false }) {
  if (!publishMetadata) return { ok: true, reason: null };
  if (dryRun) return { ok: true, reason: "dry run — nothing is sent" };
  if (!snapshot?.ok)
    return {
      ok: false,
      reason: `metadata publish requires a before-push snapshot of the listing tree — ${
        snapshot?.reason ?? "none was captured"
      }`,
    };
  return { ok: true, reason: null };
}

// Every row goes through the shared ledger lock, so a concurrent migration never drops it.
const append = appendLedgerRow;

// Row 1 — written BEFORE the spawn. `id` links it to the result row.
export function recordPublish({
  root,
  store,
  track,
  mode,
  flow = null,
  publishMetadata = false,
  dryRun = false,
  artifactPath = null,
  artifactHash = null,
  versionCode = null,
  rollout = null,
  command = null,
  snapshot = null,
  approval = null,
  actor = process.env.PLAYDREAMS_ACTOR || process.env.USERNAME || process.env.USER || null,
  now = new Date(),
  id = null,
}) {
  const rowId = id ?? snapshot?.id ?? snapshotId(store, track, now);
  return append(root, {
    kind: "publish",
    id: rowId,
    ts: now.toISOString(),
    store,
    track,
    mode,
    flow,
    // The load-bearing field: was the listing tree part of this push at all?
    publishMetadata,
    dryRun,
    artifact: artifactPath ? { path: artifactPath, sha256: artifactHash, versionCode } : null,
    rollout,
    metadata: snapshot?.ok
      ? {
          treeHash: snapshot.treeHash,
          fileCount: snapshot.fileCount,
          snapshotId: snapshot.id,
          snapshotDir: snapshot.dir,
          files: (snapshot.files ?? []).map((f) => ({ rel: f.rel, sha256: f.sha256 })),
        }
      : { treeHash: null, fileCount: 0, snapshotId: null, error: snapshot?.reason ?? null },
    command,
    // The release manifest this push carried out, and the approval key it spent (store-deploy).
    approval,
    actor,
  });
}

// Row 2 — the outcome of the push identified by `id`.
export function recordPublishResult({
  root,
  id,
  status,
  exit = null,
  detail = null,
  now = new Date(),
}) {
  return append(root, {
    kind: "result",
    id,
    ts: now.toISOString(),
    status,
    exit,
    detail,
  });
}

export function readLedger(root) {
  let p = ledgerPath(root);
  if (!existsSync(p)) p = path.join(root, LEGACY_LEDGER); // not migrated yet
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// The last push that actually SENT metadata — i.e. the state the live listing most likely holds, and
// the thing an unintended overwrite has to be diffed against.
export function lastMetadataPublish(root, store = null) {
  const rows = readLedger(root);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.kind !== "publish" || !r.publishMetadata || r.dryRun) continue;
    if (store && r.store !== store) continue;
    return r;
  }
  return null;
}
