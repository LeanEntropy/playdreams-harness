#!/usr/bin/env node
// PreCompact Hook: saves session state to memory files before context compaction.
//
// ONE path, and it is MECHANICAL by design: the typed handoff, the user's requests,
// the identifier-bearing tool calls and the anchor index. A hook is an unattended subprocess — there
// is no session in it to reason with, so extraction is all it can honestly do.
//
// It does NOT call a model, and nothing here should be "improved" into one. Claude Code IS the
// model: judgement belongs in a turn — the session running `/save-context`, or writing decisions and
// dead ends to the daily log above the pinned `<!-- precompact:auto -->` marker as the work happens.
// A record written there needs no summarising at compaction, because it already exists.
// (There used to be a second path that POSTed to api.anthropic.com when ANTHROPIC_API_KEY was set.
// Inside Claude Code that key does not exist and should not; where it DID exist the hook billed a
// silent model call on every compaction. Deleted, and guarded by no-model-calls.test.mjs.)

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { writeDaily } from "../scripts/memory-daily.mjs";
import { boundedWrite, MEMORY_BUDGET_CHARS, overflowPathFor } from "../scripts/memory-write.mjs";
import { datedMemory, HARNESS_ROOT, MEMORY_DIR, SESSION_NOTES } from "../scripts/paths.mjs";
import { report, verdict } from "../scripts/verdict.mjs";
import { readStdinJson } from "./hook-io.mjs";
import {
  buildSummary,
  formatDatedLog,
  formatHandoffSection,
  formatSessionNotes,
  memoryUnits,
} from "./summary-extractive.mjs";
import { formatSaveReport } from "./summary-provenance.mjs";
import { anchorSection } from "./transcript-anchors.mjs";
import { readTranscriptMessages } from "./transcript-extract.mjs";
import { findLatestTranscript, matchProjectDirs, sanitizedDirName } from "./transcript-locate.mjs";

// Re-exported: transcript location moved to its own module, but these are the names the tests and
// any other caller already import from here.
export { findLatestTranscript, matchProjectDirs, sanitizedDirName };

// The project this hook writes memory for. NOT process.cwd(): a PreCompact hook inherits the
// cwd of whatever tool call preceded it, and the two mkdirSync(recursive) calls in main() would
// then plant a stray `.playdreams/var/memory/` tree in that subdirectory. It also has to be the
// dir Claude Code registered the session under, since findLatestTranscript derives the
// ~/.claude/projects/<normalized> folder name from it — a subdirectory finds no transcript and
// silently degrades to the empty-state write. See paths.mjs HARNESS_ROOT.
const DEFAULT_ROOT = HARNESS_ROOT;
const TODAY = new Date().toISOString().slice(0, 10);
const NOW = () => new Date().toISOString();

// WHICH transcript. Claude Code hands a PreCompact hook a JSON payload on stdin carrying
// `transcript_path` — the session BEING compacted. This hook used to ignore stdin entirely and
// take the newest `*.jsonl` by mtime, so with two concurrent sessions on the same project it
// saved the OTHER session's transcript into this session's memory. stdin is authoritative; the
// mtime scan survives only as the fallback for a runtime that passes no path.
export function resolveTranscriptPath(hookInput, root) {
  const declared = hookInput?.transcript_path;
  if (typeof declared === "string" && declared && existsSync(declared)) {
    return { path: declared, source: "stdin" };
  }
  const found = findLatestTranscript(root);
  return found ? { path: found, source: "mtime-scan" } : null;
}

// EVERY memory write this hook makes goes through the bounded primitive — a budget a direct
// writeFileSync can sidestep is not a budget. Over budget the write still LANDS: the oldest
// low-priority bullets are dropped to fit, the full record goes to the overflow file, and the
// warning is printed here (and again by SessionStart, for as long as that overflow file exists).
function save(root, rel, content, opts = {}) {
  const r = boundedWrite({
    path: join(root, rel),
    content,
    budgetChars: MEMORY_BUDGET_CHARS,
    label: rel,
    overflowPath: join(root, overflowPathFor(rel)),
    ...opts,
  });
  if (r.warning) console.log(r.warning);
  return r;
}

// The daily log is written by ONE function on every path (scripts/memory-daily.mjs): it reads
// the existing file, keeps the human's region above the auto marker byte for byte, and replaces
// only the auto region. The no-transcript path used to compose a fresh minimal record and write
// it straight over the top — erasing hand-written notes in exactly the case where they were most
// likely to be the only content the file had.
// The typed "where you left off" note (scripts/handoff-note.mjs): derived from the same messages,
// file reads only. Loaded defensively and fail-open — the handoff must never cost the save.
// Returns the note's own capped `- field: value` lines, which the session notes and the daily log
// carry as their Handoff section ([] when the note could not be written).
async function saveHandoff(root, args) {
  try {
    const { formatHandoff, writeHandoff } = await import("../scripts/handoff-note.mjs");
    // The game fields (launch, lastVerified, spend, knownIssue) from their records; fail-open.
    const game = await import("../scripts/lib/handoff-game.mjs")
      .then((m) => m.deriveGameFields(root))
      .catch(() => ({}));
    return formatHandoff(writeHandoff(root, { ...args, game }))
      .split("\n")
      .slice(1)
      .filter(Boolean);
  } catch (err) {
    console.log(`[handoff] not written: ${err.message}`);
    return [];
  }
}

function saveDaily(root, autoBody, opts = {}) {
  const r = writeDaily(root, TODAY, autoBody, opts);
  if (r.warning) console.log(r.warning);
  return r;
}

