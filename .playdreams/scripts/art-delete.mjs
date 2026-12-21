// Delete one asset into the trash (plan 2026-11-20 §7, §10). planDelete names exactly what goes:
// the asset in the target checkout (it must hold the sha256 the caller saw), its engine sidecars
// (`.import`, `.meta`), the harness-written sheet metadata (`<stem>.sheet.json`,
// `<stem>.neutral.json`) and a set's members, never authored metadata (`.tres`, `.json`, scenes:
// those are usages). deleteAsset moves them under the asset lock with the crash-safe protocol:
// manifest `pending` fsynced first, each move journaled, then the registry `deleted` event, then
// `done`. Any failure rolls the transaction back; a crash is rolled back by recoverTrash.
import * as nodeFs from "node:fs";
import { buildScope, inGame } from "./art-build-scope.mjs";
import { appendEvent, loadIndex, pathKey } from "./art-registry.mjs";
import { recoverTrash, rollbackEntry } from "./art-trash.mjs";
import {
  appendJournal,
  cleanRel,
  DeleteError,
  entryPaths,
  hashAt,
  moveFile,
  newTrashId,
  trashHome,
  writeManifest,
} from "./art-trash-io.mjs";
import { usageIndex, usagesOf } from "./art-usages.mjs";
import { resolveWritePath, withAssetLock } from "./art-write-root.mjs";

export { emptyTrash, listTrash, recoverTrash, restoreTrash, trashSummary } from "./art-trash.mjs";
export { DeleteError } from "./art-trash-io.mjs";

const SHA_RE = /^[0-9a-f]{64}$/;
const STORE_RE = /^\.playdreams\/var\/jen\/sprite-studio\//i;
const SIDECARS = [".import", ".meta"];
const HARNESS_META = [".sheet.json", ".neutral.json"];
const DEFAULT_ACTOR = { type: "unknown", name: null, via: "delete" };

const stemOf = (rel) => {
  const slash = rel.lastIndexOf("/");
  const base = rel.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return rel.slice(0, slash + 1) + (dot > 0 ? base.slice(0, dot) : base);
};
const nameOf = (rel) => rel.slice(rel.lastIndexOf("/") + 1);

function usagesFor(target, rels, usages, fsLike) {
  let index = usages;
  if (!Array.isArray(index) && !index?.refs)
    index = usageIndex(trashHome(target.root), { id: target.checkoutId, root: target.root });
  const all = Array.isArray(index)
    ? index
    : rels.flatMap((r) => usagesOf(index, target.root, r, { fsLike }));
  const seen = new Set();
  return all.filter((u) => {
    const k = `${u.file}:${u.line}`;
    return seen.has(k) ? false : seen.add(k);
  });
}

/**
 * planDelete(target, { rel, sha256 }, { fsLike, scope, usages, members, artId, branchOnly })
 * → { rel, sha256, artId, files: [{ rel, sha256, bytes }], inGame, inGameDetail, usages, refusals }.
 * `usages` is a list (usagesOf) or a usage index; absent, the target's index is read.
 */
export function planDelete(target, sel = {}, opts = {}) {
  const fs = opts.fsLike ?? nodeFs;
  const rel = cleanRel(sel.rel);
  const plan = {
    rel: rel ?? String(sel.rel ?? ""),
    sha256: sel.sha256,
    artId: opts.artId ?? null,
    files: [],
    inGame: false,
    inGameDetail: null,
    usages: [],
    refusals: [],
  };
  const refuse = (code, message) => {
    plan.refusals.push({ code, message });
    return plan;
  };
  if (!rel) return refuse("PATH_ESCAPE", "the path leaves the working copy");
  if (opts.branchOnly)
    return refuse(
      "BRANCH_ONLY",
      "This version exists only on a branch; there is no file to delete",
    );
  if (STORE_RE.test(rel))
    return refuse(
      "STORE_OWNED",
      "Studio take clips and frames belong to their take; delete the take",
    );
  if (typeof sel.sha256 !== "string" || !SHA_RE.test(sel.sha256))
    return refuse("STALE", "name the version to delete (its sha256)");
  const absOf = (r) => {
    try {
      return resolveWritePath(target, r);
    } catch (e) {
      if (e?.code === "PATH_OTHER_CHECKOUT") return null;
      throw e;
    }
  };
  let own;
  try {
    own = hashAt(fs, absOf(rel) ?? "");
  } catch (e) {
    return refuse(e?.code ?? "PATH_ESCAPE", String(e?.message ?? e));
  }
  if (own === null)
    return refuse("NOT_IN_TARGET", "This version is in another checkout; switch the edit target");
  if (own !== sel.sha256)
    return refuse("STALE", `${nameOf(rel)} changed since you saw it; reload and try again`);
  const members = (opts.members ?? [])
    .map(cleanRel)
    .filter((m) => m && pathKey(m) !== pathKey(rel));
  const mains = [rel, ...members];
  const seen = new Set();
  for (const m of mains)
    for (const r of [m, ...SIDECARS.map((e) => m + e), ...HARNESS_META.map((e) => stemOf(m) + e)]) {
      if (seen.has(pathKey(r))) continue;
      seen.add(pathKey(r));
      const abs = absOf(r);
      const h = abs ? hashAt(fs, abs) : null;
      if (h) plan.files.push({ rel: r, sha256: h, bytes: fs.statSync(abs).size });
    }
  const rank = (f) => (f.rel === rel ? "" : f.rel); // the asset first, then by path
  plan.files.sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
  const index = opts.usages;
  plan.usages = usagesFor(target, mains, index, fs);
  try {
    const scope =
      opts.scope ??
      buildScope(target.root, { fsLike: fs, ...(index?.refs ? { usages: index } : {}) });
    const verdicts = mains.map((m) => inGame(scope, m));
    plan.inGameDetail = verdicts.find((v) => v.inGame) ?? verdicts[0];
    plan.inGame = verdicts.some((v) => v.inGame);
  } catch (e) {
    // An unknown scope must not skip the in-build confirm.
    plan.inGame = true;
    plan.inGameDetail = { inGame: true, reason: `the build scope cannot be read: ${e?.message}` };
  }
  if (!plan.artId)
    try {
      plan.artId = loadIndex(target.root).byPath.get(pathKey(rel))?.artId ?? null;
    } catch {}
  return plan;
}

