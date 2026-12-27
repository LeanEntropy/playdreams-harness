// The one lane-merge entry point (worktree-hygiene.mjs `merge`): merge a finished lane's branch into
// the main checkout, verify the merged commit in a clean checkout, sync the lane's gitignored
// contract files back (warm-worktree --sync-back), then remove the worktree and its branch.
//
// Every step stops the run on failure and KEEPS the lane, so nothing it holds is lost: a refused
// merge is aborted (main's HEAD unchanged), a red verify or a sync-back conflict leaves the merge
// commit local and the worktree in place. Worktrees vanish at any moment: a lane directory that is
// gone (before or mid-run) still merges by branch — its commits live in the repository — skips the
// sync-back with a note (its gitignored output went with it) and is pruned. Nothing ever falls back
// to the main checkout: the primary checkout is never a lane, never a sync source, never removed.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { runBaseline } from "../clean-baseline.mjs";
import { syncBackState } from "../warm-worktree.mjs";
import {
  lockPid,
  mainRootOf,
  parsePorcelain,
  pidAlive,
  removeWorktree,
  runGit,
} from "./worktree-hygiene-core.mjs";

const norm = (p) => {
  const s = nodePath.resolve(p).replaceAll("\\", "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
};
const inside = (dir, p) => p === dir || p.startsWith(`${dir}/`);
const quiet = { log() {}, error() {} };

const OPS = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
];
/** The git operation in progress in `dir` ("merge" | "rebase" | …) or null. */
function opInProgress(dir, fs) {
  const p = runGit(dir, ["rev-parse", ...OPS.flatMap(([m]) => ["--git-path", m])]);
  if (!p.ok) return "git operation (state unreadable)";
  const paths = p.out.split(/\r?\n/);
  const hit = OPS.find((_, i) => paths[i] && fs.existsSync(nodePath.resolve(dir, paths[i])));
  return hit ? hit[1] : null;
}

