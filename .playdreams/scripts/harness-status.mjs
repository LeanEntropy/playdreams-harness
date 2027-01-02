#!/usr/bin/env node
// One-line harness version surface for /game-status, plus the honest caveat when the tree is mixed.
//
// Once the updater deliberately PRESERVES harness modules a project has customized, the recorded
// version is a claim the tree does not fully satisfy: v1.97 with three v1.91 modules still running.
// harness-version.json records that set (preservedModules); this prints it so the mixed state is
// inspectable instead of invisible. Silent about preservation when there is none — the common case.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "./lib/env-child.mjs";
import { codexHooksNote, codexVersionNote } from "./lib/host.mjs";
import { HARNESS_VERSION_FILE } from "./paths.mjs";

export const VERSION_FILE = HARNESS_VERSION_FILE;
export const TEMPLATE_MANIFEST = ".playdreams/template-manifest.json";

export function formatStatus(state) {
  if (!state)
    return "harness: version not recorded (installed before the updater, or never updated)";
  const lines = [
    `harness: v${state.version ?? "?"}${state.commit ? ` (${String(state.commit).slice(0, 7)})` : ""}${
      state.updatedAt ? ` — updated ${String(state.updatedAt).slice(0, 10)}` : ""
    }`,
  ];
  const preserved = Array.isArray(state.preservedModules) ? state.preservedModules : [];
  if (preserved.length) {
    lines.push(
      `  ${preserved.length} harness module(s) you customized are running OLDER code than that version:`,
    );
    for (const p of preserved.slice(0, 10)) lines.push(`    ${p}`);
    if (preserved.length > 10) lines.push(`    … and ${preserved.length - 10} more`);
    lines.push("  Diff each against its .harness-new sidecar to adopt upstream changes.");
  }
  return lines.join("\n");
}

export function readVersionState(root = process.cwd(), fsLike = nodeFs) {
  try {
    return JSON.parse(fsLike.readFileSync(nodePath.join(root, VERSION_FILE), "utf8"));
  } catch {
    return null;
  }
}

// Newest `chore(release): vX.Y.Z` commit subject -> "X.Y.Z". null when git is absent, this is not a
// repo, or no release commit exists. Never throws.
export function gitReleaseVersion(root = process.cwd()) {
  try {
    // Only ask git when `root` IS a checkout — git's discovery walks UP, so an arbitrary directory
    // would otherwise answer with some unrelated ancestor repo's release commit.
    if (!nodeFs.existsSync(nodePath.join(root, ".git"))) return null;
    const out = execFileSync("git", ["log", "-1", "--format=%s", "--grep=^chore(release): v"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return /^chore\(release\): v(\d+\.\d+(?:\.\d+)?)/m.exec(out)?.[1] ?? null;
  } catch {
    return null;
  }
}

// The harness version this tree is on. ONE source of truth: `templateVersion` in the tracked
// template manifest — the release commit stamps it (version.mjs --bump), every install receives it
// as a managed file, and the harness clone has it at HEAD. The gitignored per-install marker is only
// a fallback for a tree with no manifest: its `version` is a second copy that nothing refreshes on a
// `git pull` or a release cut from a worktree, and it once held the banner at v1.177.0 while the
// manifest said v1.180.1. Last resort: the newest release commit. null when nothing resolves —
// callers print nothing rather than an "unknown" that reads like a fact.
export function resolveHarnessVersion(
  root = process.cwd(),
  { fsLike = nodeFs, git = gitReleaseVersion } = {},
) {
  try {
    const manifest = JSON.parse(
      fsLike.readFileSync(nodePath.join(root, TEMPLATE_MANIFEST), "utf8"),
    );
    if (manifest?.templateVersion) return String(manifest.templateVersion);
  } catch {
    /* no manifest here — fall through to the marker */
  }
  const recorded = readVersionState(root, fsLike)?.version;
  if (recorded) return String(recorded);
  try {
    return git(root) ?? null;
  } catch {
    return null;
  }
}

// The project's studio extensions and edited studio files; [] without either. Loaded here only:
// hooks import this module for the version alone.
export async function studioStatus(root) {
  try {
    const { studioReport, studioLines } = await import("./lib/extension-compat.mjs");
    const { editedStudioFiles } = await import("./lib/studio-edited-files.mjs");
    const { resolveProjectEngine } = await import("./game-dir.mjs");
    const engine = resolveProjectEngine(root);
    const customizedManaged = editedStudioFiles({ root });
    const studio = studioReport({ root, engine, sourceRoot: root, report: { customizedManaged } });
    // A merged edit has no sidecar, so the two kinds are told apart by the file beside it.
    const beside = (p) => nodeFs.existsSync(nodePath.join(root, `${p}.harness-new`));
    return studioLines({
      ...studio,
      kept: studio.kept.filter(beside),
      merged: studio.kept.filter((p) => !beside(p)),
    });
  } catch {
    return [];
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  console.log(formatStatus(readVersionState(process.cwd())));
  for (const note of [codexHooksNote(process.cwd()), await codexVersionNote()])
    if (note) console.log(`  ${note}`);
  for (const l of await studioStatus(process.cwd())) console.log(l);
}
