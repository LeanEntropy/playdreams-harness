// Branch versions in the project index (plan 2026-11-20 §4.3, §6.8, task I2). Three parts:
//
// foldBranches — PURE: folds the stored branch facts into `index.assets[*].versions` as
//   `{ branchOnly: true, gitId, branches: [branchId] }` (no file on disk: sha256, rev and bytes are
//   null). A branch blob equal to the canonical head's blob is not a version. A branch blob equal
//   to a worktree version's git id joins that version (`gitId` + `branches` beside `checkouts`).
//   Branch-only versions follow the on-disk ones, so `versions[0]` and the default stay real bytes.
// branchQuestions — the git job-queue questions (`{ key, run }`) the read path hands to the queue:
//   one `for-each-ref` listing when the refs moved (detected by reading `refs/heads`, `packed-refs`
//   and `reftable/` without spawning), then one question per listed tip not answered yet
//   (`merge-base` + art-branch-scan's cached `diff-tree` + `log`). Nothing moved → no question.
// readBranchFacts — `branches.json` under its CURRENT key (canonical head + scope) or undefined.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { branchChanges, listBranchTips } from "./art-branch-scan.mjs";
import { checkoutsDir, gitFailed, publish, readJson, runTimed } from "./art-checkout-git-io.mjs";
import { pathIdOf } from "./art-index.mjs";
import { classifyLocation } from "./art-registry-media.mjs";

export const BRANCHES_FILE = "branches.json";
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const KINDS = new Set(["added", "modified", "deleted"]);
const MAX_DEPTH = 8;

/** The branch id shown in versions: "b-" + 12 hex of the full ref name. */
export const branchIdOf = (ref) => `b-${sha256(String(ref)).slice(0, 12)}`;
/** The key branches.json is stored under. */
export const branchesKey = (canonicalHead, scopeDirs) =>
  sha256([canonicalHead, ...[...new Set(scopeDirs ?? [])].sort()].join("\n"));

const statSig = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
};

function walk(fsLike, dir, rel, depth, visit) {
  let entries = [];
  try {
    entries = fsLike.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of [...entries].sort((a, b) => byStr(a.name, b.name))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH) walk(fsLike, join(dir, e.name), r, depth + 1, visit);
    } else visit(join(dir, e.name), r);
  }
}

/** Spawn-free signature of every branch tip: loose refs by content, packed refs and reftable by stat. */
export function refsSignature(commonDir, { fsLike = nodeFs } = {}) {
  const parts = [`packed=${statSig(fsLike, join(commonDir, "packed-refs"))}`];
  walk(fsLike, join(commonDir, "refs", "heads"), "", 0, (abs, rel) => {
    let text = "";
    try {
      text = String(fsLike.readFileSync(abs, "utf8")).trim();
    } catch {}
    parts.push(`${rel}=${text}`);
  });
  walk(fsLike, join(commonDir, "reftable"), "", 0, (abs, rel) => {
    parts.push(`reftable/${rel}=${statSig(fsLike, abs)}`);
  });
  return sha256(parts.join("\n"));
}

/** → { list: [{ ref, tip, paths: Map<pathKey, { kind, gitId, changedAt, rel? }> }] } | undefined */
export function readBranchFacts(home, canonicalHead, scopeDirs, { fsLike = nodeFs } = {}) {
  if (!canonicalHead) return undefined;
  const s = readJson(join(checkoutsDir(home), BRANCHES_FILE), fsLike);
  if (s?.v !== 1 || s.key !== branchesKey(canonicalHead, scopeDirs) || !Array.isArray(s.tips))
    return undefined;
  const list = [];
  for (const t of s.tips) {
    const d = s.done?.[t?.tip] ?? s.last?.[t?.ref];
    if (!d || typeof t.ref !== "string") continue;
    const paths = new Map();
    for (const [k, c] of Object.entries(d.paths ?? {}))
      if (
        KINDS.has(c?.kind) &&
        (c.gitId === null || /^[0-9a-f]{40,64}$/.test(c.gitId)) &&
        Number.isFinite(c.changedAt)
      )
        paths.set(k, c);
    list.push({ ref: t.ref, tip: t.tip, paths });
  }
  return { list };
}

