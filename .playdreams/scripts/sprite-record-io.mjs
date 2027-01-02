// Sprite bundle IO (plan 2026-11-20 §6.2-6.3): one committed bundle per sprite at
// art/sprites/<id>/ — the record, its content-addressed frame pool and any source clip copied in
// from the gitignored studio store. Every write goes through resolveWritePath under withAssetLock
// in the caller's resolved target checkout; `rev` guards concurrent saves (If-Match) and a save
// that changes nothing leaves every byte, `rev` and `updatedAt` untouched.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathKey } from "./art-registry.mjs";
import { resolveWritePath, withAssetLock } from "./art-write-root.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { gameDirRel, projectEngine, readConfig, readScopeState } from "./lib/game-dir-config.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { frameIdOf, validateSprite } from "./sprite-record-schema.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";

export const SPRITES_DIR = "art/sprites";
const EXT_RE = /^[a-z0-9]{1,8}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

const hash = (buf) => createHash("sha256").update(buf).digest("hex");
const fail = (code, message, status) => {
  const e = new StoreError(code, message);
  if (status) e.status = status;
  throw e;
};
const bad = (message) => fail("BAD_SPRITE", message);
const slash = (p) => p.replaceAll("\\", "/");

function tryRead(fs, abs) {
  try {
    return fs.readFileSync(abs);
  } catch {
    return null;
  }
}

/** The bundle's root-relative paths (forward slashes) for sprite `id`, plus its absolute dir. */
export function bundlePaths(root, id) {
  assertId(id, "the sprite id");
  const dir = `${SPRITES_DIR}/${id}`;
  return {
    dir,
    json: `${dir}/${id}.sprite.json`,
    framesDir: `${dir}/frames`,
    sourcesDir: `${dir}/sources`,
    abs: join(resolve(root), dir),
  };
}

/** `rel` under `root` as an absolute path; PATH_ESCAPE when it leaves the root. */
function inside(root, rel) {
  const abs = resolve(root, String(rel ?? ""));
  if (escapesDir(relative(resolve(root), abs))) fail("PATH_ESCAPE", `"${rel}" leaves the project`);
  return abs;
}

function parseRecord(fs, abs) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (e) {
    if (e?.code === "ENOENT") fail("NOT_FOUND", "no sprite record there");
    bad(`the sprite record is not JSON: ${e.message}`);
  }
  return validateSprite(doc);
}

/** { doc, missing } — the validated record and the pool frames absent or not matching their sha256. */
export function readSprite(root, jsonRel, { fsLike = nodeFs } = {}) {
  const abs = inside(root, jsonRel);
  const doc = parseRecord(fsLike, abs);
  const missing = [];
  for (const [id, f] of Object.entries(doc.frames)) {
    const bytes = tryRead(fsLike, join(dirname(abs), f.file));
    if (!bytes || hash(bytes) !== f.sha256) missing.push(id);
  }
  return { doc, missing };
}

/** The record's bytes on disk, with `rev` and `updatedAt` neutral, for the unchanged-save test. */
const body = (doc) =>
  JSON.stringify({ ...doc, rev: 0, lineage: { ...doc.lineage, updatedAt: null } });
const serialise = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

/** Frame writes the save owes: [{ rel, bytes }]; refuses a collision or a frame with no bytes. */
function planFrames(target, p, draft, frames, fs) {
  for (const [id, buf] of frames) {
    const entry = draft.frames[id];
    if (!entry) bad(`frame ${id} is not in the record's pool`);
    const h = hash(buf);
    if (frameIdOf(h) !== id || entry.sha256 !== h)
      fail("FRAME_COLLISION", `frame ${id} was given bytes that do not hash to it`);
  }
  const out = [];
  for (const [id, entry] of Object.entries(draft.frames)) {
    const rel = `${p.dir}/${entry.file}`;
    const onDisk = tryRead(fs, resolveWritePath(target, rel));
    if (onDisk) {
      if (hash(onDisk) !== entry.sha256)
        fail("FRAME_COLLISION", `${rel} already holds different bytes under the same frame id`);
      continue;
    }
    if (!frames.has(id)) bad(`pool frame ${id} has no bytes, given or in the bundle`);
    out.push({ rel, bytes: frames.get(id) });
  }
  return out;
}

/**
 * Source copies the save owes: [{ rel, bytes }]. Rewrites each listed source's record entry to its
 * bundle path; a clip above `capBytes` stays where it is, `local: true` with its home-relative path.
 */
