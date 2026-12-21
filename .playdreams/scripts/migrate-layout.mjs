#!/usr/bin/env node
// Migrate a project from the pre-restructure layout (.civi/ .jen/ tracking/
// docs/companion/ memory/ docs/session-notes.md at the root) to the consolidated
// .playdreams/var/ layout. Safe + idempotent:
//
//  - FILE-GRANULAR merge: moves each legacy file only when the new location does
//    NOT already exist (post-flip the harness may have written some state under
//    var/ already — those newer files win; the legacy copy is left in place).
//  - git mv for TRACKED files (preserves history), fs.rename for gitignored /
//    untracked runtime (Codex #8 — git mv fails on ignored paths).
//  - rewrites the .gitignore harness block (.civi/ ... -> .playdreams/var/**).
//  - --dry-run is the DEFAULT; pass --apply to execute.
//
// Pure planMoves is unit-tested against real temp dirs; the CLI also re-runs
// projection-build + mcp-build and verifies scope-state loads afterwards.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { replaceHarnessGitignoreSection } from "./install-into.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { migrateRelocated, relocationNotice } from "./lib/relocated-file.mjs";
import {
  LEGACY_DIRS,
  LEGACY_SESSION_NOTES,
  legacyChain,
  legacyLayoutDetected,
  RELOCATED_FILES,
  SCOPE_STATE,
  SESSION_NOTES,
} from "./paths.mjs";
import { loadState } from "./scope-state.mjs";

const toPosix = (p) => p.replaceAll("\\", "/");

// Recursively list files (project-relative, posix) under a project-relative dir.
function walk(root, rel) {
  const abs = nodePath.join(root, rel);
  if (!nodeFs.existsSync(abs)) return [];
  const out = [];
  for (const e of nodeFs.readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...walk(root, childRel));
    else out.push(toPosix(childRel));
  }
  return out;
}

// LEGACY_DIRS maps NEW dir -> OLD dir; invert for migration (OLD -> NEW).
export function dirMappings() {
  return Object.entries(LEGACY_DIRS).map(([neu, old]) => ({ legacy: old, neu }));
}

// Plan the file moves for a project root. Only legacy files whose NEW target is
// absent are moved (idempotent + never clobbers newer post-flip state). A single file that
// moved between var/ dirs (RELOCATED_FILES — Civi's design log) goes straight to its FINAL home
// from the newest legacy copy that exists, so a two-hop file never lands at the middle stop.
export function planMoves(root) {
  const moves = [];
  const relocated = new Map();
  // Both present (a shadowed log): a MERGE, applied by migrateRelocated (lib/relocated-file.mjs).
  for (const neu of Object.keys(RELOCATED_FILES)) {
    const from = legacyChain(neu).find((p) => nodeFs.existsSync(nodePath.join(root, p)));
    if (from) relocated.set(from, neu);
  }
  const stops = new Set(Object.keys(RELOCATED_FILES).flatMap((neu) => legacyChain(neu)));
  for (const { legacy, neu } of dirMappings()) {
    for (const rel of walk(root, legacy)) {
      if (relocated.has(rel) || stops.has(rel)) continue; // planned below, or a shadowed older copy
      const to = neu + rel.slice(legacy.length); // swap the dir prefix
      if (!nodeFs.existsSync(nodePath.join(root, to))) moves.push({ from: rel, to });
    }
  }
  for (const [from, to] of relocated)
    moves.push(
      nodeFs.existsSync(nodePath.join(root, to)) ? { from, to, merge: true } : { from, to },
    );
  if (
    nodeFs.existsSync(nodePath.join(root, LEGACY_SESSION_NOTES)) &&
    !nodeFs.existsSync(nodePath.join(root, SESSION_NOTES))
  ) {
    moves.push({ from: LEGACY_SESSION_NOTES, to: SESSION_NOTES });
  }
  return moves;
}

// Set of git-tracked project-relative posix paths (empty if not a git repo).
export function trackedSet(
  root,
  runner = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }),
) {
  try {
    return new Set(
      runner(["ls-files"])
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(toPosix),
    );
  } catch {
    return new Set();
  }
}

// Execute one move: git mv for tracked files, fs.rename otherwise. mkdir parent.
function doMove(root, from, to, tracked, gitRunner) {
  const toAbs = nodePath.join(root, to);
  nodeFs.mkdirSync(nodePath.dirname(toAbs), { recursive: true });
  if (tracked.has(toPosix(from))) {
    try {
      gitRunner(["mv", "-f", from, to]);
      return "git";
    } catch {
      /* fall through to fs */
    }
  }
  nodeFs.renameSync(nodePath.join(root, from), toAbs);
  return "fs";
}

