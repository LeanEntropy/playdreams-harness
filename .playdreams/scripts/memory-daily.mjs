// THE DAILY LOG WRITE. One function every writer of `.playdreams/var/memory/YYYY-MM-DD.md` goes
// through, so "the hand-written region survives" is a property of the WRITE and not of one
// caller remembering to preserve it.
//
// The bug this closes: precompact-save had two write paths, and only the successful-transcript
// one read the existing file first. The no-transcript path composed a fresh minimal record and
// wrote it over the top — so the single case where a human's notes were most likely to be the
// only content in the file was the case that erased them.
//
// The file is two regions: everything ABOVE the auto marker is the human's, kept byte for byte;
// the auto marker and everything below it is this session's snapshot, replaced whole each
// compaction (multi-compaction days must not snowball the file SessionStart re-injects).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { markdownUnits } from "./lib/memory-units.mjs";
import { boundedWrite, MEMORY_BUDGET_CHARS, overflowPathFor } from "./memory-write.mjs";
import { datedMemory } from "./paths.mjs";

export const AUTO_MARK =
  "<!-- precompact:auto — latest compaction snapshot; replaced each compaction -->";

/** The manual region of an existing daily log: everything above the marker, plus its separator. */
export function manualHead(current) {
  const cur = String(current ?? "");
  const i = cur.indexOf(AUTO_MARK);
  const head = (i >= 0 ? cur.slice(0, i) : cur).trimEnd();
  return head ? `${head}\n\n` : "";
}

/**
 * Write `autoBody` as the auto region of `<root>/.playdreams/var/memory/<date>.md`, preserving
 * the manual region above the marker byte for byte and PINNING it against the write budget.
 *
 * `splitEntries` is the unit splitter the caller wants for the auto region (precompact passes
 * `anchorUnits`, which re-ranks the anchor block); it is called as `(content, { pinBefore })`.
 */
export function writeDaily(root, date, autoBody, { splitEntries = markdownUnits, ...opts } = {}) {
  const rel = datedMemory(date);
  const path = join(root, rel);
  const head = existsSync(path) ? manualHead(readFileSync(path, "utf-8")) : "";
  const pinBefore = head.length + AUTO_MARK.length;
  return boundedWrite({
    path,
    content: `${head}${AUTO_MARK}\n\n${autoBody}`,
    budgetChars: MEMORY_BUDGET_CHARS,
    label: rel,
    overflowPath: join(root, overflowPathFor(rel)),
    splitEntries: (c) => splitEntries(c, { pinBefore }),
    ...opts,
  });
}

/**
 * Append bullet lines to the AUTO region of a daily log, keeping the manual region pinned and the
 * existing auto region intact (the next compaction replaces the auto region as usual). Used by the
 * overflow prune to leave its audit line where the next session looks.
 */
export function appendAutoLines(root, date, lines, opts = {}) {
  const path = join(root, datedMemory(date));
  const cur = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const i = cur.indexOf(AUTO_MARK);
  const auto = i >= 0 ? cur.slice(i + AUTO_MARK.length).trim() : "";
  const add = lines.map((l) => `- ${l}`).join("\n");
  return writeDaily(root, date, `${auto ? `${auto}\n` : ""}${add}\n`, opts);
}
