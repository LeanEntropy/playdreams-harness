// Which sprite record a file belongs to (plan 2026-11-20 §6.5, S5). Built on every call from the
// bundles on disk (art/sprites/<id>/<id>.sprite.json, sprite-record-io.mjs), never from memory: a
// record names a file as the record itself, an adopted sheet (`adoptedFrom`), an export
// (`exports[].files`), a pool frame or a source clip. openModeOf turns that, and the sheet's
// recorded grid sources (sprite-record-adopt.mjs), into the "Open in Sprites" mode.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { adoptHints } from "./sprite-record-adopt.mjs";
import { bundlePaths, listSprites } from "./sprite-record-io.mjs";
import { validateSprite } from "./sprite-record-schema.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

const slash = (p) => String(p ?? "").replaceAll("\\", "/");
const hashFile = (fs, abs) => {
  try {
    return createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  } catch {
    return null;
  }
};

function readDoc(fs, root, jsonRel) {
  try {
    return validateSprite(JSON.parse(fs.readFileSync(join(resolve(root), jsonRel), "utf8")));
  } catch {
    return null;
  }
}

const firstState = (doc, pred = () => true) => doc.states.find(pred)?.name ?? null;
const stemState = (doc, rel) => {
  const stem = basename(rel, extname(rel)).toLowerCase();
  return firstState(doc, (s) => s.name.toLowerCase() === stem) ?? firstState(doc);
};

/** The file's role in one record: { role, state, recorded } (recorded = the sha256 it holds) | null. */
function roleIn(doc, jsonRel, rel) {
  if (rel === jsonRel) return { role: "record", state: firstState(doc), recorded: null };
  const adopted = doc.adoptedFrom.find((a) => slash(a.path) === rel);
  if (adopted) return { role: "adopted", state: firstState(doc), recorded: adopted.sha256 };
  for (const x of doc.exports)
    for (const f of x.files ?? [])
      if (slash(f?.path) === rel)
        return { role: "export", state: stemState(doc, rel), recorded: f.sha256 ?? null };
  const dir = jsonRel.slice(0, jsonRel.lastIndexOf("/"));
  for (const [fid, f] of Object.entries(doc.frames))
    if (`${dir}/${f.file}` === rel)
      return {
        role: "frame",
        state: firstState(doc, (s) => s.frames.some((e) => e.frame === fid)),
        recorded: f.sha256,
      };
  for (const [sid, s] of Object.entries(doc.sources))
    if (slash(s.path) === rel)
      return {
        role: "source",
        state: firstState(doc, (st) => st.source?.ref === sid) ?? firstState(doc),
        recorded: s.sha256,
      };
  return null;
}

/**
 * spriteFor(root, { rel, sha256 }) → { jsonRel, role: record | adopted | export | frame | source,
 * state, changed } | null. `changed` compares the file's bytes (`sha256`, else hashed from disk
 * only on a hit) with the bytes the record recorded for it.
 */
export function spriteFor(root, { rel, sha256 } = {}, { fsLike = nodeFs } = {}) {
  const want = slash(rel);
  if (!want) return null;
  for (const s of listSprites(root, { fsLike })) {
    const doc = readDoc(fsLike, root, s.path);
    const hit = doc && roleIn(doc, s.path, want);
    if (!hit) continue;
    const now = hit.recorded ? (sha256 ?? hashFile(fsLike, join(resolve(root), want))) : null;
    return {
      jsonRel: s.path,
      role: hit.role,
      state: hit.state,
      changed: Boolean(hit.recorded && now !== hit.recorded),
    };
  }
  return null;
}

/**
 * openModeOf(root, { sprite } | { rel, video }) → the "Open in Sprites" answer for a contained,
 * registered file: { mode: "sprite", jsonRel, role, state, changed } | { mode: "clip" } |
 * { mode: "adopt", path, untrusted: { hints } } | { mode: "start" }. Hints are read from project
 * files, so they travel under `untrusted`.
 */
export function openModeOf(root, { sprite, rel, video = false } = {}, { fsLike = nodeFs } = {}) {
  if (sprite !== undefined) {
    const jsonRel = bundlePaths(root, sprite).json;
    const doc = readDoc(fsLike, root, jsonRel);
    if (!doc) throw new StoreError("NOT_FOUND", `no sprite record "${sprite}"`);
    return { mode: "sprite", jsonRel, role: "record", state: firstState(doc), changed: false };
  }
  const hit = spriteFor(root, { rel }, { fsLike });
  if (hit) return { mode: "sprite", ...hit };
  if (video) return { mode: "clip" };
  const hints =
    extname(slash(rel)).toLowerCase() === ".png" ? adoptHints(root, rel, { fsLike }) : null;
  return hints ? { mode: "adopt", path: slash(rel), untrusted: { hints } } : { mode: "start" };
}
