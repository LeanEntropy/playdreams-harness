// engine-switch's two report-heavy steps, split out to keep engine-switch.mjs under the file cap:
// restoring the stock seeds a track replaced (leaving web), and rendering install()'s report.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hashContent } from "../install-into.mjs";
import { readTrack, stockClaudeMd, TRACK_CLAUDE_MARKER, trackSource } from "./engine-track.mjs";

/**
 * Leaving a track: restore the stock bytes of every track seed still holding an untouched track
 * copy (the project's own old track source or the incoming one). → { lines, restored }.
 */
export function restoreStockSeeds({ fsLike = nodeFs, root, sourceRoot, oldEngine, dryRun }) {
  const lines = [];
  const restored = new Set();
  const oldTrack = readTrack(fsLike, root, oldEngine);
  const srcTrack = readTrack(fsLike, sourceRoot, oldEngine) ?? oldTrack;
  const P = (rel) => nodePath.join(root, rel);
  const write = (rel, text) => {
    if (dryRun) return;
    fsLike.mkdirSync(nodePath.dirname(P(rel)), { recursive: true });
    fsLike.writeFileSync(P(rel), text);
  };
  const verb = dryRun ? "would restore" : "restored";
  const hash = hashContent;
  for (const rel of Object.keys(oldTrack?.seeds ?? {})) {
    if (!fsLike.existsSync(P(rel))) continue;
    const cur = String(fsLike.readFileSync(P(rel), "utf8"));
    const stock = String(fsLike.readFileSync(nodePath.join(sourceRoot, rel), "utf8"));
    if (rel === "CLAUDE.md") {
      if (!cur.includes(TRACK_CLAUDE_MARKER)) continue;
      const next = stockClaudeMd(cur, stock);
      if (next === null) {
        write("CLAUDE.md.harness-new", stock);
        lines.push("[switch] wrote CLAUDE.md.harness-new (unrecognised CLAUDE.md — merge by hand)");
      } else {
        write(rel, next);
        restored.add(rel);
        lines.push(`[switch] ${verb} CLAUDE.md (stock doctrine part; game region kept)`);
      }
      continue;
    }
    if (hash(cur) === hash(stock)) continue;
    const trackCopies = new Set();
    for (const [base, track] of [
      [root, oldTrack],
      [sourceRoot, srcTrack],
    ]) {
      try {
        const t = trackSource(fsLike, base, oldEngine, track, rel);
        if (t !== null) trackCopies.add(hash(t));
      } catch {
        /* that side lacks the track file — nothing to compare */
      }
    }
    if (trackCopies.has(hash(cur))) {
      write(rel, stock);
      restored.add(rel);
      lines.push(`[switch] ${verb} ${rel} (stock; was the untouched ${oldEngine} track copy)`);
    } else
      lines.push(
        `[switch] kept ${rel} (customized ${oldEngine} track copy — see the installer lines)`,
      );
  }
  return { lines, restored };
}

// A dry run never restored anything, so the installer classified those seeds as customized: drop
// that noise for the paths the real run restores first.
export function installLines(report, inst, dryRun, restored = new Set()) {
  const lines = [];
  const notRestored = (p) => !(dryRun && restored.has(p));
  const n = (a) => (Array.isArray(a) ? a.length : 0);
  lines.push(
    `[switch] installed: ${n(report.copied)} written, ${report.engineForeignSkipped ?? 0} withheld (other engines)`,
  );
  if (n(report.engineForeignRemoved))
    lines.push(
      `[switch] ${dryRun ? "would remove" : "removed"} ${report.engineForeignRemoved.length} stock file(s) only the old engine used`,
    );
  for (const p of report.engineForeignKept ?? [])
    lines.push(
      `[switch] kept ${p} (customized; only another engine uses it — delete it by hand if unused)`,
    );
  for (const p of report.removed ?? [])
    lines.push(`[switch] removed ${p} (not shipped on this engine)`);
  for (const p of report.retiredKept ?? [])
    lines.push(`[switch] kept ${p} (customized; not shipped on this engine)`);
  for (const p of [...(report.customized ?? []), ...(report.customizedManaged ?? [])].filter(
    notRestored,
  ))
    lines.push(`[switch] kept ${p} (customized) — new version beside it as ${p}.harness-new`);
  if (
    report.settingsHooks &&
    inst.renderSettingsHooksReport &&
    notRestored(".claude/settings.json")
  )
    lines.push(...inst.renderSettingsHooksReport(report.settingsHooks, "[switch]"));
  return lines;
}