/**
 * Questions for the git job queue. `nb` = the fold's `needs.branches`; `signature` = the checkout
 * signature (a branch gaining or losing a worktree changes it). Filesystem reads only.
 */
export function branchQuestions(home, nb, { commonDir, signature = "", ctx, fsLike = nodeFs }) {
  const canonicalHead = nb?.canonicalHead;
  if (!COMMIT.test(canonicalHead ?? "") || !commonDir) return [];
  const scopeDirs = nb.scopeDirs ?? [];
  const key = branchesKey(canonicalHead, scopeDirs);
  const sig = sha256(`${key}\n${signature}\n${refsSignature(commonDir, { fsLike })}`);
  const s = readJson(join(checkoutsDir(home), BRANCHES_FILE), fsLike);
  const current = s?.v === 1 && s.key === key && Array.isArray(s.tips);
  if (!current || s.sig !== sig)
    return [{ key: `branches:${home}:${sig}`, run: (o) => listJob(home, key, sig, nb, o) }];
  return s.tips
    .filter((t) => COMMIT.test(t?.tip ?? "") && !s.done?.[t.tip])
    .map((t) => ({
      key: `branch-tip:${home}:${key}:${t.tip}`,
      run: (o) => tipJob(home, key, t.tip, { canonicalHead, scopeDirs, ctx }, o),
    }));
}

async function listJob(home, key, sig, nb, o) {
  const tips = await listBranchTips(home, { ...o, canonicalHead: nb.canonicalHead });
  if (gitFailed(tips)) return null;
  publish(
    home,
    BRANCHES_FILE,
    (s) => {
      const ok = s?.v === 1 && Array.isArray(s.tips);
      const keep = ok && s.key === key ? (s.done ?? {}) : {};
      // A ref whose tip moved (or a moved canonical head) keeps its last answer until the new
      // one lands, so its versions never blink out of the index in between.
      const before = new Map(
        ok ? s.tips.map((t) => [t.ref, s.done?.[t.tip] ?? s.last?.[t.ref]]) : [],
      );
      const done = {};
      const last = {};
      for (const t of tips)
        if (keep[t.tip]) done[t.tip] = keep[t.tip];
        else if (before.get(t.ref)) last[t.ref] = before.get(t.ref);
      return { v: 1, key, sig, tips, done, last };
    },
    o,
  );
  return tips;
}

async function tipJob(home, key, tip, { canonicalHead, scopeDirs, ctx }, o) {
  let base = null;
  try {
    const out = await runTimed(o.runGit, ["merge-base", canonicalHead, tip], {
      cwd: home,
      timeoutMs: o.timeoutMs,
    });
    base = out.trim().split(/\s+/)[0];
    if (!COMMIT.test(base)) return null;
  } catch (e) {
    if (e?.code !== 1) return null; // exit 1 = no common ancestor: nothing to compare
  }
  const paths = {};
  if (base) {
    const changes = await branchChanges(home, base, tip, scopeDirs, o);
    if (gitFailed(changes)) return null;
    for (const [k, c] of changes)
      if (classifyLocation(c.rel ?? k, ctx ?? {}) !== "excluded") paths[k] = c;
  }
  publish(
    home,
    BRANCHES_FILE,
    (s) =>
      s?.v === 1 && s.key === key && s.tips?.some((t) => t.tip === tip)
        ? { ...s, done: { ...s.done, [tip]: { base, paths } } }
        : null,
    o,
  );
  return paths;
}

