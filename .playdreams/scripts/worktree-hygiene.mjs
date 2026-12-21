#!/usr/bin/env node
// worktree-hygiene — clean up linked git worktrees whose work is already merged.
//
//   node .playdreams/scripts/worktree-hygiene.mjs [list] [--json] [--root <dir>]   (read-only)
//   node .playdreams/scripts/worktree-hygiene.mjs --apply [--json] [--root <dir>]
//   node .playdreams/scripts/worktree-hygiene.mjs merge <lane-path|branch> [--ff-only] [--json]
//        [--root <dir>] [-- <verify command> [args...]]
//
// `merge` is the ONE lane-merge entry point (lib/lane-merge.mjs): merge the lane's branch into the
// main checkout, run the verify command in a clean checkout of the merged commit, sync the lane's
// gitignored contract files back (warm-worktree --sync-back), remove the worktree and its branch.
// Any refused step keeps the lane; a lane whose worktree vanished still merges by branch and is
// pruned; it never falls back to the main checkout.
//
// Owner rule: "when the work in a worktree is merged, remember to clean the worktree. Maintain code
// and git hygiene." `list` gives every linked worktree a verdict (lib/worktree-hygiene-core.mjs):
// `removable` = its HEAD is on the main branch, no tracked uncommitted change, not the adopted
// playable checkout, not locked by a live process; otherwise `keep` + the reason.
// `--apply` touches ONLY the removable ones: `git worktree remove` (never forced — a stale lock is
// unlocked first, so an unclean tree still refuses), `git branch -d` on the merged branch (never -D),
// then one `git worktree prune`. A directory already gone is pruned, never an error.
// Exit codes: verdict.mjs (0 pass / 1 fail = a removal failed / 2 unverifiable = git could not be
// asked, or there is no linked worktree to look at); a usage error also exits 2.
import "./lib/script-run.mjs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { mergeLane } from "./lib/lane-merge.mjs";
import { classifyWorktrees, runGit } from "./lib/worktree-hygiene-core.mjs";
import { nonEmpty, report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "worktree-hygiene";
const UNIT = "linked worktree(s)";

/** Remove every removable worktree under `root`'s repository. → { ok, why?, removed, failed, kept } */
export function applyHygiene(root = ".", { cwd = process.cwd() } = {}) {
  const res = classifyWorktrees(root, { cwd });
  const removed = [];
  const failed = [];
  if (!res.ok) return { ...res, removed, failed, kept: [] };
  const { main } = res;
  const targets = res.worktrees.filter((w) => w.verdict === "removable");
  for (const w of targets) {
    const done = { path: w.path, branch: w.branch, actions: [] };
    if (w.locked) {
      runGit(main, ["worktree", "unlock", w.path]);
      done.actions.push(`unlocked stale lock (pid ${w.lockPid} is dead)`);
    }
    if (w.missing) done.actions.push("directory already gone — pruned");
    else {
      const r = runGit(main, ["worktree", "remove", w.path]);
      if (r.ok) done.actions.push("removed");
      else if (!existsSync(w.path)) done.actions.push("directory vanished — pruned");
      else {
        failed.push({ path: w.path, why: r.why });
        continue;
      }
    }
    removed.push(done);
  }
  runGit(main, ["worktree", "prune"]);
  for (const d of removed) {
    const w = targets.find((t) => t.path === d.path);
    if (!w?.branchMerged) continue;
    const b = runGit(main, ["branch", "-d", w.branch]);
    d.actions.push(
      b.ok ? `deleted merged branch ${w.branch}` : `kept branch ${w.branch}: ${b.why}`,
    );
  }
  const kept = res.worktrees.filter((w) => w.verdict === "keep");
  return { ok: true, main, mainBranch: res.mainBranch, removed, failed, kept };
}

function verdictOf(res, n, { apply }) {
  if (!res.ok) return unverifiable(res.why, { unit: UNIT });
  const empty = nonEmpty(n, UNIT, "no linked worktrees — nothing to clean");
  if (empty) return empty;
  if (apply && res.failed.length)
    return verdict({
      status: "fail",
      checked: n,
      of: n,
      unit: UNIT,
      reason: `${res.failed.length} removal(s) failed: ${res.failed.map((f) => `${f.path} (${f.why})`).join("; ")}`,
    });
  const removable = apply
    ? res.removed.length
    : res.worktrees.filter((w) => w.verdict === "removable").length;
  const detail = apply
    ? `${removable} removed, ${res.kept.length} kept`
    : `${removable} removable, ${n - removable} kept${removable ? " — run with --apply to remove them" : ""}`;
  return verdict({ status: "pass", checked: n, of: n, unit: UNIT, detail });
}

function mergeMain(argv) {
  const dd = argv.indexOf("--");
  const head = dd < 0 ? argv : argv.slice(0, dd);
  const [cmd, ...cmdArgs] = dd < 0 ? [] : argv.slice(dd + 1);
  const o = { root: ".", ffOnly: false, json: false, lane: null };
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === "--ff-only") o.ffOnly = true;
    else if (a === "--json") o.json = true;
    else if (a === "--root" && head[i + 1]) o.root = head[++i];
    else if (!a.startsWith("--") && !o.lane) o.lane = a;
    else {
      console.error(
        `[X] unrecognised argument: ${a} (usage: worktree-hygiene.mjs merge <lane-path|branch> [--ff-only] [--json] [--root <dir>] [-- <verify command>])`,
      );
      return 2;
    }
  }
  const res = mergeLane({
    root: resolve(o.root),
    lane: o.lane,
    ffOnly: o.ffOnly,
    verify: cmd ? { cmd, args: cmdArgs } : null,
    logger: o.json ? { log() {}, error: console.error } : console,
  });
  const v =
    res.status === "pass"
      ? verdict({
          status: "pass",
          checked: 1,
          of: 1,
          unit: "lane(s)",
          detail: `${res.lane.branch} merged and cleaned`,
        })
      : res.status === "fail"
        ? verdict({ status: "fail", checked: 1, of: 1, unit: "lane(s)", reason: res.why })
        : unverifiable(res.why, { unit: "lane(s)" });
  if (o.json) console.log(JSON.stringify({ ...res, verdict: v }, null, 2));
  else for (const s of res.steps) console.log(`[V] ${s.step}: ${s.detail}`);
  return report(TOOL, v, o.json ? { log: console.error, error: console.error } : console);
}

