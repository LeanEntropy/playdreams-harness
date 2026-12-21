// Starred art: an overlay flag on registry records, kept per project in the home's
// .playdreams/var/art/stars.json (beside the trash). Starring never moves or changes a file, and a
// starred image stays in its other categories too.
//
//   { "v": 1, "rev": 7, "stars": { "<artId>": "<ISO time starred>" } }
//
// A star follows the asset through rescans: a record is starred when it, or any record it
// supersedes (a file edited in place gets a new artId that supersedes the old), is in the file.
// Unstarring clears the whole chain. A trashed record keeps its star but no list shows it (the
// gallery query drops deleted records); restoring it brings it back starred, under the same artId.
// Worktree-only items (no artId yet) cannot be starred.
//
//   readStars(home) -> { rev, stars: Map<artId, iso> }   memoised by the file's size and mtime
//   starContext(home, records) -> { has(rec), rev }
//   setStar(home, artId, starred, { records, now }) -> { artId, starred, rev, count }
// No scan, no index refresh: a star is one small locked write, so it never waits on a scan.
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { withLock } from "./lib/memory-lock.mjs";

export const STARS_REL = ".playdreams/var/art/stars.json";
const MAX_CHAIN = 64;
const memo = new Map(); // home -> { sig, value }
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

const starsPath = (home) => join(home, STARS_REL);

function sigOf(fsLike, abs) {
  try {
    const st = fsLike.statSync(abs);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return "-";
  }
}

function parse(text) {
  try {
    const j = JSON.parse(text);
    const stars = new Map();
    for (const [id, at] of Object.entries(j?.stars ?? {}))
      if (typeof id === "string" && id) stars.set(id, typeof at === "string" ? at : "");
    return { rev: Number.isInteger(j?.rev) && j.rev >= 0 ? j.rev : 0, stars };
  } catch {
    return { rev: 0, stars: new Map() };
  }
}

export function readStars(home, { fsLike = nodeFs } = {}) {
  const abs = starsPath(home);
  const sig = sigOf(fsLike, abs);
  const hit = memo.get(home);
  if (hit?.sig === sig) return hit.value;
  let value = { rev: 0, stars: new Map() };
  if (sig !== "-")
    try {
      value = parse(String(fsLike.readFileSync(abs, "utf8")));
    } catch {}
  memo.set(home, { sig, value });
  return value;
}

/** The ids of `artId` and every record it supersedes, newest first (cycle-safe). */
function chainOf(artId, records) {
  const out = [];
  const seen = new Set();
  let id = artId;
  while (typeof id === "string" && id && !seen.has(id) && out.length < MAX_CHAIN) {
    seen.add(id);
    out.push(id);
    id = records?.get?.(id)?.supersedes;
  }
  return out;
}

export function starContext(home, records, opts = {}) {
  const { rev, stars } = readStars(home, opts);
  const memoHas = new Map();
  const has = (rec) => {
    const id = rec?.artId;
    if (!id || stars.size === 0) return false;
    if (!memoHas.has(id))
      memoHas.set(
        id,
        chainOf(id, records).some((x) => stars.has(x)),
      );
    return memoHas.get(id);
  };
  return { has, rev };
}

export function setStar(
  home,
  artId,
  starred,
  { records, now = () => new Date(), fsLike = nodeFs } = {},
) {
  if (typeof artId !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(artId))
    throw fail(400, "BAD_ARGS", "artId: an art id");
  if (typeof starred !== "boolean") throw fail(400, "BAD_ARGS", "starred: true or false");
  if (records && !records.get(artId)) throw fail(404, "NOT_FOUND", "no such art");
  const abs = starsPath(home);
  fsLike.mkdirSync(dirname(abs), { recursive: true });
  const { value } = withLock(
    abs,
    () => {
      let cur = { rev: 0, stars: new Map() };
      try {
        cur = parse(String(fsLike.readFileSync(abs, "utf8")));
      } catch {}
      const stars = new Map(cur.stars);
      if (starred) {
        if (!chainOf(artId, records).some((x) => stars.has(x)))
          stars.set(artId, new Date(now()).toISOString());
      } else for (const id of chainOf(artId, records)) stars.delete(id);
      const rev = cur.rev + 1;
      const body = {
        v: 1,
        rev,
        stars: Object.fromEntries([...stars].sort(([a], [b]) => (a < b ? -1 : 1))),
      };
      const tmp = `${abs}.${process.pid}.tmp`;
      fsLike.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
      fsLike.renameSync(tmp, abs);
      return { rev, count: stars.size };
    },
    { fsLike },
  );
  memo.delete(home);
  return { artId, starred, rev: value.rev, count: value.count };
}