/** The git id of an on-disk version, from its holders' cached git facts (undefined: unknown). */
function diskGitId(v, k, input) {
  for (const id of v.checkouts ?? []) {
    const f = input.scans?.get(id)?.files.get(k);
    const hit = f ? input.gitFacts?.ids?.get(id)?.ids?.[f.rel] : null;
    if (f?.sha256 === v.sha256 && Array.isArray(hit) && hit[0] === f.size && hit[1] === f.mtimeMs)
      return hit[2];
  }
  return undefined;
}

/** Group every branch change that differs from the canonical tree: k → Map<gitId|"", entry>. */
function changesByPath(list, tree) {
  const byPath = new Map();
  for (const b of list) {
    const id = branchIdOf(b.ref);
    for (const [k, c] of b.paths) {
      const gitId = c.gitId ?? null;
      const canonId = tree.get(k) ?? null;
      if (gitId === canonId) continue;
      const m = byPath.get(k) ?? new Map();
      byPath.set(k, m);
      const kind = gitId === null ? "deleted" : canonId === null ? "added" : "modified";
      const e = m.get(gitId ?? "") ?? { gitId, kind, branches: new Set(), changedAt: Infinity };
      e.branches.add(id);
      e.changedAt = Math.min(e.changedAt, c.changedAt);
      e.rel ??= c.rel;
      m.set(gitId ?? "", e);
    }
  }
  return byPath;
}

/**
 * PURE. Fold `input.branches` into `index` (in place) and set `index.counts`. `opts.needs` gains
 * `branches` (what branchQuestions asks about) and the canonical tree when it is still unknown.
 */
export function foldBranches(index, input, { needs, canon, primary, revOf, scopeDirs }) {
  const head = input.canonicalHead ?? null;
  if (head) needs.branches = { canonicalHead: head, scopeDirs };
  const list = (input.branches?.list ?? []).filter((b) => b.paths?.size);
  const tree = head && list.length ? input.gitFacts?.trees?.get(head) : undefined;
  if (head && list.length && !tree) needs.trees.add(head);
  let added = false;
  for (const [k, m] of tree ? changesByPath(list, tree) : []) {
    let a = index.assets[k];
    if (!a) {
      const cf = canon.get(k);
      const rel = cf?.rel ?? [...m.values()][0].rel ?? k;
      const current = cf ? { sha256: cf.sha256, artId: null, rev: null } : null;
      if (current) {
        current.artId = input.canonicalArtIds?.get(k) ?? null;
        current.rev = primary ? revOf(primary.id, rel, cf.sha256) : null;
      }
      a = { pathId: pathIdOf(k), path: rel, current, default: current?.sha256 ?? null };
      Object.assign(a, { versions: [], deletedIn: [], movedTo: null, movedFrom: null });
      index.assets[k] = a;
      added = true;
    }
    const only = [];
    for (const e of m.values()) {
      const branches = [...e.branches].sort(byStr);
      const disk = e.gitId && a.versions.find((v) => diskGitId(v, k, input) === e.gitId);
      if (disk) {
        Object.assign(disk, { gitId: e.gitId, branches });
        continue;
      }
      const at = Number.isFinite(e.changedAt) ? e.changedAt : 0;
      only.push({
        sha256: null,
        kind: e.kind,
        committed: true,
        rev: null,
        bytes: null,
        oldestMtimeMs: at,
        checkouts: [],
        branchOnly: true,
        gitId: e.gitId,
        branches,
        changedAt: at,
      });
    }
    only.sort((x, y) => x.changedAt - y.changedAt || byStr(x.gitId ?? "", y.gitId ?? ""));
    a.versions.push(...only);
  }
  if (added)
    index.assets = Object.fromEntries(Object.entries(index.assets).sort(([x], [y]) => byStr(x, y)));
  let inProgress = 0;
  let multiVersion = 0;
  for (const a of Object.values(index.assets)) {
    if (a.versions.length || a.deletedIn.length) inProgress++;
    const real = a.versions.filter((v) => v.kind !== "deleted").length;
    if ((a.current ? 1 : 0) + real > 1) multiVersion++;
  }
  index.counts = { inProgress, multiVersion };
  return index;
}
