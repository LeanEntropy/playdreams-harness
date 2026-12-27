#!/usr/bin/env node
// Switch THIS project to another engine (installs its files, removes the old engine's) in ONE step.
// Usage, printing a report:
//   node .playdreams/scripts/engine-switch.mjs <godot|unity|web> [--source <harness checkout|git url>]
//     [--engine-version <v>] [--dry-run] [--no-tools] [--no-project] [--force]
// /select-engine and /promote share the updater's source selection, verification and staging.
// On an engine change, check cleanliness, restore stock seeds from the old track, install the
// new engine's files and rewrite .gitignore. Preserve customized copies and the game region.
// Same-engine refresh stays offline. Both paths update config, apply the track or recompose
// .mcp.json, then rebuild the projection and run the tools step.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { applyTrack as localApplyTrack } from "./engine-track.mjs";
import * as gameDirMod from "./game-dir.mjs";
import * as localInstallInto from "./install-into.mjs";
import { ENGINES } from "./lib/engine-files.mjs";
import { installLines, restoreStockSeeds } from "./lib/engine-switch-steps.mjs";
import { readTrack } from "./lib/engine-track.mjs";
import { invalidVersionMessage, isValidVersion, withEngineVersion } from "./lib/engine-version.mjs";
import { resolveWriteVersion } from "./lib/engine-version-detect.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { harnessCacheDir } from "./lib/harness-cache.mjs";
import { runToolsStep, toolFlags } from "./lib/install-tools-step.mjs";
import { dirtyPaths, isVolatile } from "./lib/update-clean-tree.mjs";
import { verifyAndStage } from "./lib/update-release.mjs";
import { repoRoot } from "./paths.mjs";
import * as update from "./update-harness.mjs";
import { report, verdict } from "./verdict.mjs";

const OLD_GODOT_MODULES = ".playdreams/mcp-servers/godot-game-engineering/node_modules";

const readJson = (fsLike, p) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const realGit = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A module from the fetched source when it loads, else this project's own (same reasoning as
// update-harness loadInstaller: run the NEW code, degrade to the old one, never brick).
async function fromSource(sourceRoot, rel, local, importFn) {
  try {
    return await (importFn ?? ((u) => import(u)))(
      pathToFileURL(nodePath.join(sourceRoot, rel)).href,
    );
  } catch {
    return local;
  }
}

/** Switch the project at `root` to `engine`. → { ok, lines } (lines are the report). */
export async function switchEngine(opts = {}) {
  return update.withUpdateStage(opts.root, (createStage) => runSwitch(opts, createStage));
}

