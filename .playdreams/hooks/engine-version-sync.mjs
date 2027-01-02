// SessionStart: compare the installed Godot with the version the GAME is on. It changes NOTHING in
// the project: a difference (major.minor) is said once per pair of versions, and the user decides
// (lib/engine-mismatch.mjs). A record that differs from the game's own files is said once too
// (lib/engine-record.mjs). Also: a GODOT_BIN that points nowhere, an untested engine, a GODOT_BIN disagreement, missing export
// templates. HARNESS_ENGINE_AUTORECONCILE=false turns the check off. Never blocks a session.

import { checkTargetTemplates, untestedEngineNotice } from "../scripts/engine-reconcile.mjs";
import {
  binProblem,
  detectBinDisagreement,
  resolveEngineVersionCached,
} from "../scripts/engine-version.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  firstSighting,
  godotMismatch,
  mismatchContext,
  mismatchText,
} from "../scripts/lib/engine-mismatch.mjs";
import { wrongRecord, wrongRecordContext, wrongRecordText } from "../scripts/lib/engine-record.mjs";
import { appendEvent } from "../scripts/telemetry.mjs";

/**
 * Pure core: all IO is injected, so the test never spawns Godot or writes the FS.
 * → { context (lines for the agent), screen (the message the user sees, or "") }.
 */
export function syncEngineVersion({
  resolve,
  disagree,
  mismatch,
  first,
  templates,
  untested = () => "",
  record = () => null,
  firstRecord = () => true,
  problem = () => null,
}) {
  const v = resolve();
  if (!v) {
    const p = problem(); // a GODOT_BIN that is set but wrong; none at all stays silent
    return p ? { context: `[engine] ${p}`, screen: p } : { context: "", screen: "" };
  }
  const lines = [];
  let screen = "";
  const m = mismatch(v.majorMinor);
  if (m && first(m)) {
    lines.push(mismatchContext(m));
    screen = mismatchText(m);
  }
  const w = m ? null : record(v.majorMinor);
  if (w && firstRecord(w)) {
    lines.push(wrongRecordContext(w));
    screen = wrongRecordText(w);
  }
  const u = m ? "" : untested(v.majorMinor);
  if (u) lines.push(u);
  const d = disagree();
  if (d.disagree)
    lines.push(
      `[engine] note: .env GODOT_BIN (${d.envBin}) is in effect — a differing OS env GODOT_BIN (${d.osBin}) is ignored (local .env wins for both scripts and the MCP).`,
    );
  // With another version installed, its templates are not the ones this game needs.
  const t = m ? { ok: true } : templates(v.full);
  if (!t.ok)
    lines.push(
      `[engine] export templates for ${t.expected} NOT found under ${t.dir ?? "(unresolved)"} — install them (Editor → Manage Export Templates) or run $upgrade-engine. Exports will fail until then.`,
    );
  return { context: lines.join("\n"), screen };
}

// The live deps, ONE definition for both SessionStart entry points (this hook's main and
// session-dispatch.mjs step 3), so the two can never drift apart.
export function liveSyncDeps(root) {
  return {
    resolve: () => resolveEngineVersionCached({ root }),
    disagree: () => detectBinDisagreement({ root }),
    mismatch: (mm) => godotMismatch({ root, installed: mm }),
    first: (m) => firstSighting({ root, mismatch: m }),
    record: (mm) => wrongRecord({ root, installed: mm }),
    firstRecord: (w) => firstSighting({ root, key: `godot-record@${w.record}->${w.game}` }),
    problem: () => binProblem({ root, onlyWhenSet: true }),
    templates: (full) => checkTargetTemplates({ full }),
    untested: (mm) =>
      untestedEngineNotice({
        root,
        version: mm,
        emit: (data) => appendEvent("engine-version", data, { root }),
      }),
  };
}

if (isEntrypoint(import.meta.url)) {
  if (/^(0|false|no|off)$/i.test(process.env.HARNESS_ENGINE_AUTORECONCILE ?? "")) process.exit(0);
  try {
    const root = process.env.HARNESS_PROJECT_DIR || process.cwd();
    const { context } = syncEngineVersion(liveSyncDeps(root));
    if (context) console.log(context);
  } catch (e) {
    // Never block a session on the version check — but never hide the failure either.
    console.log(`[engine] version check FAILED: ${e?.message ?? e}`);
  }
  process.exit(0);
}
