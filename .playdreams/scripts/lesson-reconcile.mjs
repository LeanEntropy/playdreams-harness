// RECONCILE A PERSONA LOG AGAINST ITS JOURNAL. Every lesson `approve` applied is persisted as an
// `applied` candidate, so the candidates say exactly which entries a persona log must contain.
// The exclusive lock plus the pre-read compare (lib/persona-log-write.mjs) make a lost append
// unlikely, not impossible: a read followed by a rename is not an atomic compare-and-swap, so if
// the lock already failed (two owners) AND one writer's compare-to-rename window overlapped the
// other's whole cycle, the later rename dropped the earlier write. This module makes that loss
// DETECTABLE (`missingEntries`, run after every approve — in-process, no spawn) and RECOVERABLE
// (`reconcile`, the `lesson-propose.mjs reconcile` verb): each missing entry is re-appended under
// the exclusive lock through the same guarded write an approval uses.
//
// An entry counts as present when its provenance line (`Source: lesson <id>,`) is in the log OR in
// the log's archive — an archived record is gone from the log on purpose and is never resurrected.
import nodeFs from "node:fs";
import { join } from "node:path";
import { appendAudit, readCandidates } from "./lesson-events.mjs";
import { readText, underLogLock } from "./lesson-rollback.mjs";
import { renderInsert, routeFor } from "./lesson-routes.mjs";
import { archivePathFor } from "./lib/memory-archive.mjs";
import { guardedReplace } from "./lib/persona-log-write.mjs";
import { migrateRelocated } from "./lib/relocated-file.mjs";

const marker = (id) => `Source: lesson ${id},`;

function present(root, route, id, fsLike) {
  const m = marker(id);
  return [route.destination, archivePathFor(route.destination)].some((rel) =>
    (readText(join(root, rel), fsLike) ?? "").includes(m),
  );
}

/** The applied persona-log lessons this check covers (optionally one destination's). */
export function journal(root, { fsLike = nodeFs, destination } = {}) {
  return readCandidates(root, { fsLike }).filter((c) => {
    if (c.status !== "applied" || c.kind === "skill-gap") return false;
    const route = routeFor(c.role);
    return route.kind === "md-log" && (!destination || route.destination === destination);
  });
}

/** `[{ id, role, destination }]` for every applied persona-log lesson whose entry is gone. */
export function missingEntries(root, { fsLike = nodeFs, destination } = {}) {
  return journal(root, { fsLike, destination })
    .filter((c) => !present(root, routeFor(c.role), c.id, fsLike))
    .map((c) => ({ id: c.id, role: c.role, destination: routeFor(c.role).destination }));
}

/**
 * Re-append each missing entry (dry run: report only). Returns `{ checked, missing, restored }`.
 * Each restore re-checks presence under the lock, then goes through guardedReplace; a held lock or
 * a conflict throws retriably (nothing further is written — run it again).
 */
export function reconcile(
  root,
  { dryRun = false, now = () => new Date().toISOString(), fsLike = nodeFs, lockOpts = {} } = {},
) {
  const checked = journal(root, { fsLike }).length;
  const missing = missingEntries(root, { fsLike });
  const restored = [];
  if (dryRun) return { checked, missing, restored };
  const byId = new Map(journal(root, { fsLike }).map((c) => [c.id, c]));
  for (const m of missing) {
    const c = byId.get(m.id);
    const route = routeFor(c.role);
    const dest = join(root, route.destination);
    const done = underLogLock(
      route,
      dest,
      () => {
        if (present(root, route, c.id, fsLike)) return false;
        migrateRelocated(root, route.destination, fsLike);
        const before = readText(dest, fsLike);
        guardedReplace(dest, before, renderInsert(route, c, before ?? "").after, { fsLike });
        return true;
      },
      { fsLike, lockOpts },
    );
    if (!done) continue;
    restored.push(c.id);
    appendAudit(
      root,
      { id: c.id, action: "reconciled", by: "reconcile", destination: route.destination },
      { now, fsLike },
    );
  }
  return { checked, missing, restored };
}
