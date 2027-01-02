#!/usr/bin/env node
// PreCompact Hook: saves the project's state to memory files before a long chat is shortened.
//
// It is MECHANICAL by design: a hook is an unattended subprocess with no session in it to reason with,
// and Codex keeps its conversations in a form of its own, which nothing here reads. So it saves the
// typed handoff (scripts/handoff-note.mjs): what git, the scope ledger and the records say, plus the
// session's own words. It does NOT call a model (no-model-calls.test.mjs): judgement belongs in a turn,
// written to the daily log above the pinned `<!-- precompact:auto -->` marker as the work happens.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { writeDaily } from "../scripts/memory-daily.mjs";
import { datedMemory, HANDOFF_NOTE, HARNESS_ROOT, MEMORY_DIR } from "../scripts/paths.mjs";
import { report, verdict } from "../scripts/verdict.mjs";
import { readStdinJson } from "./hook-io.mjs";

// NOT process.cwd(): the hook inherits the folder of whatever tool call preceded it, and the
// mkdirSync(recursive) in main() would then plant a stray `.playdreams/var/memory/` there.
const DEFAULT_ROOT = HARNESS_ROOT;
const TODAY = new Date().toISOString().slice(0, 10);

/** The note's lines, or [] with a message when it could not be written. */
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

export async function main({ root = DEFAULT_ROOT, trigger = "compaction" } = {}) {
  mkdirSync(join(root, MEMORY_DIR), { recursive: true });
  const lines = await saveHandoff(root, { trigger });
  const body = lines.length ? lines.join("\n") : "- (nothing recorded yet)";
  // Keeps the notes a person or the session wrote above the auto marker; replaces only what is below.
  const r = writeDaily(
    root,
    TODAY,
    `# Session Log ${TODAY}\n\n> The project's state, without the talk. Saved at ${new Date().toISOString()}\n\n## Handoff\n\n${body}\n`,
  );
  if (r.warning) console.log(r.warning);
  console.log(
    `[save] ${lines.length} handoff line(s) saved to ${HANDOFF_NOTE} and ${datedMemory(TODAY)}`,
  );
  return { trigger, handoff: lines, wrote: [HANDOFF_NOTE, datedMemory(TODAY)] };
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

// TWO ENTRY MODES. As a PreCompact hook its payload on stdin is read and dropped. As a MANUAL save
// (`--manual`, what the save-context skill runs) there is no stdin to read and awaiting one would hang
// on a terminal. `--root` lets the manual path run against a throwaway tree.
if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const manual = argv.includes("--manual");
  const root = argv.includes("--root") ? argv[argv.indexOf("--root") + 1] : DEFAULT_ROOT;
  (manual ? Promise.resolve() : readStdinJson())
    .then(async () => {
      await main({ root, trigger: manual ? "manual" : "compaction" });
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