function main(argv) {
  if (argv[0] === "merge") return mergeMain(argv.slice(1));
  const args = [...argv];
  const flags = { apply: false, json: false, root: "." };
  while (args.length) {
    const a = args.shift();
    if (a === "list") continue;
    if (a === "--apply") flags.apply = true;
    else if (a === "--json") flags.json = true;
    else if (a === "--root" && args.length) flags.root = args.shift();
    else {
      console.error(
        `[X] unrecognised argument: ${a} (usage: worktree-hygiene.mjs [list] [--apply] [--json] [--root <dir>] | merge <lane> ...)`,
      );
      return 2;
    }
  }
  const root = resolve(flags.root);
  let res;
  let n;
  if (flags.apply) {
    res = applyHygiene(root);
    n = res.ok ? res.removed.length + res.failed.length + res.kept.length : 0;
  } else {
    res = classifyWorktrees(root, { cwd: process.cwd() });
    n = res.worktrees.length;
  }
  const v = verdictOf(res, n, flags);
  if (flags.json) console.log(JSON.stringify({ ...res, verdict: v }, null, 2));
  else if (flags.apply) {
    for (const d of res.removed ?? []) console.log(`[V] ${d.path}: ${d.actions.join("; ")}`);
    for (const f of res.failed ?? []) console.log(`[X] ${f.path}: ${f.why}`);
    for (const w of res.kept ?? []) console.log(`    keep ${w.path} (${w.reason})`);
  } else
    for (const w of res.worktrees ?? [])
      console.log(
        `${w.verdict === "removable" ? "[V] removable" : "    keep     "} ${w.path} [${w.branch ?? "detached"}] (${w.reason})`,
      );
  // With --json the verdict line goes to stderr so stdout stays parseable.
  return report(TOOL, v, flags.json ? { log: console.error, error: console.error } : console);
}

if (isEntrypoint(import.meta.url)) process.exit(main(process.argv.slice(2)));
