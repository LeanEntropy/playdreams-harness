// Stop hook: enforce "the generated layer stays in sync with the canonical
// sources" — previously a prose-only rule + a manual check. Calls `checkDrift`
// IN-PROCESS; if .claude/ has DRIFTED from the canonical
// .playdreams/{skills,contexts,personas}+engines, it blocks the turn with the
// one-command fix. Pairs with reconcile-detect + verify-feature-gate on the
// Stop array; all run.
//
// It no longer spawns `projection-build.mjs --check` and re-parses its stdout.
// That indirection is what made this gate fail OPEN on anything it could not
// textually recognise — see the note above `driftLines` below. Only a genuine
// crash still fails open, at the outer catch, so a hook fault cannot wedge the
// session; an unreadable subprocess is no longer a way to pass.

import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { checkDrift } from "../scripts/projection-build.mjs";
import {
  analysedRoot,
  checkCoherence,
  hookRootOf,
  incoherenceDiagnostic,
  standDownNote,
} from "./hook-coherence.mjs";

// How many drift entries a block reason carries before it stops being readable.
const MAX_EVIDENCE = 5;

// `driftDecision`, `CHECK_SCRIPT` and `DRIFT_RE` USED TO LIVE HERE AND ARE DELIBERATELY GONE.
// The entrypoint below used to `spawnSync` `projection-build.mjs --check` and then RE-PARSE its
// stdout with a regex to decide whether the nonzero exit meant drift. That re-parse was lossy and
// it failed OPEN twice over: a spawn failure returned `block:false` ("could not run; skipping"),
// and any nonzero exit whose text did not match the regex returned `block:false` ("errored;
// skipping"). So the one gate whose job is to notice a stale generated layer would wave a turn
// through whenever it could not read its own subprocess's mind.
//
// It now calls `checkDrift(root)` in-process, exactly as stop-dispatch.mjs does, and consumes the
// STRUCTURED array it returns. There is no text to misread, so neither fail-open branch has
// anywhere to exist. That is the whole fix: the vacuity was in the re-parse, not in the entrypoint.

// The `differs:/missing:/stale:` lines out of a `--check` run's combined output. Retained for
// callers that still have raw text rather than a structured result; `checkDrift` returns these
// lines directly, so the entrypoint below no longer needs it.
export function driftLines(output = "") {
  return String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(differs|missing|stale):/.test(l));
}

// The Stop-hook block message (Claude Code reads {decision:"block", reason}).
//
// EVIDENCE-BEARING. The pre-fix version took no arguments and returned a fixed string, so a block
// named no file, no root and no version — which is exactly why the false-block incident was
// unfalsifiable from the transcript. Both arguments are optional: `blockPayload()` still returns
// the original generic reason, so no existing caller or test had to change.
export function blockPayload(diffs = [], { root = "", version = "" } = {}) {
  const where = root ? ` Root: ${root}${version ? ` (harness v${version})` : ""}.` : "";
  const list = Array.isArray(diffs) ? diffs : [];
  const shown = list.slice(0, MAX_EVIDENCE).join("; ");
  const more = list.length > MAX_EVIDENCE ? ` (+${list.length - MAX_EVIDENCE} more)` : "";
  const evidence = list.length ? ` Drift (${list.length}): ${shown}${more}.` : "";
  return {
    decision: "block",
    reason:
      "The generated layer (.claude/) is out of sync with the canonical sources " +
      `(.playdreams/{skills,contexts,personas} + engines/*).${where}${evidence} ` +
      "Run `node .playdreams/scripts/projection-build.mjs` " +
      "to regenerate it, then finish. Never hand-edit generated files — edit the canonical source and reproject.",
  };
}

// KEPT as an executable entrypoint even though stop-dispatch.mjs now runs this gate in-process:
// .claude/settings.json is SEED_IF_ABSENT, so a project that customized its settings keeps
// pre-consolidation wiring pointing straight at this file FOREVER and never receives the
// dispatcher. Deleting it would silently disable the gate for exactly those projects — so instead
// it carries the same loop guard and the same coherence precondition the dispatcher has.
if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson, logHookGateEvent } = await import("./hook-io.mjs");
    const payload = await readStdinJson();
    // Strict `=== true`: a malformed payload degrades to {}, and anything truthy-but-not-true must
    // not silently disarm the gate.
    const stopHookActive = payload?.stop_hook_active === true;
    const CWD = analysedRoot(payload);
    const coherence = checkCoherence({
      hookRoot: hookRootOf(import.meta.url),
      projectRoot: CWD,
    });
    if (!coherence.coherent) {
      process.stderr.write(incoherenceDiagnostic(coherence, "projection-drift"));
      await logHookGateEvent("projection-drift", "not-evaluated", {
        root: CWD,
        hookRoot: coherence.hookRoot,
        projectRoot: coherence.projectRoot,
        hookVersion: coherence.hookVersion ?? "",
        projectVersion: coherence.projectVersion ?? "",
      });
      process.exit(0);
    }
    // IN-PROCESS, STRUCTURED. A non-empty array is drift; an empty one is in-sync. Nothing is
    // parsed, so nothing can be misparsed into a pass.
    const diffs = checkDrift(CWD);
    if (diffs.length) {
      if (stopHookActive) {
        process.stderr.write(standDownNote("[projection-drift-gate]", "projection-drift"));
        await logHookGateEvent("projection-drift", "standdown", { root: CWD });
        process.exit(0);
      }
      await logHookGateEvent("projection-drift", "block", { root: CWD });
      process.stdout.write(
        JSON.stringify(
          blockPayload(diffs, {
            root: coherence.projectRoot,
            version: coherence.projectVersion ?? "",
          }),
        ),
      );
      process.exit(0); // the JSON carries the block; do not also hard-fail
    }
    process.stderr.write("[projection-drift-gate] ok: generated layer in sync\n");
    process.exit(0);
  } catch (err) {
    // Fail open — a hook crash must never trap the session.
    process.stderr.write(`[projection-drift-gate] skip (error): ${err?.message ?? err}\n`);
    process.exit(0);
  }
}
