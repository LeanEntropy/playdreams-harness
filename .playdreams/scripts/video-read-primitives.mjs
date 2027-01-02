// video-read-primitives — everything a `/read-video` step is REFUSED BY, before a child process
// spawns or a file is published.
//
// WHY ITS OWN FILE. The design (§6) put these beside the `read.json` record; together they run past
// the 300-line rule, and the seam is real — this half is about the FILESYSTEM and about identity,
// and is the half the design's own `video-read-primitives.test.mjs` is already named for.
//
// THE REFUSALS, EACH WITH ITS OWN FAILURE BEHIND IT:
//
//   containedPath  Five allow-listed scripts write or DELETE paths DERIVED from a flag rather than
//                  equal to it — `footage-reference-layout.mjs` deletes every `screen-*.png` beside
//                  its `--out`, `footage-camera.mjs classify` recursively deletes `<--work>/<span-id>`,
//                  `extractWindowFrames` recursively deletes its `outDir`. "Flag-settable" is not
//                  "contained": the boundary is MEASURED, after realpath, on the machine it runs on.
//   ids            A clip id is interpolated into a frame filename, an ffmpeg output pattern and a
//                  directory name. A separator escapes `frames/` through the output pattern, and an
//                  underscore makes the `__`-separated filename ambiguous to `reference-corpus.mjs`.
//   the lock       Two runs sharing a clip id would have the second's `clearOwnFrames` delete frames
//                  the first is still numbering against — REFUSED with the holder's pid, not queued.
//   the basis hash A hand-off nobody can reconstruct becomes the version of the footage everyone
//                  remembers and nobody can check.
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";

export class VideoReadError extends Error {}

export function refuse(msg) {
  throw new VideoReadError(msg);
}

// ── identifiers ──────────────────────────────────────────────────────────────
// Kebab, ASCII, no underscore, no separator, no dot. A clip id and a gap id (D3) take the SAME shape,
// so they are ONE regex: both end up in text a human reads back and in a name a script builds.
export const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const ID_MAX = 64;

export function idProblems(id, what) {
  if (typeof id !== "string" || !id.length) return [`${what}: no id`];
  if (id.length > ID_MAX) return [`${what}: "${id}" is ${id.length} characters, max is ${ID_MAX}`];
  if (!ID_RE.test(id))
    return [
      `${what}: "${id}" is not a legal id — kebab-case ASCII (${ID_RE.source}). No "_": the frame filename uses "__" as its field separator. No ".", "/", "\\" or ":": a separator escapes frames/ through the ffmpeg output pattern. ASCII only, so every artifact filename is normalization-insensitive whatever the source video's path encoding is.`,
    ];
  return [];
}

/** The DEFAULT clip id from the video basename. It goes through the same validator as a typed one
 *  and returns `null` when it kebab-cases to something illegal — the caller says "pass --clip-id"
 *  rather than silently repairing a name that will end up in 8,000 filenames. */
export function deriveClipId(videoPath) {
  // win32.basename splits on both separators, so a Windows path names its clip on any host.
  const id = path.win32
    .basename(String(videoPath ?? ""))
    .replace(/\.[^.]*$/, "")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^(?=\d)/, "clip-");
  return idProblems(id, "clip-id").length ? null : id;
}

// ── containment (D2) ─────────────────────────────────────────────────────────
const LONG_PREFIX = /^\\\\\?\\/;
const canon = (s) => s.replace(LONG_PREFIX, "").normalize("NFC").toLowerCase();
const escapes = (rel) => rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);

/** Realpath the nearest EXISTING ancestor and re-join the rest. The path a child is about to CREATE
 *  does not exist yet, and it still has to be decidable before the spawn. */
