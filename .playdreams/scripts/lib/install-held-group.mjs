import nodePath from "node:path";
import { COMMON_MANUAL, writeEngineManual } from "./engine-manual.mjs";
import { heldGroupLines, holdIncompatible } from "./import-group.mjs";
import { groupHolds, groupLines } from "./install-file-groups.mjs";
import { holdMovingGroups } from "./moving-groups.mjs";
import { readRetiredTools, retiredToolLines } from "./retired-tools.mjs";
import { writeSidecar } from "./sidecar-write.mjs";
import { backUp, backupLines } from "./update-backup.mjs";

// install()'s writes of stock files are STAGED, then flushed here once every file is classified:
// a new importer of a file the run kept at the project's version (sidecar'd) is not written when
// that kept version lacks what the importer needs (lib/import-group.mjs). It is held back WITH its
// dependency instead: the new version goes to <file>.harness-new, the old file stays, and
// report.heldWithDependency names the group — never a new importer beside an old incompatible
// dependency. Everything else is written exactly as install() always wrote it.
//
// staged: [{ rel, relN, destRel, dst, data, bucket, after, onHold, backup }]
//   bucket   - the report list the write lands in (copied | refreshed | mergedClean)
//   after()  - the base-record note the write carries (install()'s noteStock / base.note)
//   onHold() - the base-record note when the write is held back (the old bytes stay)
//   backup   - the project's edited bytes this write replaces: copied away first (update-backup.mjs)
export function flushStagedWrites({
  staged,
  report,
  fsLike,
  targetRoot,
  destOf,
  dryRun,
  writeSidecars,
  base,
  groups = undefined,
  // relN -> stock text of the files kept against their recorded base (report.keptLocal): such a
  // file gets no sidecar from the classifier, yet a lead it holds names <file>.harness-new.
  keptLocalSources = new Map(),
  // The rels this install ships (a profile's file set); null = every managed file (full profile).
  inScope = null,
  // The release being installed: names the backup folder.
  version = null,
  log = console.log,
}) {
  const norm = (p) => String(p).replaceAll("\\", "/");
  const heldBack = new Set(
    [...report.customized, ...report.customizedManaged, ...report.unknownManaged].map(norm),
  );
  const proposals = new Map(staged.map((s) => [s.relN, String(s.data)]));
  const current = (rel) => {
    try {
      return String(fsLike.readFileSync(nodePath.join(targetRoot, destOf(rel)), "utf8"));
    } catch {
      return null;
    }
  };
  const held = heldBack.size ? holdIncompatible({ proposals, current, heldBack }) : new Map();
  holdMovingGroups({
    groups,
    held,
    staged,
    proposals,
    current,
    heldBack,
    keptLocal: [...keptLocalSources.keys()],
    merged: staged.filter((s) => s.bucket === "mergedClean").map((s) => s.relN),
  });
  // A manifest group whose lead stays at the project's version holds its members (U4); a
  // lead-needs-members group holds its lead unless every member is active stock after the run (E9).
  const kept = new Set([...heldBack, ...held.keys()]);
  const active = [...(report.current ?? []), ...(report.unchanged ?? [])];
  for (const [f, h] of groupHolds({ groups, kept, staged, active, inScope }))
    if (!held.has(f)) held.set(f, h);
  report.heldWithDependency = [];
  if (writeSidecars && !dryRun)
    for (const m of new Set([...held.values()].flatMap((h) => (h.groups ? h.dependsOn : [])))) {
      if (!keptLocalSources.has(m)) continue;
      // Its recorded base is already this text, so the pending entry is a no-op — routed through
      // the one writer anyway, so every sidecar write follows the same rule.
      writeSidecar({
        fsLike,
        dst: nodePath.join(targetRoot, destOf(m)),
        data: keptLocalSources.get(m),
        destRel: destOf(m),
        theirs: keptLocalSources.get(m),
        register: base.registerPending,
      });
    }
  // The common manual goes last: it imports the engine manual, built from parts staged with it.
  const isManual = (s) => s.relN === COMMON_MANUAL;
  for (const s of [...staged.filter((s) => !isManual(s)), ...staged.filter(isManual)]) {
    const h = held.get(s.relN);
    if (h) {
      // The sidecar holds what would have landed (s.data, maybe a merge); the pending base is
      // upstream's bytes (s.theirs), never the merged candidate.
      if (writeSidecars && !dryRun)
        writeSidecar({
          fsLike,
          dst: s.dst,
          data: s.data,
          destRel: s.destRel,
          theirs: s.theirs,
          register: base.inScope?.(s.relN) ? base.registerPending : null,
        });
      // The file on disk keeps its old bytes, and the base record must say so.
      s.onHold?.();
      report.heldWithDependency.push({ file: s.relN, ...h });
      continue;
    }
    if (s.backup != null) {
      const b = backUp({ fsLike, targetRoot, version, rel: s.destRel, data: s.backup, dryRun });
      if (b.error) {
        report.backupFailed.push({ file: s.relN, error: b.error });
        continue; // no copy, no replacement
      }
      report.backedUp.push({ file: s.relN, backup: b.at });
    }
    if (!dryRun) {
      if (isManual(s)) writeEngineManual({ fsLike, root: targetRoot, log });
      fsLike.mkdirSync(nodePath.dirname(s.dst), { recursive: true });
      fsLike.writeFileSync(s.dst, s.data);
      base.wrote(s.destRel, s.data);
    }
    s.after?.();
    report[s.bucket].push(s.rel);
  }
  const plain = new Map([...held].filter(([, h]) => !h.group));
  for (const line of [...heldGroupLines(plain, "[install]"), ...groupLines(held, "[install]")])
    log(line);
  for (const line of backupLines(report, { dryRun })) log(line);
  // Customized agent-facing files that still call a retired tool (lib/retired-tools.mjs). Printed
  // here, by the installer the update loads from its source, so the update that retires a tool
  // names them; the project's own update-summary.mjs is the version before this update.
  for (const line of retiredToolLines({ report, held, read: current, table: readRetiredTools() }))
    log(line);
  return held;
}