const nowOf = (now) => (typeof now === "function" ? now() : (now ?? Date.now()));

function run(home, target, plan, opts, fs) {
  for (const f of plan.files)
    if (hashAt(fs, resolveWritePath(target, f.rel)) !== f.sha256)
      throw new DeleteError("STALE", `${nameOf(f.rel)} changed since the delete was planned`);
  const at = nowOf(opts.now);
  const stamp = { now: () => at };
  const actor = opts.actor ?? DEFAULT_ACTOR;
  let artId = plan.artId;
  if (!artId)
    artId = appendEvent(
      target.root,
      { type: "observed", file: { path: plan.rel, sha256: plan.sha256 } },
      { ...stamp, fsLike: fs },
    ).artId;
  const trashId = newTrashId(at);
  const paths = entryPaths(home, trashId);
  const manifest = {
    v: 1,
    trashId,
    state: "pending",
    at: new Date(at).toISOString(),
    actor,
    checkoutId: target.checkoutId,
    checkoutLabel: target.label ?? null,
    root: target.root,
    artId,
    rel: plan.rel,
    sha256: plan.sha256,
    files: plan.files.map(({ rel, sha256, bytes }) => ({ rel, sha256, bytes })),
    inGame: plan.inGame,
    inGameDetail: plan.inGameDetail,
    usages: plan.usages,
  };
  try {
    writeManifest(fs, paths, manifest);
    for (const f of manifest.files) {
      moveFile(fs, resolveWritePath(target, f.rel), paths.fileOf(f.rel), f.sha256);
      appendJournal(fs, paths, { op: "moved", rel: f.rel, sha256: f.sha256 });
    }
    const ev = { type: "deleted", artId, path: plan.rel, sha256: plan.sha256, trashId, actor };
    appendEvent(target.root, ev, { ...stamp, fsLike: fs });
    appendJournal(fs, paths, { op: "event" });
    writeManifest(fs, paths, { ...manifest, state: "done" });
  } catch (cause) {
    let back = null;
    try {
      back = rollbackEntry(home, paths, target, fs);
    } catch {}
    const name = nameOf(plan.rel);
    const message =
      back?.outcome === "rolled-back"
        ? `The delete of ${name} did not happen: ${cause?.message ?? cause}`
        : `The delete of ${name} was interrupted; it is rolled back on the next Studio start or trash command (${trashId})`;
    throw new DeleteError("INTERRUPTED", message, { trashId, cause });
  }
  return { trashId, files: manifest.files };
}

/** deleteAsset(home, target, plan, { confirmInBuild, actor, now, fsLike, runGit }) → { trashId, files }. */
export function deleteAsset(home, target, plan, opts = {}) {
  const fs = opts.fsLike ?? nodeFs;
  const refusal = plan?.refusals?.[0];
  if (refusal) throw new DeleteError(refusal.code, refusal.message);
  if (!Array.isArray(plan?.files) || !plan.files.length)
    throw new DeleteError("STALE", "nothing to delete: plan it first");
  if (plan.inGame && opts.confirmInBuild !== true)
    throw new DeleteError("IN_BUILD_CONFIRM_REQUIRED", `${nameOf(plan.rel)} is in the build`, {
      inGame: true,
      inGameDetail: plan.inGameDetail,
      usages: plan.usages,
    });
  recoverTrash(home, { fsLike: fs, runGit: opts.runGit });
  return withAssetLock(home, target, pathKey(plan.rel), () => run(home, target, plan, opts, fs));
}