function realNearest(abs) {
  const rest = [];
  let cur = abs;
  for (;;) {
    try {
      const r = realpathSync.native(cur);
      return rest.length ? path.join(r, ...rest) : r;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * The resolved absolute path of `p` under `readRoot`, or a refusal naming which way out it took.
 *
 * WHERE THIS DEPARTS FROM THE DESIGN'S LETTER. The design refuses when "the realpathed form differs
 * from the lexical form in anything but casing". On ABSOLUTE paths that refuses EVERY path on macOS,
 * where `os.tmpdir()` is itself a symlink (`/var` -> `/private/var`) — the test would refuse its own
 * fixture root and prove nothing. So the comparison is made on the two RELATIVE forms, each from its
 * own spelling of the root: a symlinked ANCESTOR of the read root becomes irrelevant (it is the root
 * either way) and a link INSIDE the root redirecting elsewhere is still caught. Both sides go through
 * `realpathSync.native` (so a `\\?\` spelling and its plain form compare equal) and both are
 * `.normalize("NFC")`d (APFS/HFS+ hand back NFD for a path typed as NFC); realpath returns the
 * on-disk casing, so case needs no platform switch.
 */
export function containedPath(readRoot, p) {
  if (!readRoot)
    refuse("containedPath: no read root supplied — a containment test with no root is not a test");
  const rootLex = path.resolve(readRoot);
  const rootReal = realNearest(rootLex);
  const lex = path.resolve(rootLex, String(p));
  const real = realNearest(lex);
  const relLex = path.relative(rootLex, lex);
  const relReal = path.relative(rootReal, real);
  if (escapes(relLex))
    refuse(
      `refusing "${p}": it resolves to ${lex}, OUTSIDE the read directory ${rootLex}. Every path a read writes or deletes lives under its own directory.`,
    );
  if (escapes(relReal))
    refuse(
      `refusing "${p}": lexically inside ${rootLex}, but it realpaths to ${real}, OUTSIDE it — a symlink escape, refused before any child process spawns.`,
    );
  if (canon(relLex) !== canon(relReal))
    refuse(
      `refusing "${p}": lexically "${relLex}" under the read root, but "${relReal}" after realpath — a link redirects it, and an allow-listed script that recursively deletes its --work would delete the target rather than the link.`,
    );
  return real;
}

/** The boolean form, shaped for `resolveCitation`'s injectable `opts.contains` (S1 left the seam). */
export function contains(readRoot, p) {
  try {
    containedPath(readRoot, p);
    return true;
  } catch {
    return false;
  }
}

// ── guarded removal ──────────────────────────────────────────────────────────
/** Recursively remove named children of the read root — each one through `containedPath` first, so
 *  "clean must not delete outside the read root" is a measured statement rather than a promise. */
export function rmContained(readRoot, names) {
  const gone = [];
  for (const n of names) {
    const p = containedPath(readRoot, n);
    if (!existsSync(p)) continue;
    rmSync(p, { recursive: true, force: true });
    gone.push(p);
  }
  return gone;
}

/** `.staging/` and every `*-work/`: always regenerable, and REQUIRED before a step re-runs because
 *  `footage-reference-layout.mjs` caches by FILE EXISTENCE — an interrupted run looks complete to
 *  the next one, and a truncated `cfr.mp4` is then analysed as the whole clip. */
export function cleanWork(readRoot) {
  return rmContained(
    readRoot,
    readdirSync(readRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && (e.name === ".staging" || /-work(-|$)/.test(e.name)))
      .map((e) => e.name),
  );
}

// ── the exclusive-run lock (§6) ──────────────────────────────────────────────
// `wx` is an atomic exclusive create on every platform — no flock, nothing POSIX-only. The same
// pid/timestamp payload and 60 s staleness discipline `acquireRegistryLock` implements, with one
// deliberate difference: this one does NOT retry on a live holder.
export const LOCK_STALE_MS = 60_000;

export function acquireReadLock(readRoot, log = (l) => console.error(`[!] ${l}`)) {
  const lockPath = containedPath(readRoot, ".read.lock");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(lockPath, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAtUtc: new Date().toISOString() }));
      closeSync(fd);
      return lockPath;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const st = statSync(lockPath, { throwIfNoEntry: false });
      if (!st) continue; // released between our create and our stat — bounded retry
      const ageS = Math.round((Date.now() - st.mtimeMs) / 1000);
      if (Date.now() - st.mtimeMs < LOCK_STALE_MS) {
        let held = "unknown holder";
        try {
          held = readFileSync(lockPath, "utf8").trim();
        } catch {}
        refuse(
          `another /read-video run holds ${lockPath} (${ageS}s old, ${held}) — two runs on one clip id have no correct interleaving, so this one is refused rather than queued.`,
        );
      }
      log(`broke a stale read lock (${ageS}s old): ${lockPath}`);
      try {
        unlinkSync(lockPath);
      } catch {}
    }
  }
  return refuse(`could not take the read lock ${lockPath}`);
}

export function releaseReadLock(lockPath) {
  try {
    if (lockPath) unlinkSync(lockPath);
  } catch {}
}

/** Cancellation leaves no orphaned lock and no published partial: exit 130, the shell's SIGINT code. */
export function installCancelHandlers(lockPath, exit = (c) => process.exit(c)) {
  const off = [];
  for (const sig of ["SIGINT", "SIGTERM"]) {
    const h = () => {
      releaseReadLock(lockPath);
      console.error(
        `[video-read] ${sig} — lock released, partial left in .staging/, nothing published`,
      );
      exit(130);
    };
    process.on(sig, h);
    off.push(() => process.off(sig, h));
  }
  return () => {
    for (const f of off) f();
  };
}

// ── atomic publish ───────────────────────────────────────────────────────────
export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
export const sha256File = (p) => sha256(readFileSync(p));
export const fileBytes = (p) => statSync(p).size;

/** Write beside the target, then rename over it. `rename` is atomic within a filesystem on Windows,
 *  Linux and macOS and `renameSync` replaces an existing file on all three, so a reader never sees a
 *  half-written record and a crash never truncates the live one. */
export function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  try {
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

// ── the basis hash (D8 step 1) ───────────────────────────────────────────────
// FIXED ORDER: the hash is taken over this list, so reordering it silently invalidates every stored
// hand-off. A missing file hashes as the literal "absent" — its absence is part of the basis.
export const BASIS_FILES = Object.freeze([
  "extractions.json",
  "layout.json",
  "spans.json",
  "measurements.json",
  "absence-list.json",
  "read.json",
]);

// `read.json` IS in the basis and `validate` appends to it — so hashing its raw bytes makes every
// recorded validation stale the instant it is recorded, and D8 step 2's "refuse to emit unless a
// validate was recorded against THIS basis hash" could then never be satisfied. The design leaves
// that circularity unresolved; this resolves it the only way that keeps both halves: the two
// APPEND-ONLY logs are stripped before hashing, because they record what was done ABOUT a basis and
// are not part of it. Everything else — provenance, the declared basis flags, the grids, the step
// ledger — still moves the hash, which is the property D8 wants.
export const BASIS_EXCLUDED_KEYS = Object.freeze(["validations", "handoffs"]);

function basisEntry(readRoot, name) {
  let raw;
  try {
    raw = readFileSync(containedPath(readRoot, name));
  } catch {
    return "absent";
  }
  if (name !== "read.json") return sha256(raw);
  try {
    const doc = JSON.parse(raw.toString("utf8"));
    for (const k of BASIS_EXCLUDED_KEYS) delete doc[k];
    return sha256(JSON.stringify(doc));
  } catch {
    return sha256(raw); // unparseable: hash the bytes, so the damage is still visible in the basis
  }
}

export function basisFor(readRoot) {
  const files = {};
  for (const name of BASIS_FILES) files[name] = basisEntry(readRoot, name);
  const hash = sha256(BASIS_FILES.map((n) => `${n}:${files[n]}`).join("\n"));
  return { hash, short: hash.slice(0, 12), files };
}
