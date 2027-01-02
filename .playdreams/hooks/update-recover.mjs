#!/usr/bin/env node
// Puts a project back when an update was cut off while it wrote its files, and undoes the last update
// when the user asks for it. SessionStart hook, and a library for the updater (lib/update-publish.mjs).
//   node .playdreams/hooks/update-recover.mjs --undo     the user asked to undo the harness update
// Node built-ins only, on purpose: after a cut-off update any other harness file may be the wrong one.
// The updater writes this file and its settings entry before all others.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const UNDO_DIR = ".playdreams/var/update-undo";
export const JOURNAL = `${UNDO_DIR}/journal.json`;
export const TMP_SUFFIX = ".pd-update-tmp";
const RETRY = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

export function readJournal(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, JOURNAL), "utf8"));
  } catch {
    return null;
  }
}

/** The hash of a file's bytes, null when there is no file, "dir" for a folder. */
export function stateOf(root, rel) {
  try {
    const p = path.join(root, rel);
    if (fs.lstatSync(p).isDirectory()) return "dir";
    return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    throw e;
  }
}

// Windows refuses a file for a moment while a virus scanner or an editor holds it.
export function withRetry(run, tries = 12) {
  for (let n = 1; ; n++) {
    try {
      return run();
    } catch (e) {
      if (!RETRY.has(e?.code) || n >= tries) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * n);
    }
  }
}

/** `from` lands at root/rel in one step: never a half-written file. */
export function placeFile(from, root, rel) {
  const to = path.join(root, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  withRetry(() => fs.copyFileSync(from, to + TMP_SUFFIX));
  withRetry(() => fs.renameSync(to + TMP_SUFFIX, to));
}

/** Deletes root/rel, then the folders it leaves empty. */
export function dropFile(root, rel) {
  withRetry(() => fs.rmSync(path.join(root, rel), { force: true }));
  for (let d = path.dirname(rel); d !== "." && d !== ".playdreams"; d = path.dirname(d))
    try {
      fs.rmdirSync(path.join(root, d));
    } catch {
      return; // not empty
    }
}

export function writeJournal(root, journal) {
  const p = path.join(root, JOURNAL);
  fs.writeFileSync(p + TMP_SUFFIX, `${JSON.stringify(journal, null, 2)}\n`);
  withRetry(() => fs.renameSync(p + TMP_SUFFIX, p));
}

// The after-steps write their stamp once more when the update is in place: no change of the user's.
const STAMP = ".playdreams/var/state/post-steps.json";

// Every path back to its state before the update. One that changed since then is left alone and named.
function putBack(root, journal, state) {
  const kept = [];
  const failed = [];
  for (const { path: rel, before, after } of [...journal.changes].reverse()) {
    try {
      fs.rmSync(path.join(root, rel) + TMP_SUFFIX, { force: true });
      const now = stateOf(root, rel);
      if (now === before) continue;
      if (now !== after && rel !== STAMP) kept.push(rel);
      else if (before === null) dropFile(root, rel);
      else placeFile(path.join(root, UNDO_DIR, "files", rel), root, rel);
    } catch (e) {
      failed.push(`${rel} (${e.code ?? e.message})`);
    }
  }
  if (!failed.length) writeJournal(root, { ...journal, state });
  const { from, to } = journal;
  return { done: !failed.length, kept, failed, from, to };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/** Is an update writing right now? */
export const isWriting = (journal) =>
  journal?.state === "writing" && journal.pid !== process.pid && alive(journal.pid);

/** Restore after a cut-off update. null = nothing to restore. */
export function recover(root) {
  const journal = readJournal(root);
  if (journal?.state !== "writing" || isWriting(journal)) return null;
  return putBack(root, journal, "restored");
}

/** Undo the last finished update. null = there is none. */
export function undo(root) {
  const journal = readJournal(root);
  return journal?.state === "done" ? putBack(root, journal, "undone") : null;
}

const TMP = ".playdreams/var/tmp";
const LOCK = ".playdreams/var/tool-currency/update.lock";

/** Removes a trial copy. The packages in it are a link, so the link goes first, on its own. */
export function removeTrial(dir) {
  const link = path.join(dir, ".playdreams/scripts/node_modules");
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Trial copies and release copies that a killed update left in the scratch folder. */
export function sweep(root) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(root, TMP)).filter((n) => n.startsWith("pd-update-"));
    if (names.length && alive(JSON.parse(fs.readFileSync(path.join(root, LOCK), "utf8")).pid))
      return;
  } catch {
    /* no scratch folder, or no lock */
  }
  for (const n of names) {
    const dir = path.join(root, TMP, n);
    const pid = /^pd-update-try-(\d+)-/.exec(n)?.[1];
    try {
      // A preview takes no lock: its copy names its process, the release copy beside it is young.
      if (pid ? alive(Number(pid)) : Date.now() - fs.statSync(dir).mtimeMs < 3600_000) continue;
      removeTrial(dir);
    } catch {
      /* still in use: the next start tries again */
    }
  }
}

export function resultLines(r, what) {
  if (!r) return [];
  const lines = [
    r.done
      ? `[update] ${what}: the project is back on harness ${r.from ?? "?"}. Close Codex and start it here again.`
      : `[update] ${what} is NOT finished. These files could not be written: ${r.failed.join(", ")}. Close the programs that use them, then run: node .playdreams/hooks/update-recover.mjs`,
  ];
  if (r.kept.length)
    lines.push(`[update] Left as they are, because they changed since: ${r.kept.join(", ")}`);
  return lines;
}

// Real paths, like scripts/entrypoint.mjs, which may be the wrong version here.
const real = (p) => {
  try {
    return fs.realpathSync.native(p).toLowerCase();
  } catch {
    return null;
  }
};
// At a session's start: Codex drops plain text that begins with `[`.
const tell = (additionalContext) =>
  console.log(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }),
  );
const entry = process.argv[1];
const self = real(fileURLToPath(import.meta.url));
if (entry && self !== null && real(entry) === self) {
  const root = path.resolve(path.dirname(path.resolve(entry)), "../..");
  try {
    if (process.argv.includes("--undo")) {
      const r = recover(root) ?? undo(root);
      sweep(root);
      const none = "[update] There is no harness update to undo.";
      console.log(r ? resultLines(r, "Undo").join("\n") : none);
      process.exitCode = r?.failed.length ? 1 : 0;
    } else {
      const lines = resultLines(recover(root), "An update was cut off, so it was taken back");
      if (lines.length) tell(lines.join("\n"));
      sweep(root);
    }
  } catch (e) {
    const text = `[update] The files of the last update could not be checked: ${e.message}`;
    if (process.argv.includes("--undo")) console.log(text);
    else tell(text);
  }
}
