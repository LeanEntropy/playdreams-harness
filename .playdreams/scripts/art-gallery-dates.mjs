// Gallery dates (plan 2026-11-20 §6.8, task G8): the date of an asset is `changedAt` of the version
// shown — the time those exact bytes came to be — from the first rule that applies to that version:
//   1 recorded   a `created` registry event (provenance "recorded") for exactly these bytes: its at.
//   2 committed  the bytes are HEAD's (the git index entry's stat matches the file and its blob is
//                HEAD's, when HEAD's tree is known): the last commit that changed the path
//                (art-commit-dates.mjs). A branch-only version: its latest branch commit (I1).
//   3 file       anything else: the file's mtime from the census / scan cache (no extra I/O).
// The scan's first-seen time is never a date. Day bounds are LOCAL: a bare `YYYY-MM-DD` from is
// that day's local midnight, a to is the next local midnight (exclusive), built from local dates so
// a DST day is whole; `tz` (the browser's IANA zone) is used when valid, else the host's zone.
//
// Git facts are read from files only (never a process on a read): the primary checkout's index
// (`<commonDir>/index`, versions 2-4, SHA-1), the stored commit dates and HEAD tree. Parsed once per
// index stat. A sha256 repository or an unreadable index gives no entries: rule 3 applies.
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { checkoutsDir, readJson } from "./art-checkout-git-io.mjs";
import { readCommitDates } from "./art-commit-dates.mjs";
import { scopeDirsOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { projectIdentity } from "./lib/art-project.mjs";

const BARE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NONE = Object.freeze({ changedAt: null, dateBasis: null });
const fin = (n) => typeof n === "number" && Number.isFinite(n);
// A record's files: a set's members, else its own (art-gallery-query memberFiles; not imported,
// since the query imports this module).
const memberFiles = (rec) => {
  const f = rec?.file;
  if (Array.isArray(f?.members) && f.members.length) return f.members.filter((m) => m?.path);
  return f?.path ? [f] : [];
};

/** The rule for one version (pure). recorded: { at, sha256 } | null; committedAt, fileMs: ms. */
export function changedAtOf({ sha256, recorded, committedAt, fileMs } = {}) {
  if (recorded && fin(recorded.at) && sha256 && recorded.sha256 === sha256)
    return { changedAt: recorded.at, dateBasis: "recorded" };
  if (fin(committedAt)) return { changedAt: committedAt, dateBasis: "committed" };
  if (fin(fileMs)) return { changedAt: fileMs, dateBasis: "file" };
  return NONE;
}

const zoneOk = (tz) => {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const fmts = new Map();
/** The wall clock of instant `t` in `tz`, as if it were UTC (ms). */
function wallMs(t, tz) {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    fmts.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** The instant of local midnight y-m-d (month 1-based, day may overflow) in `tz` or host-local. */
function midnight(y, m, d, tz) {
  if (!tz) return new Date(y, m - 1, d).getTime();
  const target = Date.UTC(y, m - 1, d);
  let t = target;
  for (let i = 0; i < 4; i++) {
    const next = t + (target - wallMs(t, tz));
    if (next === t) break;
    t = next;
  }
  return t;
}

function bound(v, end, tz) {
  if (v == null || v === "") return null;
  const m = BARE.exec(String(v));
  if (m) return midnight(Number(m[1]), Number(m[2]), Number(m[3]) + (end ? 1 : 0), tz);
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : end ? t + 1 : t;
}

/** { from, to }: ms, `to` exclusive; null where open. */
export function dayBounds(from, to, tz) {
  const zone = zoneOk(tz) ? tz : null;
  return { from: bound(from, false, zone), to: bound(to, true, zone) };
}

const indexMemo = new Map(); // index path → { sig, map }

/**
 * The git index's entries: Map<pathKey, { oid, size, mtimeS }>. Filesystem only; empty when the
 * file is absent, unreadable, not an index, or not SHA-1.
 */
export function readGitIndex(gitDir, { fsLike = nodeFs } = {}) {
  const path = join(gitDir, "index");
  let sig = "-";
  try {
    const st = fsLike.statSync(path);
    sig = `${st.size}:${st.mtimeMs}`;
  } catch {
    return new Map();
  }
  const hit = indexMemo.get(path);
  if (hit?.sig === sig) return hit.map;
  const map = new Map();
  try {
    parseIndex(fsLike.readFileSync(path), map);
  } catch {
    map.clear();
  }
  indexMemo.set(path, { sig, map });
  return map;
}

function parseIndex(buf, map) {
  if (buf.length < 12 || buf.toString("latin1", 0, 4) !== "DIRC") return;
  const ver = buf.readUInt32BE(4);
  if (ver < 2 || ver > 4) return;
  const count = buf.readUInt32BE(8);
  let off = 12;
  let prev = "";
  for (let i = 0; i < count; i++) {
    const start = off;
    const mtimeS = buf.readUInt32BE(off + 8);
    const size = buf.readUInt32BE(off + 36);
    const oid = buf.toString("hex", off + 40, off + 60);
    const flags = buf.readUInt16BE(off + 60);
    off += 62;
    if (ver >= 3 && flags & 0x4000) off += 2;
    let name;
    if (ver === 4) {
      let c = buf[off++];
      let strip = c & 127;
      while (c & 128) {
        c = buf[off++];
        strip = ((strip + 1) << 7) | (c & 127);
      }
      const end = buf.indexOf(0, off);
      name = prev.slice(0, prev.length - strip) + buf.toString("utf8", off, end);
      off = end + 1;
    } else {
      const end = buf.indexOf(0, off);
      name = buf.toString("utf8", off, end);
      off = start + Math.ceil((end - start + 1) / 8) * 8; // NUL padding to a multiple of 8
    }
    prev = name;
    if (((flags >> 12) & 3) === 0) map.set(pathKey(name), { oid, size, mtimeS }); // stage 0 only
  }
}

const recordedOf = (rec) =>
  rec?.provenance === "recorded" && rec.file?.sha256
    ? { at: Date.parse(rec.createdAt ?? ""), sha256: rec.file.sha256 }
    : null;

/** A registry record for exactly (rel, sha) made by a recorded `created` event, or null. */
function recordedFor(registry, rel, sha) {
  if (!registry || !sha) return null;
  const key = pathKey(rel);
  for (const r of [registry.byPath?.get(key), ...(registry.bySha?.get(sha) ?? [])])
    if (r && memberFiles(r).some((f) => pathKey(f.path) === key && f.sha256 === sha))
      return recordedOf(r);
  return null;
}

/** The date of one index version (worktree-only and branch-only items). */
export function versionDate(registry, rel, v) {
  if (v?.branchOnly) return changedAtOf({ committedAt: v.changedAt });
  const recorded = recordedFor(registry, rel, v?.sha256);
  return changedAtOf({ sha256: v?.sha256, recorded, fileMs: v?.oldestMtimeMs });
}

/**
 * Dates of the primary tree's items for one request. view: versionsView (census, index);
 * cache: the registry scan cache Map<pathKey, { size, mtimeMs, sha256 }>.
 * → { of(rec) → { changedAt, dateBasis } } (memoised per record).
 */
export function dateContext(home, { view = null, cache = new Map(), fsLike = nodeFs } = {}) {
  const head = view?.index?.canonicalHead ?? null;
  const id = projectIdentity(home, { fs: fsLike });
  const gitIndex = id.git ? readGitIndex(id.commonDir, { fsLike }) : new Map();
  const commits = head
    ? readCommitDates(home, head, scopeDirsOf(view.scans), { fsLike })
    : new Map();
  const raw = head ? readJson(join(checkoutsDir(home), `tree-${head}.json`), fsLike) : null;
  const tree = raw?.v === 1 && raw.commit === head && raw.files ? raw.files : null;
  const census = view?.scans?.get(view.main?.id)?.files ?? new Map();
  const committedAt = (rel, st) => {
    const k = pathKey(rel);
    const e = gitIndex.get(k);
    if (!e || !st || e.size !== st.size || e.mtimeS !== Math.floor(st.mtimeMs / 1000)) return null;
    if (tree && tree[rel] !== e.oid) return null; // staged, not committed
    return commits.get(k) ?? null;
  };
  const memo = new WeakMap();
  const of = (rec) => {
    let d = memo.get(rec);
    if (d) return d;
    if (rec.worktreeOnly)
      d = { changedAt: rec.changedAt ?? null, dateBasis: rec.dateBasis ?? null };
    else {
      const f = memberFiles(rec)[0] ?? rec.file;
      const k = pathKey(f?.path ?? "");
      const st = census.get(k) ?? cache.get(k) ?? null;
      const sha = st?.sha256 ?? f?.sha256 ?? null;
      d = changedAtOf({
        sha256: sha,
        recorded: recordedOf(rec),
        committedAt: f?.path ? committedAt(f.path, st) : null,
        fileMs: st?.mtimeMs ?? null,
      });
    }
    memo.set(rec, d);
    return d;
  };
  return { of };
}

/** The item route's date fields. */
export function itemDate(state, rec, view) {
  const d = dateContext(state.repoRoot, { view, cache: state.cache }).of(rec);
  return { changedAt: d.changedAt, dateBasis: d.dateBasis };
}