/** Find the lane by worktree path or branch name. → { lane } | { why } */
function findLane(main, primary, linked, lane) {
  const byPath = linked.find((e) => norm(e.path) === norm(lane));
  const hit = byPath ?? linked.find((e) => e.branch === lane);
  if (hit) return { lane: hit };
  if (norm(lane) === norm(primary.path)) return { why: "that is the main checkout, not a lane" };
  // A lane whose worktree was already pruned is still its branch.
  const br = runGit(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${lane}`]);
  if (br.ok) return { lane: { path: null, branch: lane, locked: false, lockReason: "" } };
  return { why: `no linked worktree or branch named ${lane}` };
}

/**
 * Merge, verify, sync back, remove. → { ok, status: pass|fail|unverifiable, why?, main, lane,
 * mergedHead?, steps: [{ step, detail }] }
 */
export function mergeLane({
  root = ".",
  lane,
  ffOnly = false,
  verify = null, // { cmd, args } — run in a clean checkout of the merged commit
  cwd = process.cwd(),
  fs = nodeFs,
  logger = quiet,
} = {}) {
  const steps = [];
  const out = { ok: false, status: "unverifiable", main: null, lane: null, steps };
  const stop = (status, why) => Object.assign(out, { status, why });
  const note = (step, detail) => steps.push({ step, detail });
  if (!lane) return stop("unverifiable", "no lane given (a worktree path or branch name)");

  const main = mainRootOf(root, fs);
  if (!main) return stop("unverifiable", `${root} is not inside a git checkout`);
  out.main = main;
  const list = runGit(main, ["worktree", "list", "--porcelain"]);
  if (!list.ok) return stop("unverifiable", `git worktree list failed: ${list.why}`);
  const [primary, ...linked] = parsePorcelain(list.out).filter((e) => !e.bare);
  if (!primary?.branch)
    return stop("fail", "the main checkout is detached — nothing to merge into");
  const mainBranch = primary.branch;
  const found = findLane(main, primary, linked, lane);
  if (!found.lane) return stop("fail", found.why);
  const w = found.lane;
  out.lane = { path: w.path, branch: w.branch };
  if (!w.branch) return stop("fail", `${w.path} is detached — merge it by hand`);
  if (w.branch === mainBranch) return stop("fail", `${w.branch} is the main branch`);
  const present = () => Boolean(w.path) && fs.existsSync(w.path);
  if (present() && inside(norm(w.path), norm(cwd)))
    return stop("fail", "run the merge from outside the lane's worktree");
  if (w.locked) {
    const pid = lockPid(w.lockReason);
    if (pid === null || pidAlive(pid))
      return stop("fail", `${w.path} is locked by a live session (${w.lockReason || "no pid"})`);
  }
  if (present()) {
    const s = runGit(w.path, ["status", "--porcelain", "--untracked-files=no"]);
    if (s.ok && s.out)
      return stop("fail", `${w.path} has uncommitted tracked changes — commit first`);
  } else note("check", "the lane's worktree is gone — merging its branch");

  // 1. merge — never on top of the user's own merge/rebase/cherry-pick/revert, and abort only a
  // merge this run started (MERGE_HEAD absent before, present after)
  const busy = opInProgress(main, fs);
  if (busy) return stop("fail", `a ${busy} in progress in the main checkout — finish it first`);
  const merge = runGit(main, ["merge", "--no-edit", ...(ffOnly ? ["--ff-only"] : []), w.branch]);
  if (!merge.ok) {
    if (opInProgress(main, fs) === "merge") runGit(main, ["merge", "--abort"]);
    return stop(
      "fail",
      `merge of ${w.branch} refused (aborted, ${mainBranch} unchanged): ${merge.why}`,
    );
  }
  out.mergedHead = runGit(main, ["rev-parse", "HEAD"]).out;
  note("merge", `${w.branch} → ${mainBranch} at ${out.mergedHead.slice(0, 12)}`);

  // 2. verify the merged commit, in a clean checkout (other lanes' uncommitted files never leak in)
  if (verify?.cmd) {
    const v = runBaseline({
      root: main,
      commit: out.mergedHead,
      cmd: verify.cmd,
      args: verify.args,
    });
    Object.assign(out, { verify: { status: v.status, exitCode: v.exitCode, why: v.why } });
    if (v.status !== "pass") {
      const why = v.status === "fail" ? `exit ${v.exitCode}` : v.why;
      logger.error(v.stdout + v.stderr);
      return stop(v.status, `verify ${v.status} at the merged commit (${why}) — lane kept`);
    }
    note("verify", "passed in a clean checkout of the merged commit");
  }

  // 3. sync gitignored contract files back (the lane can vanish at any moment, so re-check)
  if (present()) {
    const sb = syncBackState({ destRoot: w.path, srcRoot: main, fsLike: fs, logger });
    if (!sb.ok) {
      const why = sb.reason ?? `conflict on ${sb.conflicts.join(", ")}`;
      return stop("fail", `sync-back refused (${why}) — lane kept, merge stays local`);
    }
    note("sync-back", sb.copied.length ? `copied ${sb.copied.length} file(s)` : "nothing changed");
  } else note("sync-back", "skipped — the worktree is gone, its gitignored output with it");

  // 4. remove worktree and branch (never forced: an untracked file in the lane keeps it)
  if (present()) {
    if (w.locked) runGit(main, ["worktree", "unlock", w.path]);
    const r = removeWorktree(main, w.path);
    if (!r.ok && present()) return stop("fail", `worktree remove refused: ${r.why} — branch kept`);
    note("remove", r.ok ? "worktree removed" : "worktree vanished — pruned");
  }
  runGit(main, ["worktree", "prune"]);
  const b = runGit(main, ["branch", "-d", w.branch]);
  note("branch", b.ok ? `deleted ${w.branch}` : `kept ${w.branch}: ${b.why}`);
  if (!b.ok) return stop("fail", `branch ${w.branch} not deleted: ${b.why}`);
  return Object.assign(out, { ok: true, status: "pass" });
}