// Recursively remove empty dirs under `abs` (post-order), then `abs` itself if it
// ends up empty. A dir holding an un-moved file is left intact.
function pruneEmptyDirs(abs) {
  if (!nodeFs.existsSync(abs)) return;
  for (const e of nodeFs.readdirSync(abs, { withFileTypes: true })) {
    if (e.isDirectory()) pruneEmptyDirs(nodePath.join(abs, e.name));
  }
  try {
    if (nodeFs.readdirSync(abs).length === 0) nodeFs.rmdirSync(abs);
  } catch {
    /* keep */
  }
}

// Remove the now-empty legacy state dirs (incl. emptied subdirs like
// docs/companion/assets/). Only the legacy roots are traversed — sibling game
// dirs are never touched.
function pruneEmptyLegacyDirs(root) {
  for (const { legacy } of dirMappings()) pruneEmptyDirs(nodePath.join(root, legacy));
}

export function migrate({ root = ".", apply = false } = {}) {
  const moves = planMoves(root);
  const report = { moves, applied: false, gitignoreRewritten: false, gitMoved: 0, fsMoved: 0 };
  if (!apply) return report;

  const tracked = trackedSet(root);
  const gitRunner = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  for (const m of moves) {
    // A relocated file (moved or merged) goes through the one crash-safe migrator.
    if (Object.hasOwn(RELOCATED_FILES, m.to) && migrateRelocated(root, m.to)) {
      report.fsMoved++;
      continue;
    }
    const how = doMove(root, m.from, m.to, tracked, gitRunner);
    if (how === "git") report.gitMoved++;
    else report.fsMoved++;
  }
  pruneEmptyLegacyDirs(root);

  // Refresh the .gitignore harness block (old .civi/ ... -> var/**).
  const giPath = nodePath.join(root, ".gitignore");
  const existing = nodeFs.existsSync(giPath) ? nodeFs.readFileSync(giPath, "utf8") : "";
  const rewritten = replaceHarnessGitignoreSection(existing);
  if (rewritten !== existing) {
    nodeFs.writeFileSync(giPath, rewritten);
    report.gitignoreRewritten = true;
  }

  report.applied = true;
  return report;
}

// Already-released updaters (v1.174 … v1.185) run `migrate-layout.mjs --apply` after an update but
// their OWN in-memory post-step list, so a step a newer release added never ran. This file is the
// newly installed copy, so it chains the installed post-update runner on every --apply exit
// (synchronously, from the `exit` handler: execFileSync is allowed there). The
// runner's own children carry PD_POST_STEPS_CHILD=1, which stops the chain recursing.
function chainPostUpdate(root) {
  if (process.env.PD_POST_STEPS_CHILD === "1") return;
  const runner = nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "post-update.mjs");
  if (!nodeFs.existsSync(runner)) return;
  try {
    execFileSync("node", [runner, "--root", root], {
      cwd: root,
      stdio: "inherit",
      harnessChild: true,
    });
  } catch {
    /* post-update never fails; a spawn error must not fail the migration either */
  }
}

// --- CLI ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const root = nodePath.resolve(argv.find((a) => !a.startsWith("--")) ?? ".");
  // On EVERY --apply exit — the early "nothing to do" exit, the normal end, a crash.
  if (apply) process.once("exit", () => chainPostUpdate(root));

  if (!legacyLayoutDetected(root) && planMoves(root).length === 0) {
    console.log(`[migrate] ${root} is already on the .playdreams/var/ layout — nothing to do.`);
    process.exit(0);
  }

  const report = migrate({ root, apply });
  console.log(
    `[migrate] ${apply ? "APPLYING" : "DRY RUN (pass --apply to execute)"} — ${report.moves.length} file(s) to move:`,
  );
  for (const m of report.moves.slice(0, 40)) console.log(`  ${m.from}  ->  ${m.to}`);
  if (report.moves.length > 40) console.log(`  … and ${report.moves.length - 40} more`);

  if (apply) {
    console.log(
      `[migrate] moved ${report.gitMoved} tracked (git mv) + ${report.fsMoved} untracked (rename)${report.gitignoreRewritten ? ", .gitignore refreshed" : ""}.`,
    );
    for (const m of report.moves)
      if (Object.hasOwn(RELOCATED_FILES, m.to))
        for (const line of relocationNotice(root, m.to).lines) console.log(`[migrate] ${line}`);
    for (const [label, script] of [
      ["projection-build", "projection-build.mjs"],
      ["mcp-build", "mcp-build.mjs"],
    ]) {
      try {
        execFileSync("node", [nodePath.join(root, ".playdreams", "scripts", script)], {
          cwd: root,
          stdio: "ignore",
        });
      } catch {
        console.warn(`[migrate] (warning) ${label} did not run cleanly — run it manually.`);
      }
    }
    const state = loadState(nodePath.join(root, SCOPE_STATE));
    console.log(
      state
        ? `[migrate] verified: scope-state loads (stage ${state.stage}).`
        : "[migrate] note: no scope-state found (fresh/unstarted project).",
    );
    console.log("[migrate] DONE. Review the diff, then commit.");
  }
}
