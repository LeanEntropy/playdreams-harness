// engine-switch's report-heavy steps, split out to keep engine-switch.mjs under the file cap:
// restoring the stock seeds a track replaced (leaving web), rendering install()'s report, and the
// steps after the copy (tool servers, skills).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hashContent, resolveDest } from "../install-into.mjs";
import { readTrack, trackSource } from "./engine-track.mjs";
import { execFileSync } from "./env-child.mjs";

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
  for (const seed of Object.keys(oldTrack?.seeds ?? {})) {
    const rel = resolveDest(seed, ".");
    if (!fsLike.existsSync(P(rel))) continue;
    const cur = String(fsLike.readFileSync(P(rel), "utf8"));
    const stock = String(fsLike.readFileSync(nodePath.join(sourceRoot, seed), "utf8"));
    if (hash(cur) === hash(stock)) continue;
    const trackCopies = new Set();
    for (const [base, track] of [
      [root, oldTrack],
      [sourceRoot, srcTrack],
    ]) {
      try {
        const t = trackSource(fsLike, base, oldEngine, track, seed);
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
export function installLines(report, dryRun, restored = new Set()) {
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
  return lines;
}

/** The steps after the new engine's files are in place. → the lines to print. */
export function finishSwitch({ root, engine, dryRun, project }) {
  const lines = [];
  const script = (name, ...args) =>
    execFileSync(
      process.execPath,
      [nodePath.join(root, ".playdreams/scripts", `${name}.mjs`), ...args],
      {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        harnessChild: true,
      },
    );
  const servers = ".codex/config.toml";
  if (dryRun) lines.push(`[switch] would write ${servers} (composed for ${engine})`);
  else {
    try {
      const said = script("mcp-build").split(/\r?\n/);
      lines.push(
        ...said.filter((l) => l.includes('"unity"')).map((l) => l.replace("[mcp]", "[switch]")),
        `[switch] wrote ${servers} (composed for ${engine})`,
      );
    } catch (e) {
      lines.push(
        `[switch] ${servers} NOT recomposed (${e.message}) — fix that, then run node .playdreams/scripts/mcp-build.mjs`,
      );
    }
  }
  if (dryRun) return lines;
  if (project) {
    try {
      script("projection-build", "--prune");
      lines.push("[switch] made the skills in .agents/ (projection-build --prune)");
    } catch {
      lines.push(
        "[switch] the skills were not made — run node .playdreams/scripts/projection-build.mjs --prune",
      );
    }
  }
  lines.push(
    "[switch] done — close Codex and start it here again to load the new tools and skills.",
  );
  return lines;
}