export async function main({ root = DEFAULT_ROOT, hookInput = null, trigger = "compaction" } = {}) {
  mkdirSync(join(root, MEMORY_DIR), { recursive: true });
  mkdirSync(join(root, dirname(SESSION_NOTES)), { recursive: true });

  const transcript = resolveTranscriptPath(hookInput, root);
  if (!transcript) {
    const handoff = await saveHandoff(root, { trigger });
    saveDaily(
      root,
      `# Session Log ${TODAY}\n\n> No transcript found. Minimal state saved at ${NOW()}\n\n` +
        formatHandoffSection(handoff),
    );
    console.log(
      `Pre-compaction save complete (no transcript found). State written to ${datedMemory(TODAY)}`,
    );
    return { trigger, transcript: null, wrote: [datedMemory(TODAY)] };
  }

  const messages = readTranscriptMessages(transcript.path);
  const prov = { trigger };
  const summary = buildSummary(messages);
  // The typed handoff first: both files carry its lines as their Handoff section.
  const handoff = await saveHandoff(root, { messages, transcriptPath: transcript.path, trigger });
  let datedLog = formatDatedLog(summary, prov, TODAY, handoff);
  let sessionNotes = formatSessionNotes(prov, handoff);

  // The mechanical anchor index. Regex extraction over the typed events — the highest fact density
  // per char in the file, which is why the write budget drops it last.
  const anchors = anchorSection(messages);
  if (anchors) {
    datedLog = `${datedLog.trimEnd()}\n\n${anchors}`;
    sessionNotes = `${sessionNotes.trimEnd()}\n\n${anchors}`;
  }

  // Bounded growth: keep any manual notes (content before the auto marker), REPLACE the auto
  // section each compaction — multi-compaction days no longer snowball the file that SessionStart
  // re-injects whole. The manual region is PINNED: the budget may drop auto bullets, never a line
  // a human wrote. memoryUnits pins the handoff and re-ranks the anchor block so it is dropped last.
  saveDaily(root, datedLog, { splitEntries: memoryUnits });
  save(root, SESSION_NOTES, sessionNotes, { splitEntries: memoryUnits });
  // WHAT was preserved, not just that something was. A save whose value is invisible is one the
  // user cannot judge — and on a manual run this report IS the deliverable.
  const report = {
    trigger,
    transcript,
    prov,
    messages: messages.length,
    users: messages.filter((m) => m.role === "user").length,
    summary,
    handoff,
    anchors,
    files: [datedMemory(TODAY), SESSION_NOTES].map((rel) => ({ rel, chars: fileChars(root, rel) })),
  };
  console.log(formatSaveReport(report));
  console.log(
    `Pre-compaction save complete (transcript via ${transcript.source}: ${transcript.path}). ` +
      `State written to ${datedMemory(TODAY)} and ${SESSION_NOTES}`,
  );
  return report;
}

function fileChars(root, rel) {
  try {
    return readFileSync(join(root, rel), "utf8").length;
  } catch {
    return 0;
  }
}

// /save-context also prunes overflow already safe in git (owner decision 2026-09-24). Manual runs
// only: the PreCompact hook never spawns git and never deletes. Returns whether the prune did what
// was asked, so /save-context exits non-zero instead of reporting a save whose prune failed.
// The exit code comes from verdict.mjs (verdict-contract.test.mjs); no overflow file is no verdict.
export async function pruneAfterSave(root) {
  const unit = "overflow file(s)";
  try {
    const { formatPruneReport, pruneOverflow } = await import("../scripts/lib/overflow-prune.mjs");
    const r = pruneOverflow(root);
    for (const l of formatPruneReport(r)) console.log(l);
    if (!r.checked) return { ok: true, code: 0 };
    const v = verdict({
      status: r.error ? "fail" : "pass",
      checked: r.checked,
      of: r.checked,
      unit,
      ...(r.error ? { reason: r.error } : {}),
    });
    return { ok: !r.error, code: report("precompact-save", v) };
  } catch (err) {
    console.log(`[memory] overflow prune FAILED: ${err.message}`);
    const v = verdict({ status: "fail", checked: 0, of: null, unit, reason: err.message });
    return { ok: false, code: report("precompact-save", v) };
  }
}

// Windows-safe entry guard, like every other hook here. It used to be absent, so merely
// IMPORTING this module ran main() and wrote to the tree — which is also why it had no test.
//
// TWO ENTRY MODES. As a PreCompact hook it reads its payload from stdin. As a MANUAL save
// (`--manual`, what /save-context runs) there is no stdin to read and awaiting one would hang on a
// terminal, so the flag skips the read entirely and the transcript comes from the mtime scan —
// or from `--transcript <path>`, which is what disambiguates a box running several agent sessions
// against the same project directory.
if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const manual = argv.includes("--manual");
  const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const declared = flag("--transcript");
  const override = declared ? { transcript_path: declared } : null;
  // `--root` exists so the manual path can be exercised end-to-end against a throwaway tree
  // instead of the operator's real memory files.
  const root = flag("--root") || DEFAULT_ROOT;
  // stdin is read ONLY on the hook path: main() is called directly by the tests, which have no
  // stdin to drain and must never block on one.
  (manual ? Promise.resolve(override) : readStdinJson())
    .then(async (hookInput) => {
      await main({ hookInput, root, trigger: manual ? "manual" : "compaction" });
      if (manual) {
        const pruned = await pruneAfterSave(root);
        if (!pruned.ok) process.exitCode = pruned.code;
      }
    })
    .catch((err) => {
      console.error("PreCompact hook error:", err.message);
      console.log(`Pre-compaction save failed. Agent should manually write to memory/${TODAY}.md`);
      // /save-context must not report a save that did not happen; the hook path stays non-blocking.
      if (manual) {
        const v = verdict({ status: "fail", reason: `save failed: ${err.message}` });
        process.exitCode = report("precompact-save", v);
      }
    });
}
