// Import one version of an asset from any checkout into a target checkout (plan 2026-11-18 §9.4):
// the image and its assetDeps (sidecars, same-stem sheet metadata), all from ONE source copy at the
// inspected presentation revision, into the target at the same relative paths (or under `dest`).
//
//   importVersion(home, target, { pathId | path, sha256, rev, dest?, confirmOverwrite? }, opts)
//     → { copied: [rel], unchanged: [rel], artId, target: label }
//     | throws VersionError CHANGED (409: the source moved since `rev`; nothing copied)
//     | OVERWRITE_NEEDS_CONFIRM (409, `files`: every destination holding other bytes)
//     | FOREIGN_PATH (409: a text dependency names another checkout's root) | NOT_FOUND | BAD_*
//
// Under withAssetLock: the source manifest is re-read and re-hashed (readVersion with `rev`) and
// every file is held in memory, hash-checked, before the first byte is written; each destination
// goes through resolveWritePath (the owning-checkout rule) and is written atomically. Identical
// content is a no-op. The target's registry record carries source { kind: "imported", sha256,
// fromCheckout } and the source version's recorded provenance; no absolute path is stored.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join, posix } from "node:path";
import { refreshIndex } from "./art-index-refresh.mjs";
import { ORIGINS, pathKey, registryPaths } from "./art-registry.mjs";
import { MEDIA_EXT } from "./art-registry-media.mjs";
import { recordArt } from "./art-registry-record.mjs";
import {
  cleanRel,
  homeView,
  provenanceOf,
  readVersion,
  SHA_RE,
  VersionError,
} from "./art-version-source.mjs";
import { resolveWritePath, WriteTargetError, withAssetLock } from "./art-write-root.mjs";

const TEXT_DEP = /\.(import|meta|tres|json|atlas|plist)$/i;
const BLOB_RE = /^blobs\/[0-9a-f]{64}\.([a-z0-9]{1,8})$/;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function hashAt(abs) {
  try {
    return nodeFs.statSync(abs).isFile() ? sha256(nodeFs.readFileSync(abs)) : "not-a-file";
  } catch {
    return null;
  }
}

/** Source rel → destination rel: the same path, or under `dest` relative to the asset's folder. */
function destOf(assetRel, dest) {
  if (dest === undefined || dest === null || dest === "") return (rel) => rel;
  const base = cleanRel(dest);
  if (!base) throw new VersionError("BAD_DEST", "dest must be a folder inside the working copy");
  const dir = posix.dirname(assetRel);
  return (rel) => {
    const sub = dir === "." ? rel : posix.relative(dir, rel);
    if (!cleanRel(sub)) throw new VersionError("BAD_DEST", `${rel} is outside the asset's folder`);
    return `${base}/${sub}`;
  };
}

/** Every file of the version, read from the source copy and hash-checked against its manifest. */
function sourceFiles(src, to) {
  const files = [{ from: src.rel, rel: to(src.rel), sha256: src.sha256, buf: src.bytes }];
  for (const d of src.deps) {
    let buf = null;
    try {
      buf = nodeFs.readFileSync(join(src.checkout.root, d.rel));
    } catch {}
    if (!buf || sha256(buf) !== d.sha256)
      throw new VersionError("CHANGED", `${d.rel} changed while it was read: inspect again`);
    files.push({ from: d.rel, rel: to(d.rel), sha256: d.sha256, buf });
  }
  return files;
}

/** FOREIGN_PATH when a text dependency carries the root of a checkout other than the target. */
function assertNoForeignRoots(files, roots) {
  const needles = roots.flatMap((r) => [
    r,
    r.replaceAll("\\", "/"),
    JSON.stringify(r).slice(1, -1),
  ]);
  const bad = files.filter((f) => TEXT_DEP.test(f.rel) && needles.some((n) => f.buf.includes(n)));
  if (bad.length)
    throw new VersionError(
      "FOREIGN_PATH",
      `refused: ${bad.map((f) => f.from).join(", ")} name another working copy's folder`,
      { files: bad.map((f) => f.from) },
    );
}

