#!/usr/bin/env node
// post-update — the INSTALLED post-update runner: runs lib/update-post-steps.mjs POST_STEPS from the
// tree an update just wrote, once per installed commit.
//
// Why it exists: the updater that performs an update is the OLD release's copy, already loaded in
// memory, so its own post-step list is the OLD one — a step added in release N never ran on the
// first update to N. Three triggers reach THIS file instead, which always carries the new list:
//   1. the current updater's runPostSteps() spawns it;
//   2. already-released updaters (v1.174 … v1.185) run `migrate-layout.mjs --apply` after the
//      update, and the installed migrate-layout chains this runner on every --apply exit;
//   3. the SessionStart backstop (hooks/session-dispatch.mjs) spawns it detached when the stamp
//      says the installed commit's steps never completed.
//
// The stamp (.playdreams/var/state/post-steps.json) records { version, commit, at, ok, touched }:
// `touched` = the paths the steps created or changed (from `git status`), hashed, so the next
// update's clean-tree check (lib/update-clean-tree.mjs) treats them as update-owned. A failing
// step never fails anything: the stamp says ok:false, one line names the commands, exit 0.
//
//   node .playdreams/scripts/post-update.mjs [--root <dir>] [--force] [--status]
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { dirtyPaths } from "./lib/update-clean-tree.mjs";
import { POST_STEPS, postStepsFor } from "./lib/update-post-steps.mjs";

export const STAMP_REL = ".playdreams/var/state/post-steps.json";
const VERSION_REL = ".playdreams/harness-version.json";
export const CHILD_ENV = "PD_POST_STEPS_CHILD";

function readJson(p) {
  try {
    return JSON.parse(nodeFs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** Has the installed commit's post-update run completed? Never throws. */
export function postStepsPending(root = process.cwd()) {
  const v = readJson(nodePath.join(root, VERSION_REL));
  if (!v) return { pending: false, version: null, commit: null };
  const s = readJson(nodePath.join(root, STAMP_REL));
  const done = Boolean(s?.ok) && s?.commit === (v.commit ?? null);
  return { pending: !done, version: v.version ?? null, commit: v.commit ?? null };
}

// Every dirty path with its content hash (null = deleted/unreadable). Not a git repo → {}.
function dirtySnapshot(root, hash) {
  let out;
  try {
    out = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return {};
  }
  const snap = {};
  for (const rel of dirtyPaths(out)) {
    try {
      snap[rel] = hash(nodeFs.readFileSync(nodePath.join(root, rel), "utf8"));
    } catch {
      snap[rel] = null;
    }
  }
  return snap;
}

/**
 * Run POST_STEPS in `root` unless the stamp already holds a successful run for the installed
 * commit (`force` reruns). → { ran, ok, skipped? }. Never throws.
 */
export async function runInstalledPostSteps({
  root = process.cwd(),
  run = execFileSync,
  force = false,
  warn = console.warn,
} = {}) {
  const v = readJson(nodePath.join(root, VERSION_REL));
  if (!v) return { ran: false, ok: false, skipped: "no-version" };
  if (!force && !postStepsPending(root).pending)
    return { ran: false, ok: true, skipped: "already-ran" };
  // Loaded here, not at the top: SessionStart imports this module for postStepsPending alone.
  const { hashContent } = await import("./install-into.mjs");
  const before = dirtySnapshot(root, hashContent);
  const failed = [];
  // In process, no spawn: the installed personas' new model roles join config.json's `models` (U7).
  const { mergeConfigRoles } = await import("./lib/config-roles.mjs");
  await mergeConfigRoles(root); // never throws; a skipped merge falls back to defaultModel at read time
  // In process too: a legacy config `engineVersion` moves under its engine (never throws, idempotent).
  try {
    const { migrateEngineVersionConfig } = await import("./lib/engine-version-migrate.mjs");
    const m = migrateEngineVersionConfig(root);
    if (m.skipped === "below-floor")
      console.error(
        "[post-update] config.json engineVersion is below the engine's minimum — left as is; upgrade the project's engine, then set it.",
      );
  } catch {
    /* an older tree without the module: readers still accept the legacy key */
  }
  for (const args of postStepsFor(readJson(nodePath.join(root, ".playdreams", "config.json")))) {
    try {
      run("node", [...args], {
        cwd: root,
        stdio: "inherit",
        harnessChild: true, // harness scripts re-resolve their own config
        env: { ...process.env, [CHILD_ENV]: "1" },
      });
    } catch {
      failed.push(args);
    }
  }
  const touched = {};
  for (const [rel, h] of Object.entries(dirtySnapshot(root, hashContent)))
    if (h !== null && before[rel] !== h) touched[rel] = h;
  const ok = failed.length === 0;
  try {
    const p = nodePath.join(root, STAMP_REL);
    nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
    const stamp = {
      version: v.version ?? null,
      commit: v.commit ?? null,
      at: new Date().toISOString(),
      ok,
      touched,
    };
    nodeFs.writeFileSync(p, `${JSON.stringify(stamp, null, 2)}\n`);
  } catch {
    /* unwritable var/: the SessionStart backstop simply tries again */
  }
  if (!ok) {
    const cmds = POST_STEPS.map((a) => `node ${a.join(" ")}`).join(" && ");
    warn(`[update] post-update steps did not complete — run: ${cmds}`);
  }
  return { ran: true, ok };
}

function statusLine(root) {
  const p = postStepsPending(root);
  if (!p.commit && !p.version) return "[post-update] no harness-version.json — nothing to run.";
  const s = readJson(nodePath.join(root, STAMP_REL));
  if (!p.pending) return `[post-update] v${p.version}: done (${s.at}).`;
  return s?.commit === p.commit
    ? `[post-update] v${p.version}: pending — the last run failed (${s.at}); rerun: node .playdreams/scripts/post-update.mjs`
    : `[post-update] v${p.version}: pending — not run yet for this commit.`;
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const root = nodePath.resolve(i >= 0 && argv[i + 1] ? argv[i + 1] : ".");
  try {
    if (argv.includes("--status")) console.log(statusLine(root));
    else await runInstalledPostSteps({ root, force: argv.includes("--force") });
  } catch {
    /* never fail an update */
  }
  process.exit(0);
}