async function runSwitch(opts, createStage) {
  const {
    fsLike = nodeFs,
    root,
    engine,
    sourceFlag = null,
    engineVersion = null,
    dryRun = false,
    noTools = false,
    project = true,
    force = false,
    gitRunner = realGit,
    cacheDir = harnessCacheDir(),
    importFn,
  } = opts;
  const lines = [];
  const J = (rel) => nodePath.join(root, rel);
  if (!ENGINES.includes(engine))
    return { ok: false, lines: [`[switch] unknown engine "${engine}" — use ${ENGINES.join("|")}`] };
  if (!fsLike.existsSync(J(".playdreams/template-manifest.json")))
    return {
      ok: false,
      lines: ["[switch] not a harness project (no .playdreams/template-manifest.json)"],
    };
  const cfg = readJson(fsLike, J(".playdreams/config.json")) ?? {};
  if (engineVersion && !isValidVersion(engine, engineVersion, { root, fsLike }))
    return { ok: false, lines: [invalidVersionMessage(engine, engineVersion, { root, fsLike })] };
  // Decided BEFORE any write: a below-floor stored entry refuses here, never mid-switch.
  let version, noVersion; // stored, else detected from what is installed, else null (never a default)
  try {
    const gameRoot = gameDirMod.resolveGameRoot(root);
    const at = { root, engine, cfg, explicit: engineVersion, gameRoot, fsLike, ...opts.probe };
    ({ version, line: noVersion } = resolveWriteVersion(at));
  } catch (e) {
    const fix = `re-run with --engine-version <a ${engine} version at or above the minimum>`;
    return { ok: false, lines: [`[switch] ${e.message} — nothing changed; ${fix}`] };
  }
  const oldEngine = cfg.engine ?? null;
  lines.push(
    `[switch] ${oldEngine ?? "(none)"} -> ${engine}${dryRun ? "  (DRY RUN — nothing written)" : ""}`,
  );
  let applyTrack = localApplyTrack;
  let inst = { renderSettingsHooksReport: localInstallInto.renderSettingsHooksReport };
  let sourceRoot = root;
  let ii = localInstallInto;

  if (oldEngine !== engine) {
    // Clean tree first, like the updater: the switch must land as one reviewable diff.
    if (!dryRun) {
      let status = null;
      try {
        status = gitRunner(["status", "--porcelain"], root);
      } catch {
        lines.push("[switch] WARNING: not a git repo — the switch will not be easily reversible.");
      }
      if (status !== null && !force && dirtyPaths(status).some((p) => !isVolatile(p))) {
        lines.push(
          "[switch] BLOCKED: commit or stash your changes first so the switch lands as one reviewable diff, or re-run with --force.",
        );
        return { ok: false, lines };
      }
    }
    const log = (line) => lines.push(line);
    const recorded = readJson(fsLike, J(".playdreams/harness-version.json"));
    const { distribution, repo } = update.readUpdateSource(root, { fsLike });
    const source = update.resolveSource({ sourceFlag, distribution, log }, recorded, repo);
    if (!source) return { ok: false, lines };
    log(update.sourceLine(source, sourceFlag, recorded));
    let fetchedRoot;
    try {
      fetchedRoot = update.fetchSource(source, cacheDir, { gitRunner, fsLike, log, ref: opts.ref });
    } catch (e) {
      lines.push(
        `[switch] can't reach the harness source (${e.message}) — pass --source <local harness clone>`,
      );
      return { ok: false, lines };
    }
    const fromVersion =
      recorded?.version ??
      readJson(fsLike, J(".playdreams/template-manifest.json"))?.templateVersion;
    const verified = await verifyAndStage({
      fetchedRoot,
      cwd: root,
      fsLike,
      fromVersion,
      allowUnsigned: opts.allowUnsigned === true,
      createStage,
      log,
      isExcludedPath: localInstallInto.isExcludedPath,
    });
    if (!verified.ok) return { ok: false, lines };
    sourceRoot = verified.sourceRoot;
    if (fromVersion && verified.version !== fromVersion)
      lines.push(
        `[switch] note: the source is v${verified.version}, this project v${fromVersion} — harness files are refreshed too; run /update-playdreams-harness after to record the version and resolve sidecars`,
      );
    inst = await update.loadInstaller(sourceRoot, { log, importFn });
    ii = await fromSource(
      sourceRoot,
      ".playdreams/scripts/install-into.mjs",
      localInstallInto,
      importFn,
    );
    ({ applyTrack } = await fromSource(
      sourceRoot,
      ".playdreams/scripts/engine-track.mjs",
      { applyTrack },
      importFn,
    ));
    const stop = update.studioDowngradeStop({ root, sourceRoot, scopes: inst.scopes, fsLike });
    if (stop.length) return { ok: false, lines: [...lines, ...stop] };
    let restored = new Set();
    if (readTrack(fsLike, root, oldEngine) && !readTrack(fsLike, sourceRoot, engine)) {
      const r = restoreStockSeeds({ fsLike, root, sourceRoot, oldEngine, dryRun });
      lines.push(...r.lines);
      restored = r.restored;
    }

    const report = inst.install({
      fsLike,
      sourceRoot,
      targetRoot: root,
      engine,
      includeCodeTemplates: ii.includeCodeTemplatesFor ? ii.includeCodeTemplatesFor(engine) : true,
      dryRun,
      writeSeedSidecars: true,
      gameDir: gameDirMod.gameDirRel(cfg),
      migrateExternal: toolFlags(noTools ? ["--no-tools"] : []).migrateExternal,
    });
    lines.push(...installLines(report, inst, dryRun, restored));
    if (oldEngine === "godot" && fsLike.existsSync(J(OLD_GODOT_MODULES)))
      lines.push(
        `[switch] left ${OLD_GODOT_MODULES} (installed packages, never harness-tracked — delete it by hand)`,
      );

    const gi = J(".gitignore");
    if (ii.replaceHarnessGitignoreSection && fsLike.existsSync(gi)) {
      const text = fsLike.readFileSync(gi, "utf8");
      const lines2 = ii.readEngineGitignoreFragment?.(fsLike, sourceRoot, engine) ?? [];
      const next = ii.replaceHarnessGitignoreSection(text, lines2);
      if (next !== text) {
        if (!dryRun) fsLike.writeFileSync(gi, next);
        lines.push(
          `[switch] ${dryRun ? "would rewrite" : "rewrote"} the harness .gitignore section for ${engine}`,
        );
      }
    }
  }

  // The version lives under its engine: switching back restores that engine's own entry.
  const recorded = cfg.engine === engine && (cfg.engineVersions?.[engine] ?? null) === version;
  if (!recorded || "engineVersion" in cfg) {
    if (!dryRun)
      fsLike.writeFileSync(
        J(".playdreams/config.json"),
        `${JSON.stringify({ ...withEngineVersion(cfg, engine, version, { root, fsLike }), engine }, null, 2)}\n`,
      );
    lines.push(
      `[switch] ${dryRun ? "would set" : "set"} config.json engine=${engine} engineVersion=${version ?? "(unset)"}`,
      ...(noVersion ? [noVersion] : []),
    );
  }

  if (readTrack(fsLike, dryRun ? sourceRoot : root, engine)) {
    lines.push(
      ...applyTrack({ fsLike, root, engine, dryRun }).lines.map((l) =>
        l.replace("[track]", "[switch]"),
      ),
    );
  } else if (!dryRun) {
    try {
      const composed = inst.buildMcpConfig({ fsLike, root });
      fsLike.writeFileSync(J(".mcp.json"), `${JSON.stringify(composed, null, 2)}\n`);
      lines.push(`[switch] wrote .mcp.json (composed for ${engine})`);
    } catch (e) {
      lines.push(
        `[switch] .mcp.json NOT recomposed (${e.message}) — fix that, then run node .playdreams/scripts/mcp-build.mjs`,
      );
    }
  } else lines.push(`[switch] would write .mcp.json (composed for ${engine})`);

  if (!dryRun && project) {
    try {
      execFileSync(process.execPath, [J(".playdreams/scripts/projection-build.mjs"), "--prune"], {
        cwd: root,
        stdio: "ignore",
      });
      lines.push("[switch] reprojected .claude/ (projection-build --prune)");
    } catch {
      lines.push(
        "[switch] reprojection failed — run node .playdreams/scripts/projection-build.mjs --prune",
      );
    }
  }
  if (!readTrack(fsLike, root, engine)) {
    const tools = runToolsStep(root, { dryRun, noTools });
    if (tools.next) lines.push(`[switch] tools not installed here — run ${tools.next}`);
  }
  if (!dryRun) lines.push("[switch] done — restart Claude Code to load the new settings and MCP.");
  return { ok: true, lines };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k) => {
    const eq = argv.find((a) => a.startsWith(`${k}=`));
    if (eq) return eq.slice(k.length + 1);
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
  };
  const valued = new Set([opt("--source"), opt("--engine-version"), opt("--ref")]);
  const engine = argv.find((a) => !a.startsWith("--") && !valued.has(a));
  if (!engine) {
    console.error(
      "usage: engine-switch.mjs <godot|unity|web> [--source <path|url>] [--engine-version <v>] [--dry-run] [--no-tools] [--no-project] [--force]",
    );
    process.exit(2);
  }
  const res = await switchEngine({
    root: repoRoot(import.meta.url),
    engine,
    sourceFlag: opt("--source"),
    ref: opt("--ref"),
    allowUnsigned: argv.includes("--allow-unsigned"),
    engineVersion: opt("--engine-version"),
    dryRun: argv.includes("--dry-run"),
    noTools: argv.includes("--no-tools"),
    project: !argv.includes("--no-project"),
    force: argv.includes("--force"),
  });
  for (const l of res.lines) console.log(l);
  const v = res.ok
    ? verdict({ status: "pass", checked: 1, of: 1, unit: "engine switch(es)", subject: engine })
    : verdict({
        status: "fail",
        reason: `switch to ${engine} did not complete — see the lines above`,
      });
  process.exit(report("engine-switch", v));
}