/** The source record's ref blobs as bytes (each hash-checked against its name), else url refs. */
function refsOf(srcRoot, refs) {
  const dir = registryPaths(srcRoot).dir;
  const out = [];
  for (const r of Array.isArray(refs) ? refs : []) {
    const m = typeof r?.blob === "string" ? BLOB_RE.exec(r.blob) : null;
    if (!m) {
      if (typeof r?.url === "string") out.push({ role: r.role, url: r.url });
      continue;
    }
    try {
      const abs = join(dir, r.blob);
      if (!nodeFs.lstatSync(abs).isFile()) continue;
      const bytes = nodeFs.readFileSync(abs);
      if (sha256(bytes) !== r.blob.slice(6, 70)) continue;
      out.push({ role: r.role, bytes, mimeType: MEDIA_EXT[m[1]]?.mediaType });
    } catch {}
  }
  return out;
}

function recordImport(home, target, src, assetAbs, actor) {
  const prov = provenanceOf(home, src)?.record ?? null;
  const r = recordArt(target.root, {
    files: [assetAbs],
    origin: ORIGINS.includes(prov?.origin) ? prov.origin : "imported",
    actor: prov?.actor ?? actor,
    generator: prov?.generator ?? null,
    prompt: prov?.prompt ? { user: prov.prompt.user, sent: prov.prompt.sent } : null,
    refs: refsOf(src.checkout.root, prov?.refs),
    parents: prov?.parents ?? [],
    label: prov?.label ?? null,
    assetKey: prov?.assetKey ?? null,
    character: prov?.character ?? null,
    artDirectionFingerprint: prov?.artDirectionFingerprint ?? null,
    source: { kind: "imported", sha256: src.sha256, fromCheckout: src.checkout.id },
  });
  return r.artId ?? null;
}

export function importVersion(home, target, req = {}, opts = {}) {
  if (!target?.root || !target.checkoutId)
    throw new WriteTargetError("WORKDIR_REQUIRED", "pass the checkout to import into");
  const { pathId, path, sha256: sha, rev, dest, confirmOverwrite = false } = req;
  if (!SHA_RE.test(String(rev))) throw new VersionError("BAD_ARGS", "rev: the inspected revision");
  const h = homeView(home);
  const sel = pathId !== undefined ? { pathId, sha256: sha, rev } : { path, sha256: sha, rev };
  const first = readVersion(h.home, sel, h);
  const to = destOf(first.rel, dest);
  const out = withAssetLock(h.home, target, pathKey(to(first.rel)), () => {
    const src = readVersion(h.home, sel, h); // re-read under the lock: bound to `rev`
    const files = sourceFiles(src, destOf(src.rel, dest));
    const others = h.view.checkouts.filter((c) => c.id !== target.checkoutId).map((c) => c.root);
    assertNoForeignRoots(files, others);
    const plan = files.map((f) => {
      const abs = resolveWritePath(target, f.rel);
      return { ...f, abs, cur: hashAt(abs) };
    });
    const differ = plan.filter((f) => f.cur !== null && f.cur !== f.sha256).map((f) => f.rel);
    if (differ.length && confirmOverwrite !== true)
      throw new VersionError(
        "OVERWRITE_NEEDS_CONFIRM",
        `these files hold other content in ${target.label}: ${differ.join(", ")}; retry with confirm_overwrite`,
        { files: differ },
      );
    const copied = [];
    for (const f of plan) {
      if (f.cur === f.sha256) continue;
      const abs = resolveWritePath(target, f.rel);
      const tmp = resolveWritePath(target, `${f.rel}.${process.pid}.pd-import`);
      nodeFs.mkdirSync(dirname(abs), { recursive: true });
      nodeFs.writeFileSync(tmp, f.buf);
      nodeFs.renameSync(tmp, abs);
      copied.push(f.rel);
    }
    const unchanged = plan.filter((f) => !copied.includes(f.rel)).map((f) => f.rel);
    const artId = copied.includes(plan[0].rel)
      ? recordImport(h.home, target, src, plan[0].abs, opts.actor)
      : null;
    return { copied, unchanged, artId, target: target.label };
  });
  try {
    refreshIndex(h.home, opts.jobs === undefined ? {} : { jobs: opts.jobs });
  } catch {}
  return out;
}
