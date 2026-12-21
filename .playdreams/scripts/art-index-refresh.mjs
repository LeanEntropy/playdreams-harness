// The read path of the project index (plan 2026-11-18 §6, §12). Filesystem only: it never awaits
// git and takes no launch-dependent input (any checkout's root resolves to the same home). One
// call: compare the checkout signature, census checkouts within the budget (changed ones first,
// then round-robin from a saved cursor), and publish under `locks/index.lock` with a zero wait —
// gen-checked scans, then the index folded from the STORED inputs, written only when its content
// changed, with rev + 1. A held lock answers from the stored index and publishes nothing.
//
// Git questions the fold could not answer are handed to `jobs` (art-index-jobs.mjs; the studio
// host registers one with setIndexJobs). Without jobs (one-shot CLIs) the cached facts are used.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { assetDeps } from "./art-asset-deps.mjs";
import { clearGitMemo } from "./art-checkout-git.mjs";
import {
  checkoutsDir,
  indexLockPath,
  publish,
  readJson,
  runTimed,
  writeAtomic,
} from "./art-checkout-git-io.mjs";
import { publishScan, scanCheckout } from "./art-checkout-scan.mjs";
import { commitDateQuestions } from "./art-commit-dates.mjs";
import { depsKey, foldIndexDetailed, scopeDirsOf } from "./art-index.mjs";
import { branchQuestions, readBranchFacts } from "./art-index-branches.mjs";
import * as inputs from "./art-index-inputs.mjs";
import { createGitJobs } from "./art-index-jobs.mjs";
import { loadIndex as loadRegistry } from "./art-registry.mjs";
import { locationContext } from "./art-registry-media.mjs";
import { checkoutSignature, listCheckouts, projectIdentity } from "./lib/art-project.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

export const INDEX_READ_BUDGET_MS = 300;
export const INDEX_RESCAN_BUDGET_MS = 2000;
const RETRY_MS = 30_000; // a question asked and still needed is asked again after this
const quiet = { log: () => {} };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const NO_COUNTS = { inProgress: 0, multiVersion: 0 };

let registered = null;
/** Long-lived processes (studio host, playdreams server) register their git job queue here. */
export const setIndexJobs = (jobs) => {
  registered = jobs ?? null;
};
export const indexJobs = () => registered;
/** For code that runs only in a long-lived process (the studio host's routes): create on first use. */
export const ensureIndexJobs = () => {
  registered ??= createGitJobs({});
  return registered;
};
/** The compact `index` block a reader attaches (facets, rescan). */
export const indexState = (r) => ({
  available: r.available,
  complete: r.complete,
  rev: r.rev,
  unclassified: r.unclassified,
  ...(r.error ? { error: r.error } : {}),
});

const asked = new WeakMap(); // jobs → Map<question key, last asked at>
const listErrors = new Map(); // home → { signature, error } of the last failed checkout listing

function readIndexFile(home, fsLike) {
  const raw = readJson(join(checkoutsDir(home), "index.json"), fsLike);
  return raw?.v === 1 && Number.isInteger(raw.rev) && raw.assets ? raw : null;
}

/** The stored project index of the repository `root` belongs to, or null. */
export function loadIndex(root, { fsLike = nodeFs } = {}) {
  const id = projectIdentity(root, { fs: fsLike });
  return id.git ? readIndexFile(id.home, fsLike) : null;
}

const statSig = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
};

function ask(jobs, now, key, question, force = false) {
  const seen = asked.get(jobs) ?? new Map();
  asked.set(jobs, seen);
  const last = seen.get(key);
  if (!force && last !== undefined && now() - last < RETRY_MS) return;
  seen.set(key, now());
  // A retry may follow an answer whose publish lost the lock: answer from disk, not the memo.
  if (last !== undefined) clearGitMemo();
  jobs.enqueue({ ...question, key });
}

function askList(jobs, home, signature, now) {
  ask(jobs, now, `list:${home}:${signature}`, {
    run: async (o) => {
      let text;
      try {
        const args = ["worktree", "list", "--porcelain"];
        text = await runTimed(o.runGit, args, { cwd: home, timeoutMs: o.timeoutMs });
      } catch (e) {
        listErrors.set(home, { signature, error: String(e?.code ?? "GIT_FAILED").slice(0, 40) });
        return null;
      }
      const r = listCheckouts(home, { runGit: () => text, fs: o.fsLike ?? nodeFs });
      if (!r.available) {
        listErrors.set(home, { signature, error: String(r.error ?? "GIT_FAILED").slice(0, 40) });
        return null;
      }
      listErrors.delete(home);
      publish(home, "list.json", () => ({ v: 1, signature, checkouts: r.checkouts }), o);
      return r;
    },
  });
}