function planSources(target, p, draft, sources, capBytes, fs) {
  const home = projectIdentity(target.root, { fs }).home;
  const copies = [];
  const localSources = [];
  for (const [sid, s] of sources) {
    const entry = draft.sources[sid];
    if (!entry) bad(`source ${sid} is not in the record`);
    if (typeof s?.ext !== "string" || !EXT_RE.test(s.ext)) bad(`source ${sid} has a bad extension`);
    if (typeof s.sha256 !== "string" || !SHA_RE.test(s.sha256)) bad(`source ${sid} has no sha256`);
    let size;
    try {
      size = fs.statSync(s.abs).size;
    } catch {
      fail("SOURCE_MISSING", `source clip ${sid} is not on this machine`);
    }
    if (size > capBytes) {
      const rel = slash(relative(home, resolve(s.abs)));
      if (escapesDir(rel)) bad(`source clip ${sid} is outside the project`);
      Object.assign(entry, { path: rel, sha256: s.sha256, local: true });
      localSources.push(sid);
      continue;
    }
    const bytes = fs.readFileSync(s.abs);
    if (hash(bytes) !== s.sha256)
      fail("SOURCE_CHANGED", `source clip ${sid} changed since it was chosen`, 409);
    const rel = `${p.sourcesDir}/${sid}-${s.sha256.slice(0, 12)}.${s.ext}`;
    const onDisk = tryRead(fs, resolveWritePath(target, rel));
    if (!onDisk || hash(onDisk) !== s.sha256) copies.push({ rel, bytes });
    entry.path = rel;
    entry.sha256 = s.sha256;
    delete entry.local;
  }
  return { copies, localSources };
}

/** A Godot project whose game dir is the repo root would import art/sprites/: it gets a .gdignore. */
function needsGdignore(root) {
  const cfg = readConfig(root);
  return gameDirRel(cfg) === "." && projectEngine(cfg, readScopeState(root)) === "godot";
}

/**
 * saveSprite(target, doc, frames, sources, { ifMatchRev, now, capBytes }) →
 * { path, rev, changed, localSources }. `frames` maps frame ids to PNG bytes (frames already in the
 * bundle may be omitted); `sources` maps source ids to store-held clips { abs, sha256, ext } to copy
 * in. `ifMatchRev` (when given) must equal the rev on disk (0 for a new record).
 */
export function saveSprite(target, doc, frames, sources, opts = {}) {
  const { ifMatchRev, now = Date.now(), capBytes = Number.POSITIVE_INFINITY } = opts;
  const fs = opts.fsLike ?? nodeFs;
  const draft = validateSprite(structuredClone(doc));
  const p = bundlePaths(target?.root ?? ".", draft.id);
  const jsonAbs = resolveWritePath(target, p.json);
  return withAssetLock(target.root, target, pathKey(p.json), () => {
    const prior = fs.existsSync(jsonAbs) ? parseRecord(fs, jsonAbs) : null;
    const onDiskRev = prior?.rev ?? 0;
    if (ifMatchRev !== undefined && ifMatchRev !== null && ifMatchRev !== onDiskRev)
      fail("REVISION_CONFLICT", `the sprite is at rev ${onDiskRev}, not ${ifMatchRev}`, 409);
    const writes = planFrames(target, p, draft, frames ?? new Map(), fs);
    const src = planSources(target, p, draft, sources ?? new Map(), capBytes, fs);
    const iso = new Date(now).toISOString();
    draft.lineage = {
      ...draft.lineage,
      createdAt: prior?.lineage?.createdAt ?? draft.lineage.createdAt ?? iso,
    };
    const changed = !prior || body(prior) !== body(draft);
    const rev = changed ? onDiskRev + 1 : onDiskRev;
    const next = changed
      ? validateSprite({ ...draft, rev, lineage: { ...draft.lineage, updatedAt: iso } })
      : prior;
    for (const w of [...writes, ...src.copies]) {
      fs.mkdirSync(dirname(resolveWritePath(target, w.rel)), { recursive: true });
      fs.writeFileSync(resolveWritePath(target, w.rel), w.bytes);
    }
    if (needsGdignore(target.root)) {
      const gd = resolveWritePath(target, `${SPRITES_DIR}/.gdignore`);
      if (!fs.existsSync(gd)) fs.writeFileSync(gd, "");
    }
    if (changed) {
      const tmp = resolveWritePath(target, `${p.json}.tmp-${process.pid}`);
      fs.mkdirSync(dirname(tmp), { recursive: true });
      fs.writeFileSync(tmp, serialise(next));
      fs.renameSync(tmp, jsonAbs);
    }
    return { path: p.json, rev, changed, localSources: src.localSources };
  });
}

/** Every readable bundle under art/sprites/: [{ id, path, displayName, states, thumbFrame }]. */
export function listSprites(root, { fsLike = nodeFs } = {}) {
  let names = [];
  try {
    names = fsLike.readdirSync(join(resolve(root), SPRITES_DIR)).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const id of names) {
    let p;
    let doc;
    try {
      p = bundlePaths(root, id);
      doc = parseRecord(fsLike, join(resolve(root), p.json));
    } catch {
      continue;
    }
    if (doc.id !== id) continue;
    const first = doc.states[0]?.frames[0]?.frame;
    out.push({
      id,
      path: p.json,
      displayName: doc.displayName,
      states: doc.states.map((s) => s.name),
      thumbFrame: first ? `${p.dir}/${doc.frames[first].file}` : null,
    });
  }
  return out;
}
