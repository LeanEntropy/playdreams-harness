// SessionStart: derive the active Godot version from the binary and reconcile every per-project pin,
// so a user upgrade is "edit .env GODOT_BIN + restart" and nothing else. Idempotent; only-on-drift;
// prints exactly what it changed. Honors HARNESS_ENGINE_AUTORECONCILE=false. Never blocks a session.

import {
  checkTargetTemplates,
  reconcileVersionStores,
  untestedEngineNotice,
} from "../scripts/engine-reconcile.mjs";
import { detectBinDisagreement, resolveEngineVersionCached } from "../scripts/engine-version.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { appendEvent } from "../scripts/telemetry.mjs";

// Pure core: all IO is injected, so the test never spawns Godot or writes the FS.
export function syncEngineVersion({
  resolve,
  disagree,
  reconcile,
  templates,
  untested = () => "",
}) {
  const v = resolve();
  if (!v) return ""; // no binary resolved → nothing to do (silent)
  const lines = [];
  let r;
  try {
    r = reconcile(v.majorMinor);
  } catch (e) {
    r = { changed: [], failed: `${e?.message ?? e} — no store changed` };
  }
  if (r.failed) {
    // Surfaced, never hidden: a store the reconcile could not read or write (all-or-none held).
    lines.push(`[engine] reconcile FAILED for binary ${v.majorMinor}: ${r.failed}`);
  } else if (r.refused) {
    lines.push(`[engine] binary ${v.majorMinor} (${v.bin}) — nothing reconciled: ${r.refused}`);
  } else if (r.older) {
    lines.push(
      `[engine] binary ${r.older.binary} is OLDER than the project (${r.older.project}): point GODOT_BIN at a ${r.older.project} build, or /upgrade-engine ${r.older.binary} --downgrade to downgrade deliberately`,
    );
  } else {
    if (r.changed.length)
      lines.push(`[engine] reconciled to ${v.majorMinor} (from ${v.bin}): ${r.changed.join(", ")}`);
    const u = untested(v.majorMinor);
    if (u) lines.push(u);
  }
  const d = disagree();
  if (d.disagree)
    lines.push(
      `[engine] note: .env GODOT_BIN (${d.envBin}) is in effect — a differing OS env GODOT_BIN (${d.osBin}) is ignored (local .env wins for both scripts and the MCP).`,
    );
  const t = templates(v.full);
  if (!t.ok)
    lines.push(
      `[engine] export templates for ${t.expected} NOT found under ${t.dir ?? "(unresolved)"} — install them (Editor → Manage Export Templates) or run /upgrade-engine. Exports will fail until then.`,
    );
  return lines.join("\n");
}

// The live deps, ONE definition for both SessionStart entry points (this hook's main and
// session-dispatch.mjs step 3), so the two can never drift apart.
export function liveSyncDeps(root) {
  return {
    resolve: () => resolveEngineVersionCached({ root }),
    disagree: () => detectBinDisagreement({ root }),
    reconcile: (mm) => reconcileVersionStores({ root, majorMinor: mm }),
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
    const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const out = syncEngineVersion(liveSyncDeps(root));
    if (out) console.log(out);
  } catch (e) {
    // Never block a session on version sync — but never hide the failure either.
    console.log(`[engine] version sync FAILED: ${e?.message ?? e}`);
  }
  process.exit(0);
}