function askNeeds(jobs, home, needs, { ctx, fresh, now, b }) {
  if (!jobs || !needs) return;
  for (const q of branchQuestions(home, needs.branches, { ...b, ctx })) ask(jobs, now, q.key, q);
  for (const q of commitDateQuestions(home, needs.branches, b)) ask(jobs, now, q.key, q);
  const h = (x) => sha256(JSON.stringify(x)).slice(0, 16);
  if (needs.graph) {
    const { canonicalHead, heads } = needs.graph;
    ask(jobs, now, `graph:${home}:${h(needs.graph)}`, {
      op: "commitGraph",
      args: [home, canonicalHead, heads],
    });
  }
  for (const c of needs.trees ?? [])
    ask(jobs, now, `tree:${home}:${c}`, { op: "commitTree", args: [home, c, ctx] });
  if (needs.changes) {
    const { canonicalHead, oldestBase, rangeSize, scopeDirs } = needs.changes;
    ask(jobs, now, `changes:${home}:${h(needs.changes)}`, {
      op: "canonicalChanges",
      args: [home, oldestBase, canonicalHead, scopeDirs],
      opts: { rangeSize },
    });
  }
  for (const x of needs.ids ?? [])
    ask(jobs, now, `ids:${home}:${x.id}:${h(x.rels)}`, {
      op: "gitIds",
      args: [{ id: x.id, root: x.root }, x.rels],
      opts: { home },
    });
  for (const x of needs.ignore ?? [])
    if (x.missing || fresh)
      ask(
        jobs,
        now,
        `ignore:${home}:${x.id}:${h(x.rels)}${fresh ? ":fresh" : ""}`,
        { op: "ignoredIn", args: [{ id: x.id, root: x.root }, x.rels], opts: { home, fresh } },
        fresh,
      );
}

const answer = (index, rev, listCurrent, error) => ({
  available: true,
  complete: Boolean(index?.complete) && listCurrent,
  rev,
  ...(error ? { error } : {}),
  unclassified: index?.unclassified ?? 0,
  counts: index?.counts ?? NO_COUNTS,
});

