// Writes a finished update from its trial copy (lib/update-candidate.mjs) into the project: all of it,
// or nothing. The old files are saved first, a journal says what is being written, and
// hooks/update-recover.mjs puts everything back when a write fails or the update is cut off.
import nodeFs from "node:fs";
import nodePath from "node:path";
import {
  dropFile,
  JOURNAL,
  placeFile,
  readJournal,
  recover,
  stateOf,
  UNDO_DIR,
  writeJournal,
} from "../../hooks/update-recover.mjs";

// Written before all others, so that a project cut off later can repair itself at the next start.
const FIRST = [".playdreams/hooks/update-recover.mjs", ".claude/settings.json"];

/** The paths that are no longer as they were when the copy was made. */
export const movedSince = (root, changes) =>
  changes.filter((c) => stateOf(root, c.path) !== c.before).map((c) => c.path);

function saveOld(root, changes, versions) {
  const undo = nodePath.join(root, UNDO_DIR);
  nodeFs.rmSync(undo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  nodeFs.mkdirSync(undo, { recursive: true });
  nodeFs.writeFileSync(nodePath.join(undo, ".gitignore"), "*\n");
  for (const { path, before } of changes) {
    if (before === null) continue;
    const to = nodePath.join(undo, "files", path);
    nodeFs.mkdirSync(nodePath.dirname(to), { recursive: true });
    nodeFs.copyFileSync(nodePath.join(root, path), to);
  }
  const journal = { state: "writing", pid: process.pid, at: new Date().toISOString(), ...versions };
  writeJournal(root, { ...journal, changes });
}

/**
 * changes: [{ path, before, after }] as compareCandidate gives them; `dir` holds the new files.
 * -> { ok: true } | { ok: false, moved } (nothing written) | { ok: false, error, restored } (put back).
 */
export function publish({ root, dir, changes, from = null, to = null, onWrite = () => {} }) {
  const moved = movedSince(root, changes);
  if (moved.length) return { ok: false, moved };
  const rank = (c) => {
    const n = FIRST.indexOf(c.path);
    return n < 0 ? FIRST.length + (c.after === null) : n;
  };
  const ordered = [...changes].sort((a, b) => rank(a) - rank(b));
  saveOld(root, ordered, { from, to });
  try {
    for (const c of ordered) {
      onWrite(c.path);
      if (c.after === null) dropFile(root, c.path);
      else placeFile(nodePath.join(dir, c.path), root, c.path);
    }
    writeJournal(root, { ...readJournal(root), state: "done" });
    return { ok: true };
  } catch (e) {
    const restored = recover(root);
    return { ok: false, error: e.message, restored };
  }
}

export { JOURNAL, UNDO_DIR };
