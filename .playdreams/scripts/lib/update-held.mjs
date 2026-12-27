// The updater's view of what an earlier update left behind: the version the project's files are at,
// the new versions still waiting as <file>.harness-new, and the .claude/ copies of a file merged by
// hand. Used by update-harness.mjs and resolve-sidecars.mjs.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";

/**
 * The version record to trust. harness-version.json is untracked, so it survives a Git rollback (or
 * a branch switch) and still names the other version; the tracked manifest moved with the files. When
 * they disagree the recorded commit is not this tree's, neither for "already up to date" nor as a
 * merge base. -> { record, line } (line = what to print, or null).
 */
export function trackedRecord(record, trackedVersion) {
  if (!record?.version || !trackedVersion || record.version === trackedVersion)
    return { record, line: null };
  return {
    record: { ...record, version: trackedVersion, commit: null },
    line: `[update] This project's files are at v${trackedVersion}, but the last update recorded here was v${record.version} (a Git rollback or another branch). Updating from v${trackedVersion}.`,
  };
}

/** The lines of a run that installs nothing while files are still held back (findSidecars rows). */
export function heldFileLines(sidecars) {
  if (!sidecars.length) return [];
  return [
    `[update] REVIEW — ${sidecars.length} file(s) from an earlier update still wait for you; the new version is beside each:`,
    ...sidecars.map((s) => `    ${s.file}.harness-new`),
    "  See what each one needs: node .playdreams/scripts/resolve-sidecars.mjs (then --apply-safe)",
  ];
}

const PROJECTOR = ".playdreams/scripts/projection-build.mjs";
const PROJECTED_RE =
  /^\.playdreams\/(?:(?:skills|contexts|personas|engines|profiles|workers)\/|agent-extensions\/_(?:implementer|reviewer)-brief\.md$)/;

/**
 * After a merge run by hand: refresh .claude/ when a file it is generated from changed. The merge an
 * update runs itself needs none, post-update.mjs regenerates last. Never throws.
 */
export function regenerateAfterMerge(root, files, { run = execFileSync, log = console.log } = {}) {
  if (!files.some((f) => f === PROJECTOR || PROJECTED_RE.test(f))) return;
  const script = nodePath.join(root, PROJECTOR);
  if (!nodeFs.existsSync(script)) return;
  try {
    run(process.execPath, [script, "--prune"], {
      cwd: root,
      stdio: "ignore",
      harnessChild: true,
      windowsHide: true,
    });
    log("[update] .claude/ regenerated from the merged files.");
  } catch {
    log(`[update] .claude/ was not regenerated. Run: node ${PROJECTOR} --prune`);
  }
}