/** → { available, complete, rev, error?, unclassified, counts: { inProgress, multiVersion } } */
export function refreshIndex(root, opts = {}) {
  const { budgetMs = INDEX_READ_BUDGET_MS, fsLike = nodeFs, now = Date.now } = opts;
  const jobs = opts.jobs === undefined ? registered : opts.jobs;
  const id = projectIdentity(root, { fs: fsLike });
  if (!id.git)
    return { available: false, complete: true, rev: 0, unclassified: 0, counts: NO_COUNTS };
  const home = id.home;
  const dir = checkoutsDir(home);
  let stored = null;
  try {
    stored = readIndexFile(home, fsLike);
    const deadline = now() + budgetMs;
    const ctx = opts.ctx ?? locationContext(home);
    const signature = checkoutSignature(home, { fs: fsLike });
    const list = inputs.readList(home, { fsLike });
    const listCurrent = list?.signature === signature;
    if (!listCurrent && jobs) askList(jobs, home, signature, now);
    const failed = listErrors.get(home);
    const error = !listCurrent && failed?.signature === signature ? failed.error : undefined;
    const provisional = [{ id: "w-main", root: home, adminName: null, head: null, primary: true }];
    const checkouts = (list?.checkouts ?? provisional).filter((c) => {
      try {
        return fsLike.statSync(c.root).isDirectory();
      } catch {
        return false;
      }
    });
    const state = readJson(join(dir, "census.json"), fsLike) ?? {};
    const stats = { ...(state.stats ?? {}) };
    const adminOf = (c) =>
      c.primary ? id.commonDir : join(id.commonDir, "worktrees", String(c.adminName));
    const sigs = new Map(
      checkouts.map((c) => {
        const a = adminOf(c);
        return [
          c.id,
          `${statSig(fsLike, join(a, "logs", "HEAD"))}|${statSig(fsLike, join(a, "index"))}`,
        ];
      }),
    );
    const changed = checkouts.filter((c) => stats[c.id] !== sigs.get(c.id));
    const rest = checkouts.filter((c) => stats[c.id] === sigs.get(c.id));
    const at = rest.findIndex((c) => c.id === state.cursor);
    const order = [...changed, ...rest.slice(at + 1), ...rest.slice(0, at + 1)];
    let cursor = typeof state.cursor === "string" ? state.cursor : null;
    const pendings = [];
    for (const [i, c] of order.entries()) {
      if (i > 0 && now() >= deadline) break; // every call makes progress on one checkout
      const r = scanCheckout(home, c, { ctx, deadline, fsLike, now, write: false });
      if (r.pending) pendings.push(r.pending);
      if (rest.includes(c)) cursor = c.id;
      if (r.complete) stats[c.id] = sigs.get(c.id);
    }
    const ids = new Set(checkouts.map((c) => c.id));
    let removals = [];
    if (listCurrent)
      try {
        removals = fsLike
          .readdirSync(dir)
          .filter((n) => inputs.OWN_FILE.test(n) && !ids.has(n.split(".")[0]));
      } catch {}
    const signatureOf = (index) =>
      sha256(
        `${inputs.inputSignature(home, { fsLike })}\n${inputs.depsSignature(inputs.servingCopies(index), checkouts, { fsLike })}`,
      );
    const fresh = opts.fresh === true;
    const b = { commonDir: id.commonDir, signature, fsLike };
    if (!pendings.length && !removals.length && stored && state.inputs === signatureOf(stored)) {
      askNeeds(jobs, home, state.needs, { ctx, fresh, now, b });
      return answer(stored, stored.rev, listCurrent, error);
    }
    opts._beforePublish?.();
    let held;
    try {
      held = acquireLock(indexLockPath(home), { waitMs: 0, ...quiet });
    } catch {
      askNeeds(jobs, home, state.needs, { ctx, fresh, now, b });
      return answer(stored, stored?.rev ?? 0, false, error);
    }
    let index;
    let needs;
    try {
      for (const p of pendings) publishScan(p, { fsLike }); // false: another refresh published first
      for (const n of removals) fsLike.rmSync(join(dir, n), { force: true });
      const base = inputs.inputSignature(home, { fsLike });
      const prev = readIndexFile(home, fsLike);
      let artIds = new Map();
      try {
        artIds = inputs.artIdsOf(loadRegistry(home, { fsLike }));
      } catch {}
      const ins = inputs.loadInputs(home, checkouts, { fsLike, artIds });
      ins.branches = readBranchFacts(home, ins.canonicalHead, scopeDirsOf(ins.scans), { fsLike });
      ({ needs } = foldIndexDetailed(ins));
      const depSig = inputs.depsSignature(needs.deps, checkouts, { fsLike }); // stat before hashing
      const roots = new Map(checkouts.map((c) => [c.id, c.root]));
      const deps = new Map();
      for (const d of needs.deps) {
        let list = [];
        try {
          list = assetDeps(roots.get(d.checkoutId), d.rel, { fsLike });
        } catch {}
        deps.set(depsKey(d.checkoutId, d.rel), list);
      }
      ({ index, needs } = foldIndexDetailed({ ...ins, deps }));
      const strip = ({ rev: _r, ...x }) => JSON.stringify(x);
      const lastRev = Math.max(prev?.rev ?? 0, Number.isInteger(state.rev) ? state.rev : 0);
      const same = prev && strip(prev) === strip(index);
      index = { ...index, rev: same ? prev.rev : lastRev + 1 };
      if (!same) writeAtomic(join(dir, "index.json"), index, fsLike);
      const sig = sha256(`${base}\n${depSig}`);
      writeAtomic(
        join(dir, "census.json"),
        { v: 1, cursor, stats, inputs: sig, needs, rev: index.rev },
        fsLike,
      );
    } finally {
      releaseLock(held, quiet);
    }
    askNeeds(jobs, home, needs, { ctx, fresh, now, b });
    return answer(index, index.rev, listCurrent, error);
  } catch (e) {
    const code = String(e?.code ?? e?.name ?? "ERROR").slice(0, 40);
    return { ...answer(stored, stored?.rev ?? 0, false), complete: false, error: code };
  }
}
