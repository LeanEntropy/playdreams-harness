#!/usr/bin/env node
// Switch THIS project onto an engine's track, in place:  node .playdreams/scripts/engine-track.mjs web
// [--dry-run] [--no-project]. Used by engine-switch.mjs (`/select-engine`, `/new-game` web hand-off,
// `/promote`), the install-into CLI for `--engine web`, and the migration of an older web project. It is how the web
// track's composition reaches a project the installer cannot reseed (settings.json, .mcp.json and
// CLAUDE.md are seeds — never overwritten by an update):
//   - config.json: engine (+ engineVersions[engine] when the engine changes, lib/engine-version.mjs)
//   - .mcp.json: recomposed for the engine (web: pd-game-design-knowledge + context7)
//   - .claude/settings.json: an untouched stock copy is replaced by the track's; a customized one
//     keeps the user's keys and hooks while every harness hook the track does not wire is removed
//   - CLAUDE.md: the game region is kept, the doctrine import replaced by the track's slim part
//     (unrecognisable shape -> written beside it as CLAUDE.md.harness-new); AGENTS.md seeded if absent
//   - .claude/commands: a stock command the track does not ship is removed (customized: kept, named);
//     the track's own adopt commands replace stock copies
//   - .claude/ reprojected (projection-build --prune), unless --no-project
// An engine with no track.json (godot, unity) is left alone: /select-engine handles those as before.
// Zero deps; no shell.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { hashContent, SEED_HASHES_PATH, STOCK_HASHES_PATH } from "./install-into.mjs";
import { readTrack, slimClaudeMd, trackSeedRel, trackSource } from "./lib/engine-track.mjs";
import { withEngineVersion } from "./lib/engine-version.mjs";
import { resolveWriteVersion } from "./lib/engine-version-detect.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { shipsCommand } from "./lib/listed-commands.mjs";
import { repoRoot } from "./paths.mjs";
import { mergeSettingsHooksFile, renderSettingsHooksReport } from "./settings-hooks-merge.mjs";

const readJson = (fsLike, p, fallback) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
};

/** Apply `engine`'s track to the project at `root`. Returns the lines to print. */
export function applyTrack({ fsLike = nodeFs, root, engine, dryRun = false }) {
  const track = readTrack(fsLike, root, engine);
  if (!track) return { applied: false, lines: [`[track] ${engine}: no track — nothing to apply`] };
  const P = (rel) => nodePath.join(root, rel);
  const lines = [];
  const write = (rel, text, what) => {
    if (!dryRun) {
      fsLike.mkdirSync(nodePath.dirname(P(rel)), { recursive: true });
      fsLike.writeFileSync(P(rel), text);
    }
    lines.push(`[track] ${dryRun ? "would write" : "wrote"} ${rel}${what ? ` (${what})` : ""}`);
  };
  const seedHashes = readJson(fsLike, P(SEED_HASHES_PATH), {});
  const stockHashes = readJson(fsLike, P(STOCK_HASHES_PATH), {});
  const isStock = (rel, text) =>
    [...(seedHashes[rel] ?? []), ...(stockHashes[rel] ?? [])].includes(hashContent(text));

  // config.json
  const cfg = readJson(fsLike, P(".playdreams/config.json"), {});
  if (cfg.engine !== engine) {
    // The version lives under its engine: this engine's own valid entry, else derived from what is
    // installed, else unset (there is no default).
    const gameRoot = resolveGameRoot(root);
    const { version, line } = resolveWriteVersion({ root, engine, cfg, gameRoot, fsLike });
    const next = { ...withEngineVersion(cfg, engine, version, { root, fsLike }), engine };
    write(".playdreams/config.json", `${JSON.stringify(next, null, 2)}\n`, `engine ${engine}`);
    if (line) lines.push(line.replace("[engine-version]", "[track]"));
  }

  write(".mcp.json", trackSource(fsLike, root, engine, track, ".mcp.json"), "composed");

  // .claude/settings.json
  const settingsRel = ".claude/settings.json";
  const settingsNew = trackSource(fsLike, root, engine, track, settingsRel);
  const cur = fsLike.existsSync(P(settingsRel))
    ? fsLike.readFileSync(P(settingsRel), "utf8")
    : null;
  if (cur === null || isStock(settingsRel, cur)) write(settingsRel, settingsNew, "track settings");
  else {
    const r = mergeSettingsHooksFile({
      fsLike,
      sourceRoot: root,
      targetPath: P(settingsRel),
      dryRun,
      engine,
    });
    lines.push(...renderSettingsHooksReport(r, "[track]"));
  }

  // CLAUDE.md / AGENTS.md (project-owned: the game region is never touched)
  const tplMd = trackSource(fsLike, root, engine, track, "CLAUDE.md");
  const curMd = fsLike.existsSync(P("CLAUDE.md"))
    ? fsLike.readFileSync(P("CLAUDE.md"), "utf8")
    : null;
  const slim = curMd === null ? tplMd : slimClaudeMd(curMd, tplMd);
  if (slim === null)
    write("CLAUDE.md.harness-new", tplMd, "unrecognised CLAUDE.md — merge by hand");
  else if (slim !== curMd) write("CLAUDE.md", slim, "game region kept");
  if (!fsLike.existsSync(P("AGENTS.md")))
    write("AGENTS.md", trackSource(fsLike, root, engine, track, "AGENTS.md"));

  // .claude/commands
  const cmdDir = P(".claude/commands");
  const present = fsLike.existsSync(cmdDir) ? fsLike.readdirSync(cmdDir) : [];
  for (const name of present) {
    const rel = `.claude/commands/${name}`;
    const text = fsLike.readFileSync(P(rel), "utf8");
    if (!shipsCommand(rel, { track, config: cfg, targetRoot: root, fsLike })) {
      if (!isStock(rel, text))
        lines.push(`[track] kept ${rel} (customized; not on the ${engine} track)`);
      else {
        if (!dryRun) fsLike.rmSync(P(rel), { force: true });
        lines.push(`[track] ${dryRun ? "would remove" : "removed"} ${rel}`);
      }
    } else if (trackSeedRel(track, engine, rel) && isStock(rel, text)) {
      const next = trackSource(fsLike, root, engine, track, rel);
      if (next !== text) write(rel, next, `${engine} version`);
    }
  }
  return { applied: true, lines };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const engine = argv.find((a) => !a.startsWith("--"));
  if (!engine) {
    console.error("usage: engine-track.mjs <engine> [--dry-run] [--no-project]");
    process.exit(2);
  }
  const root = repoRoot(import.meta.url);
  const dryRun = argv.includes("--dry-run");
  const { applied, lines } = applyTrack({ root, engine, dryRun });
  for (const l of lines) console.log(l);
  if (applied && !dryRun && !argv.includes("--no-project")) {
    execFileSync(
      process.execPath,
      [nodePath.join(root, ".playdreams/scripts/projection-build.mjs"), "--prune"],
      { stdio: "inherit" },
    );
  }
  if (applied && !dryRun)
    console.log("[track] done — restart Claude Code to load the new settings and MCP.");
}
