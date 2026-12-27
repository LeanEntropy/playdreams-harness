#!/usr/bin/env node
import "./lib/script-run.mjs";
import "./lib/update-bridge.mjs"; // stays here: during an update the new updater takes over, before the rest loads
import { createHash } from "node:crypto";
// Install the PlayDreams harness INTO a target project — complete + repeatable.
// Run FROM the harness:  node .playdreams/scripts/install-into.mjs <targetDir> [opts]
// (update-template.mjs UPDATES an existing install via mirror+delete; this does the
// FIRST install into a project that has no .playdreams/ yet, and never deletes.)
//
// Copies every managed file/dir from the manifest into <targetDir>:
//  - framework (.playdreams/**, _bmad/**, ...) is copied/overwritten,
//  - project-customizable SEED files (CLAUDE.md, .mcp.json, .jen scaffolding,
//    .claude/commands, settings.json, ...) are copied ONLY IF ABSENT — never clobber
//    an existing project,
//  - .gitignore gets the harness ignore section appended once (idempotent),
//  - node_modules always skipped.
// ENGINE-AWARENESS: a project gets every file its engine can use — shared and multi-engine
// framework included — and none meant ONLY for another engine. lib/engine-files.mjs is the one
// ownership table (engines/<e>/** minus the shared switch metadata, the Godot MCP server tree,
// code-templates, engine-tagged seeds). With a KNOWN engine an engine-foreign file is withheld,
// and a copy already in the target is removed when it is provably stock, else kept and named.
// An UNKNOWN engine fails OPEN for framework files (a missing module breaks a tree, an unused one
// merely sits there) but CLOSED for engine-tagged seeds and engine-specific advice. Because the
// rule is symmetric, install() with a new engine is also the engine switch: it adds that engine's
// files and removes the old engine's stock-only ones.
// Then sets the engine and runs projection-build.
// The pure decision fns are unit-tested.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectEngine, locateGame } from "./engine-detect.mjs";
import {
  gameDirMode,
  gameDirRel,
  projectEngine,
  readConfig,
  readScopeState,
  SCOPE_STATE_PATH,
  setGameDir,
} from "./game-dir.mjs";
import { handResolvedLines } from "./lib/base-advance.mjs";
import { hashFile, isBinaryPath } from "./lib/binary-files.mjs";
import { isEngineForeign, isProfileForeign, settleForeignCopies } from "./lib/engine-files.mjs";
import { readTrack, trackSeedRel, trackSource } from "./lib/engine-track.mjs";
import { isKnownEngine, noVersionLine, withEngineVersion } from "./lib/engine-version.mjs";
import { resolveEngineSelection } from "./lib/engine-version-detect.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { sayStudio, studioReport, VERSIONS_REL } from "./lib/extension-compat.mjs";
import { GITLEAKS_REL, gitleaksWithInstallBaseAllowlist } from "./lib/gitleaks-config.mjs";
import { HARNESS_HOME, isHarnessHomed } from "./lib/harness-home.mjs";
import { helperInUse, unusedHelpersNote } from "./lib/helper-seeds.mjs";
import { createBaseApply } from "./lib/install-base-apply.mjs";
import { flushStagedWrites } from "./lib/install-held-group.mjs";
import { fillLedgerEngineVersion } from "./lib/install-ledger-version.mjs";
import { isGitRepo, nextStepLines } from "./lib/install-next-steps.mjs";
import { profilePlan, profileSource } from "./lib/install-profile.mjs";
import { installTrialStep } from "./lib/install-sign-in.mjs";
import { runToolsStep, toolFlags } from "./lib/install-tools-step.mjs";
import { quarantineUnlistedKnowledge } from "./lib/knowledge-quarantine.mjs";
import { reconcileForInstall } from "./lib/knowledge-return.mjs";
import { forcedCommand, hiddenCommandsLine, shipsCommand } from "./lib/listed-commands.mjs";
import { withManifestOverlay } from "./lib/manifest-overlay.mjs";
import {
  externalAfterCopy,
  externalBeforeCopy,
  migrationLines,
} from "./lib/mcp-external-install.mjs";
import { isMcpFragment, planUserMcpMove, USER_MCP_REL } from "./lib/mcp-user.mjs";
import { withOverlayFs } from "./lib/private-overlay.mjs";
import { personaCommandSeeds } from "./lib/roles-derive.mjs";
import { CONFIG_REL } from "./lib/routing-config.mjs";
import {
  convertRouterTable,
  keepRouting,
  ROUTER_REL,
  routerConversionLines,
} from "./lib/routing-convert.mjs";
import { writeSidecar } from "./lib/sidecar-write.mjs";
import { findOverlaps, overlapLines, recordOverlaps } from "./lib/skill-overlap.mjs";
import { inBackupScope } from "./lib/update-backup.mjs";
import { settledLines } from "./lib/update-resolved-lines.mjs";
import { buildMcpConfig, composeMcp } from "./mcp-build.mjs";
import {
  mergeSettingsHooksFile,
  renderSettingsHooksReport,
  SETTINGS_REL,
} from "./settings-hooks-merge.mjs";
import { install as installArtImport } from "./unity-art-import.mjs";
import { recordUnityUiSystem } from "./unity-ui-detect.mjs";

// Re-exported so update-harness can render the merge report from the FETCHED installer (the
// project's own updater predates the module and must not static-import it).
export { renderSettingsHooksReport };

// Project-customizable files: copy only if the target doesn't already have them.
// (So re-running install-into as an UPDATE refreshes framework files but never
// clobbers a project's own CLAUDE.md, its working .mcp.json, or its config.json —
// engine/unityProjectDir/models/lsp live there and must survive a re-run.)
export const SEED_IF_ABSENT = new Set([
  "CLAUDE.md",
  "AGENTS.md",
  ".mcp.json",
  ".playdreams/config.json",
  ".env.example",
  ".env.publisher.example",
  // Keeps the harness-managed trees LF in the project's git + worktree. A seed, not a
  // framework file: a project may already have its own attributes and must keep them.
  ".gitattributes",
  ".claude/settings.json",
  ".claude/settings.local.json.example",
  ".claude/commands/new-game.md",
  ".claude/commands/select-engine.md",
  ".claude/commands/reconcile.md",
  ...personaCommandSeeds(), // .claude/commands/<persona>.md, from the registry
  ".claude/commands/orchestrator.md",
  ".claude/commands/test-existing-game.md",
  ".claude/commands/install-to-existing-game.md",
  ".claude/commands/setup-game.md",
  ".claude/commands/promote.md",
  "autoloads/screenshot.gd",
  "autoloads/game_state.gd",
]);

// A subset of SEED_IF_ABSENT the project OWNS outright: seeded once on first install, then NEVER
// auto-refreshed AND never offered as a <file>.harness-new sidecar. The operating manual (CLAUDE.md)
// and agent index (AGENTS.md) are the project's to evolve — the harness must not push its versions over
// them, even when the project is still on un-customized stock. Enforced two ways: copyDecision returns
// "skip" for these even when stale-stock, and gen-seed-hashes excludes them so install() never
// classifies them (no "customized" bucket → no sidecar). `--force` still overwrites, by request.
export const SEED_NEVER_REFRESH = new Set(["CLAUDE.md", "AGENTS.md"]);

// Seeds that live inside the ENGINE project, not the repo root. Their manifest path is
// repo-relative; the DESTINATION shifts by config.gameDir so project.godot resolves them
// (a project with gameDir "Game" resolves autoloads against Game/, so a root-level copy is
// inert — on no res:// path at all). SEED_IF_ABSENT and seed-hashes.json stay keyed on the
// manifest-relative path; only where the bytes land moves.
// Each entry is ENGINE-TAGGED: screenshot.gd is GDScript and is inert-to-wrong in a Unity or
// web project, so the tag is what keeps one engine's artifacts out of another's tree. It also
// carries the AUTOLOAD NAME the seed is registered under, which is how the destination is
// resolved from the project instead of guessed (see resolveDest).
// `register: true` marks a seed the installer also REGISTERS in the project's `[autoload]` block,
// because shipped skills and runners call it by name (run-capture relies on `Screenshot`,
// boot-smoke on `GameState.snapshot()`). A registered seed never overrides the game's own
// autoload of that name — see projectOwnedAutoload. `yieldToProject` is the strict form:
// `GameState` is a common name, so a registration at ANY other path is the game's own; without it
// (Screenshot) a registration elsewhere is still followed when the script there is a stock copy
// the project moved. `api` names what a game's own replacement must provide.
export const GAME_FACING_SEEDS = new Map([
  [
    "autoloads/screenshot.gd",
    { engine: "godot", autoload: "Screenshot", register: true, api: "the --capture=<label> CLI" },
  ],
  [
    "autoloads/game_state.gd",
    {
      engine: "godot",
      autoload: "GameState",
      register: true,
      yieldToProject: true,
      api: "snapshot() / set_state_provider()",
    },
  ],
  // Not an autoload: screenshot.gd preloads it by a RELATIVE path, so `beside` makes it land in
  // whatever directory screenshot.gd resolves to (see resolveDest). Harness-owned, always refreshed.
  [
    "autoloads/capture_flow.gd",
    { engine: "godot", beside: "autoloads/screenshot.gd", api: "the capture state machine" },
  ],
  [
    "autoloads/capture_rects.gd",
    { engine: "godot", beside: "autoloads/screenshot.gd", api: "the <label>.rects.json dump" },
  ],
  [
    "autoloads/feature_markers.gd",
    { engine: "godot", beside: "autoloads/screenshot.gd", api: "feature event markers + hitch" },
  ],
]);

// The `[autoload]` block of a project.godot: autoload name -> res-relative script path.
// A leading `*` (singleton) is stripped; a commented or malformed line simply never matches.
export function registeredAutoloads(projectGodotText) {
  const out = new Map();
  let inBlock = false;
  for (const raw of String(projectGodotText ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inBlock = line === "[autoload]";
      continue;
    }
    if (!inBlock || !line || line.startsWith(";")) continue;
    const m = line.match(/^([A-Za-z_]\w*)\s*=\s*"\*?res:\/\/([^"]+)"/);
    if (m) out.set(m[1], m[2].replace(/^\/+/, ""));
  }
  return out;
}

// WHERE THE PROJECT ACTUALLY KEEPS THIS AUTOLOAD, read out of its own `[autoload]` block.
// A project that registers the capture autoload at `autoload/screenshot.gd` (singular) was
// previously handed a second copy at the hardcoded `autoloads/` (plural): an inert stray on no
// res:// path at all, while every feature the update carried never reached the real file — and
// the real file, being at a path the installer did not know about, got none of the
// customized-file protection either. Matched by FILE NAME first (a project may rename the
// autoload symbol) and by the registered NAME second (a project may rename the file); no match
// at all -> null, and the caller falls back to the manifest path.
export function registeredSeedPath(rel, projectGodotText) {
  const seed = GAME_FACING_SEEDS.get(String(rel).replaceAll("\\", "/"));
  if (!seed) return null;
  if (seed.yieldToProject) return null;
  const registrations = registeredAutoloads(projectGodotText);
  if (registrations.size === 0) return null;
  const base = String(rel).replaceAll("\\", "/").split("/").pop();
  for (const [, resPath] of registrations) if (resPath.split("/").pop() === base) return resPath;
  return registrations.get(seed.autoload) ?? null;
}

// The path a project registers a `register` seed's autoload name at, when the project OWNS that
// name — null when the name is free or is the seed's. A `yieldToProject` seed yields to any other
// path. Otherwise the registration is the project's own only when it points at a differently
// named file that is not a stock copy (`isStock(resPath)`): a renamed-but-stock or same-named
// script is the harness copy the project moved, and resolveDest follows it there.
export function projectOwnedAutoload(rel, projectGodotText, { isStock = () => false } = {}) {
  const p = String(rel).replaceAll("\\", "/");
  const seed = GAME_FACING_SEEDS.get(p);
  if (!seed?.register) return null;
  const at = registeredAutoloads(projectGodotText).get(seed.autoload);
  if (!at || at === p) return null;
  if (seed.yieldToProject) return at;
  if (registeredSeedPath(p, projectGodotText) !== at) return null; // file-name match elsewhere
  if (at.split("/").pop() === p.split("/").pop()) return null;
  return isStock(at) ? null : at;
}

// project.godot text with every `register` seed accepted by `isOurs(rel)` added to [autoload],
// unless its name is taken or its script is already registered (under any name — two names on one
// script run two instances). Returns the new text and the names added.
export function withSeedAutoloads(projectGodotText, isOurs) {
  let text = projectGodotText;
  const names = [];
  for (const [rel, seed] of GAME_FACING_SEEDS) {
    if (!seed.register || !isOurs(rel)) continue;
    const registrations = registeredAutoloads(text);
    if (registrations.has(seed.autoload)) continue;
    if ([...registrations.values()].includes(rel) || registeredSeedPath(rel, text)) continue;
    text = withAutoload(text, seed.autoload, rel);
    names.push(seed.autoload);
  }
  return { text, names };
}

// Registration outside install(): the moments a project.godot first appears AFTER the harness was
// installed (apply-template's clone, game-dir --set). Registers only a seed whose script sits at
// its manifest path under gameDir as a STOCK copy (the project's own seed-hashes.json). Never
// creates project.godot; any read failure registers nothing. Returns the names added.
export function ensureSeedAutoloads({ fsLike = nodeFs, root = ".", gameDir = "." } = {}) {
  const game = nodePath.join(root, gameDir || ".");
  const pgPath = nodePath.join(game, "project.godot");
  let projectGodot;
  let stock;
  try {
    projectGodot = fsLike.readFileSync(pgPath, "utf8");
    stock = JSON.parse(fsLike.readFileSync(nodePath.join(root, SEED_HASHES_PATH), "utf8"));
  } catch {
    return [];
  }
  const isOurs = (rel) => {
    try {
      const text = fsLike.readFileSync(nodePath.join(game, rel), "utf8");
      return (stock[rel] ?? []).includes(hashContent(text));
    } catch {
      return false;
    }
  };
  const { text, names } = withSeedAutoloads(projectGodot, isOurs);
  if (names.length) fsLike.writeFileSync(pgPath, text);
  return names;
}

// project.godot text with `name="*res://resPath"` appended to its `[autoload]` block (the block is
// created at the end when absent). Keeps the file's line endings; touches nothing else.
export function withAutoload(projectGodotText, name, resPath) {
  const text = String(projectGodotText);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const entry = `${name}="*res://${resPath}"`;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === "[autoload]");
  if (start < 0) {
    const body = text.endsWith(eol) || text === "" ? text : text + eol;
    return `${body}${body ? eol : ""}[autoload]${eol}${eol}${entry}${eol}`;
  }
  let last = start;
  for (let i = start + 1; i < lines.length && !lines[i].trim().startsWith("["); i++)
    if (lines[i].trim()) last = i;
  const at = last === start ? start + 2 : last + 1;
  if (last === start && lines[start + 1] !== "") lines.splice(start + 1, 0, "");
  lines.splice(Math.min(at, lines.length), 0, entry);
  if (lines.at(-1) !== "") lines.push("");
  return lines.join(eol);
}

// `projectGodot` is the TEXT of the target's project.godot (absent/unreadable -> undefined).
// Without it the destination falls back to the manifest path under gameDir, which is the right
// fallback for the one case it covers: a fresh project whose autoloads are not registered yet.
export function resolveDest(rel, gameDir = ".", { projectGodot } = {}) {
  const p = rel.replaceAll("\\", "/");
  if (isHarnessHomed(p)) return `${HARNESS_HOME}${p}`;
  if (!GAME_FACING_SEEDS.has(p)) return p;
  const { beside } = GAME_FACING_SEEDS.get(p);
  if (beside) {
    const anchor = resolveDest(beside, gameDir, { projectGodot });
    return `${anchor.slice(0, anchor.lastIndexOf("/") + 1)}${p.split("/").pop()}`;
  }
  const inProject = registeredSeedPath(p, projectGodot) ?? p;
  return gameDir && gameDir !== "." ? `${gameDir}/${inProject}` : inProject;
}

// null for everything that is not an engine-specific seed.
export function seedEngineTag(rel) {
  return GAME_FACING_SEEDS.get(String(rel).replaceAll("\\", "/"))?.engine ?? null;
}

// Engine-specific seeds fail CLOSED: an unknown engine gets none of them, because a wrong-engine
// game file is worse than a missing one (the project can always re-run with --engine).
export function seedAllowedForEngine(rel, engine) {
  const tag = seedEngineTag(rel);
  return tag === null || tag === engine;
}

// .playdreams/code-templates/ is a Godot-only tree. Kept as a thin wrapper over the ownership
// table for callers that still pass `includeCodeTemplates` (update-harness, onboard): install()
// itself withholds it through isEngineForeign. An UNKNOWN engine still receives it (fail open).
export function includeCodeTemplatesFor(engine) {
  return !isEngineForeign(".playdreams/code-templates/", engine);
}

// The ownership options every engine-foreign check passes: the seed tags live here, not in the
// leaf module, so lib/engine-files.mjs never imports this file.
export const ENGINE_OWNER_OPTS = { seedEngineTag };

// The engine an install is FOR when the caller did not say: the TARGET's own config /
// scope-state, else null. Never the harness's own config.json — that is the harness repo's
// engine, and falling back to it handed a fresh web target Godot seeds and code-templates.
// `sourceRoot` stays in the signature so callers need not change.
export function resolveInstallEngine(fsLike, _sourceRoot, targetRoot) {
  const read = (p, enc) => fsLike.readFileSync(p, enc);
  return projectEngine(readConfig(targetRoot, read), readScopeState(targetRoot, read));
}

// Project-owned opt-out list: seeds this project has decided it does not want. Without it,
// deleting a seed is futile — copyDecision only enters the seed branch when the target
// EXISTS, so an absent seed falls through to "copy" and resurrects on every single update.
// Committed alongside config.json (not under the gitignored .playdreams/var/).
export const DECLINED_PATH = ".playdreams/declined.json";

// Absent or malformed → empty set, never throws (same defensive posture as the seedHashes load).
export function readDeclined(fsLike = nodeFs, targetRoot = ".") {
  try {
    const raw = JSON.parse(fsLike.readFileSync(nodePath.join(targetRoot, DECLINED_PATH), "utf8"));
    const list = Array.isArray(raw) ? raw : raw?.declined;
    if (!Array.isArray(list)) return new Set();
    return new Set(
      list
        .map((e) => (typeof e === "string" ? e : e?.path))
        .filter((p) => typeof p === "string" && p.length)
        .map((p) => p.replaceAll("\\", "/")),
    );
  } catch {
    return new Set();
  }
}

// Migration (templates went hosted): older projects installed the full template
// trees under .playdreams/code-templates/<id>/. Those are now served from the
// hosted catalog, so on update we prune any template SUBDIRECTORY in the target
// that the source no longer ships. Files the source still ships (ScreenManager.gd,
// README.md) and anything that isn't a directory are never touched.
export function pruneObsoleteTemplates({
  fsLike = nodeFs,
  sourceRoot,
  targetRoot,
  dryRun = false,
}) {
  const rel = ".playdreams/code-templates";
  const tgtDir = nodePath.join(targetRoot, rel);
  if (!fsLike.existsSync(tgtDir)) return { pruned: [] };
  const srcDir = nodePath.join(sourceRoot, rel);
  const srcEntries = fsLike.existsSync(srcDir) ? new Set(fsLike.readdirSync(srcDir)) : new Set();
  const pruned = [];
  for (const name of fsLike.readdirSync(tgtDir)) {
    const p = nodePath.join(tgtDir, name);
    let isDir = false;
    try {
      isDir = fsLike.statSync(p).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir || srcEntries.has(name)) continue; // keep files + still-shipped dirs
    if (!dryRun) fsLike.rmSync(p, { recursive: true, force: true });
    pruned.push(`${rel}/${name}`);
  }
  return { pruned };
}

// Generated map of every historical stock hash per auto-refresh-eligible seed
// (gen-seed-hashes.mjs writes it from git history). State seeds — .mcp.json and
// .playdreams/config.json — are deliberately NOT keys here, so a hand-authored
// config is never auto-refreshed.
export const SEED_HASHES_PATH = ".playdreams/seed-hashes.json";

// The same idea as SEED_HASHES_PATH, but for MANAGED HARNESS CODE rather than seeds — every
// historical stock hash of every shipped file under MANAGED_HASH_SCOPES (gen-stock-hashes.mjs
// writes it from git history). Deliberately a SEPARATE file from seed-hashes.json: in there,
// key PRESENCE is load-bearing twice — it gates seed auto-refresh here AND eject.mjs's
// "safe to delete" check — so adding ~370 paths to it would silently change what eject removes.
export const STOCK_HASHES_PATH = ".playdreams/stock-hashes.json";

// Harness code the installer used to overwrite wholesale. These are the surfaces projects
// actually extend, and where every verified clobber landed. A file here is classified against
// stock-hashes.json before being written: untouched stock refreshes, a local edit is preserved.
// .playdreams/{skills,contexts,personas}/ are the CANONICAL source; .claude/{skills,contexts,
// agents}/ are generated from them and are not protected here — protecting the source is the
// right layer. .claude/commands/ IS hand-authored (per CLAUDE.md), so it is protected.
// .playdreams/agent-extensions/ is prose projects extend locally (the dev-story wrapper is pasted
// into every implementer dispatch); it is FILE-listed in the manifest, not a managed directory,
// and until it joined this list an update fell through to "copy" and clobbered the local edit.
// .playdreams/studio-plugins/ (the character studio) joined for the same reason. Its two entry files
// and the code they load move as one (the character-studio groups in the manifest).
// The data folders (economy-kb/ to ui-schemas/) are what a project tunes for its own game.
// Deliberately OUT of scope: .playdreams/mcp-servers/ (vendored npm-tree paths — fork the
// server instead), _bmad/ (vendored, never-edit), .playdreams/code-templates/ (pruned
// separately), .playdreams/knowledge/ (always equals the release): an edited file there, or in any
// other shipped path, is replaced after a backup (lib/update-backup.mjs). *.test.mjs never ships.
export const MANAGED_HASH_SCOPES = [
  ".playdreams/scripts/",
  ".playdreams/engine-maps/",
  ".playdreams/hooks/",
  ".playdreams/skills/",
  ".playdreams/contexts/",
  ".playdreams/personas/",
  ".playdreams/workers/",
  ".playdreams/engines/",
  ".playdreams/agent-extensions/",
  ".playdreams/studio-plugins/",
  ".playdreams/economy-kb/",
  ".playdreams/economy-presets/",
  ".playdreams/store-specs/",
  ".playdreams/art-surfaces/",
  ".playdreams/profiles/",
  ".playdreams/procedures/",
  ".playdreams/ui-schemas/",
  ".claude/commands/",
];
// Individual managed FILES outside any scoped directory. Exact match, not prefix — a prefix
// would also swallow ".playdreams/mcp-base.json.bak" and friends.
export const MANAGED_HASH_FILES = new Set([
  ".playdreams/mcp-base.json",
  ".playdreams/harness-doctrine.md",
  ".playdreams/genre-ids.json",
  "tests/visual/manifest.json", // ships empty; the project lists its own captures in it
]);

// SEED_IF_ABSENT WINS. Ten .claude/commands/*.md are in SEED_IF_ABSENT *and* under a scope prefix;
// without this guard they would be classified twice with conflicting dispositions. One file, one
// disposition — the seed branch owns these outright.
export function inManagedHashScope(rel) {
  const p = String(rel).replaceAll("\\", "/");
  if (SEED_IF_ABSENT.has(p)) return false;
  return MANAGED_HASH_FILES.has(p) || MANAGED_HASH_SCOPES.some((s) => p.startsWith(s));
}

// Normalize before hashing so a Windows CRLF / BOM checkout of a stock seed still
// matches the LF blob hashed from git history. Must mirror gen-seed-hashes.mjs.
export function normalizeForHash(text) {
  return String(text).replace(/^﻿/, "").replace(/\r\n/g, "\n").trim();
}

export function hashContent(text) {
  return createHash("sha256").update(normalizeForHash(text)).digest("hex");
}

// The hash stock-hashes.json holds for `rel`: raw bytes for a binary (lib/binary-files.mjs), else
// hashContent. Other modules import it from lib/managed-hash.mjs.
function hashManaged(rel, data) {
  return hashFile(rel, data, hashContent);
}

// "current" (already the shipped version) | "stale-stock" (an OLD shipped version,
// untouched by the user → safe to refresh) | "customized" (user-edited → preserve).
// `rel` picks the hash (hashManaged): pass it, with undecoded bytes, for a file that may be binary.
export function classifySeed(targetContent, currentContent, stockHashes, rel = "") {
  const t = hashManaged(rel, targetContent);
  if (t === hashManaged(rel, currentContent)) return "current";
  if (stockHashes.includes(t)) return "stale-stock";
  return "customized";
}

// REPORT WORDING ONLY — never feeds a decision. Classification stays on normalizeForHash
// (BOM/CRLF/trim); making it formatter-aware would drag `npx biome` into an installer that runs
// inside consumer projects, possibly offline. Instead: at classification time install() already
// holds both the target and the CURRENT source content, so collapse intra-line whitespace and
// drop blank lines to tell "someone ran a formatter over .playdreams/" from a real edit.
// "2 modules differ semantically; 47 differ only in formatting" is actionable; "49 customized
// files" is noise. Misses "reformatted an OLD stock version" — that reports as semantic, which
// is the conservative direction.
export function differsOnlyInFormatting(targetText, sourceText, rel) {
  // .md indentation IS semantic (fenced code blocks, nested lists) — always report as semantic.
  if (!/\.(mjs|json)$/.test(String(rel))) return false;
  const flat = (t) =>
    normalizeForHash(t)
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
  return flat(targetText) === flat(sourceText);
}

export const HARNESS_GITIGNORE_MARKER = "# PlayDreams harness";

// Signing CREDENTIALS, as opposed to the build artifacts they sign. Kept as its own exported
// list because two things read it: the shipped block below, and trackedCredentialPaths(), which
// answers the question an ignore rule cannot ("is one already committed?"). One source, so the
// check can never fall behind the rules.
//
// This class of file is unique in that a commit is not undoable by editing history: once it has
// reached a remote, every clone has it, and the only real fix is to REISSUE the credential. That
// is why they are worth patterns of their own even though the block already ignores `.env`, where
// the harness expects the PATHS to these files to live.
export const SIGNING_CREDENTIAL_RULES = [
  // Apple App Store Connect API key. Not scoped to one app: it authenticates as the ACCOUNT —
  // upload builds, move TestFlight groups, rewrite listing metadata — and does not expire on its
  // own. store-deploy.mjs deliberately takes it as a PATH from .env for exactly this reason.
  "*.p8",
  // A signing identity exported out of Keychain: the certificate AND its private key, protected
  // by nothing but the password whoever exported it typed. It is the whole ability to ship builds
  // as you, in one file.
  "*.p12",
  "*.pfx",
  // Private keys generally — Apple push certificates, CI deploy keys, TLS material. Deliberately
  // broad: no private key has a legitimate reason to sit inside a game repo.
  "*.pem",
  "*.key",
  // Provisioning profiles (iOS, then macOS). Not keys, but they carry the team id, the app's
  // entitlements and every registered device UDID — the identity half of a signing setup, and
  // the part that leaks other people's device identifiers.
  "*.mobileprovision",
  "*.provisionprofile",
  // The public certificate and the request that produced it. Harmless in isolation — they are
  // here because the same Keychain export drops the .p12 beside them, so a committed .cer is the
  // tell that the private half went along with it.
  "*.cer",
  "*.certSigningRequest",
  // Android signing. export_presets.cfg IS committed on purpose (package id, icons, orientation
  // are project source); export_credentials.cfg is the file Godot writes NEXT TO IT holding the
  // keystore path, alias and passwords in PLAINTEXT. The doctrine said the starter templates
  // covered this — exactly one template ever did, and a project that never applied one got
  // nothing. A leaked upload key lets someone submit builds under your listing.
  "*.jks",
  "*.keystore",
  "export_credentials.cfg",
  // Google Play publishing service account: upload and release rights on every track. Two name
  // shapes because store-deploy.mjs also takes this one as a path, so the file has no fixed name.
  "service-account*.json",
  "play-sa*.json",
];

// Third-party research screenshots: ignored by default so they never reach a public repo by
// accident. A project that wants them committed writes the negations; OPTABLE_RULES are the rules
// the merge then leaves out (see withoutOptedOut), so an update never ignores them again.
const REFS_RULES = ["/refs/", "/*/refs/"];
const REFS_COMMENT =
  "# refs/: third-party (copyrighted) research screenshots, kept out of a public repo; to commit them add !/refs/ and !/*/refs/";
const OPTABLE_RULES = new Set(REFS_RULES);

export const HARNESS_GITIGNORE_LINES = [
  "",
  HARNESS_GITIGNORE_MARKER,
  "node_modules/",
  ".env",
  ".env.*",
  "!.env.example",
  "!.env.*.example",
  ".playdreams/harness-version.json",
  // EVERY .playdreams/var/ rule is `**/`-prefixed on purpose. A gitignore pattern containing a
  // slash is anchored to the repo root, so the un-prefixed form ignored ONLY the real state dir
  // and left a stray `.playdreams/var/state/` in a SUBDIRECTORY fully committable. That is not
  // hypothetical: a user accumulated eight of them (screenshots/, resources/*/, scripts/*/,
  // assets/sprites/…) and nearly committed one via an ordinary `git add resources/layouts/…`.
  // The writers that produced them are fixed (paths.mjs HARNESS_ROOT); this is the safety net,
  // and it also protects installs that update their harness without re-running this block.
  "**/.playdreams/var/state/",
  "**/.playdreams/var/web/",
  "**/.playdreams/var/screenshots/",
  // Project-local scratch and regenerable caches (lib/project-tmp.mjs): PlayDreams never writes
  // project data to OS temp or the home dir, so it lands here instead.
  "**/.playdreams/var/tmp/",
  "**/.playdreams/var/cache/",
  "**/.playdreams/var/update-backup/", // edited files an update replaced (lib/update-backup.mjs)
  // Reference frame sweeps (reference-corpus --regenerate defaults here, up to ~28 GB). The
  // root index and manifests beside them (frame-roots.json, extractions.json) stay tracked.
  "**/.playdreams/var/reference/frames/",
  "**/.playdreams/var/tracking/model-runs.jsonl",
  "**/.playdreams/var/tracking/telemetry.jsonl",
  "**/.playdreams/var/tracking/.telemetry-cursor",
  // kpi-dashboard.mjs's generated snapshot page — regenerable from the economy/growth inputs.
  "**/.playdreams/var/tracking/kpi-dashboard.html",
  // Append-only local observations, harvested via `harness-insights.mjs --export`. Tracking it
  // makes both sides of a harness merge append their own entries and conflict every time.
  // NOTE: this only stops NEW installs from tracking it — a project that already committed the
  // file stays tracked and needs `git rm --cached` once.
  "**/.playdreams/var/tracking/harness-insights.jsonl",
  "**/.playdreams/var/jen/cost-ledger.jsonl",
  "**/.playdreams/var/jen/companion/",
  // The Art Studio store (sprite-studio-paths.mjs IGNORE_RULE): the store refuses to start without
  // it, and with it missing the whole studio (the Keys page included) never came up.
  "**/.playdreams/var/jen/sprite-studio/",
  "**/.playdreams/var/dani/results/",
  // Art registry: events.jsonl is the committed truth; the index, blobs, scan cache, journals and a
  // crash-stranded lock are regenerable or local and stay out of git.
  "**/.playdreams/var/art/registry/index.json",
  "**/.playdreams/var/art/registry/index.json.*.tmp",
  "**/.playdreams/var/art/registry/blobs/",
  "**/.playdreams/var/art/registry/scan-cache.json",
  "**/.playdreams/var/art/registry/pending-authored.jsonl",
  "**/.playdreams/var/art/registry/failures.jsonl",
  "**/.playdreams/var/art/registry/events.lock",
  "**/.playdreams/var/art-registry-failures.jsonl",
  // Worktree-aware gallery: the derived checkout index, content-keyed previews and locks.
  "**/.playdreams/var/art/registry/checkouts/",
  "**/.playdreams/var/art/previews/",
  "**/.playdreams/var/art/locks/",
  "**/.playdreams/var/art/trash/",
  // /read-video reads: frames, screens, the per-step work dirs and the staging dir are
  // regenerable bulk (the sweep re-runs from the argv recorded in extraction-manifest.json).
  // The durable record beside them — read.json, extractions.json, layout.json, spans.json,
  // measurements.json, camera.json, handoffs/ — IS tracked, so a read stays citable.
  "**/.playdreams/var/video-reads/*/frames/",
  "**/.playdreams/var/video-reads/*/screens/",
  "**/.playdreams/var/video-reads/*/*-work/",
  "**/.playdreams/var/video-reads/*/.staging/",
  // Reference teardowns: extracted reference material + its ledger/decisions. Research only, never
  // committed — teardown-manifest.mjs and the Python kit refuse to write anywhere this does not ignore.
  "**/.playdreams/var/teardown/",
  "**/.playdreams/var/knowledge/", // field-knowledge outbox + export ledger + quarantine
  // Tool-currency local state: the update lock, the mcp-external migration journal, launch records.
  "**/.playdreams/var/tool-currency/",
  "**/.playdreams/var/companion/*.html",
  "**/.playdreams/var/companion/assets/",
  "**/.playdreams/var/companion/.replies-cursor",
  // A stray var/ tree can also be a bare memory/ or companion/ dir. Those have no root-level
  // ignore of their own (at the root they are tracked project source), so they are caught in
  // their SUBDIRECTORY form only — `*/**/x` requires at least one leading path component.
  "*/**/.playdreams/var/memory/",
  "*/**/.playdreams/var/companion/",
  // gdk-cache.mjs / gdk-screen.mjs / template index caches: regenerable, never committed.
  "**/.playdreams/.cache/",
  "store-bundle/",
  "fastlane/report.xml",
  ".claude/settings.local.json",
  // Agent worktrees (Claude Code's and the superpowers convention): full checkouts of the repo
  // that must never be committed into it, and that the update's clean-tree check treats as volatile.
  ".claude/worktrees/",
  ".worktrees/",
  ".godot/",
  "*.stackdump",
  // An update writes <file>.harness-new beside a customized file. Committing one makes it
  // survive as a tracked ghost across later updates (observed: .mcp.json.harness-new still
  // tracked-and-deleted two versions on) — a sidecar is transient state, never repo content.
  "*.harness-new",
  // Mobile build artifacts. *.apks (bundletool's split format) is the one that slips through:
  // a 145 MB .apks reached a commit and blocked the push. Ignoring does NOT untrack an
  // already-committed artifact — update-harness warns separately about tracked ones.
  "*.apk",
  "*.apks",
  "*.aab",
  "*.ipa",
  "*.idsig",
  // Xcode's archive is an artifact by shape but a credential by content: it EMBEDS the
  // provisioning profile it was signed with, on top of being several hundred MB.
  "*.xcarchive/",
  // export-android.mjs's default output directory (.export/android/*.aab|apk). Regenerable, and
  // it is where the intermediates that no single artifact rule matches accumulate.
  ".export/",
  // The game's research refs/ (_art-direction.md § Visual references): at the root and in a
  // one-level game dir, root-anchored so the committed .playdreams/var/art/refs/ and any refs/ the
  // game owns deeper down stay tracked. The comment line ships in the block on purpose.
  REFS_COMMENT,
  ...REFS_RULES,
  // Signing credentials — the keys, not the builds. See SIGNING_CREDENTIAL_RULES for why each
  // one is here. Ignoring does NOT untrack: install() runs trackedCredentialPaths() against the
  // project's index and warns loudly when one is already committed, because a new rule does
  // nothing for a credential that is already in the history.
  ...SIGNING_CREDENTIAL_RULES,
  "",
];
export const HARNESS_GITIGNORE_BLOCK = HARNESS_GITIGNORE_LINES.join("\n");

// The effective harness gitignore lines for an engine: the engine-agnostic block plus, when the
// engine ships a fragment, its extra rules — inserted before the block's trailing blank so they sit
// UNDER the same harness marker. That placement means strip / eject / top-up already cover them with
// no extra bookkeeping. `engineLines` is a fragment's non-empty lines (from readEngineGitignoreFragment);
// [] for engines without a fragment leaves the block byte-identical to before.
export function harnessGitignoreLines(engineLines = []) {
  if (!engineLines.length) return HARNESS_GITIGNORE_LINES;
  const core = HARNESS_GITIGNORE_LINES.slice(0, -1); // drop the trailing "" sentinel
  return [...core, ...engineLines, ""];
}

// Read an engine's shipped gitignore fragment (.playdreams/engines/<engine>/gitignore-fragment) as
// its non-empty, non-comment-stripped lines. Comments and blanks are dropped so top-up compares only
// real rules (a comment is not a "rule" the have-set can carry). Absent file / unknown engine → [].
export function readEngineGitignoreFragment(fsLike, sourceRoot, engine) {
  if (!engine) return [];
  const p = nodePath.join(sourceRoot, ".playdreams", "engines", engine, "gitignore-fragment");
  let text;
  try {
    text = fsLike.readFileSync(p, "utf8");
  } catch {
    return [];
  }
  return String(text)
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
}

// Every SIGNING_CREDENTIAL_RULES entry is a basename glob, so it compiles to one basename regex.
const CREDENTIAL_BASENAME_RES = SIGNING_CREDENTIAL_RULES.map(
  (rule) =>
    new RegExp(`^${rule.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`, "i"),
);

// Which of a project's TRACKED files are signing credentials. An ignore rule is powerless over a
// file git already tracks — that caveat has been a comment in the block for two artifact classes
// and cost a project nothing only because artifacts are recoverable. A credential is not: it is
// in every clone of the history, and the fix is to reissue it, not to edit the file. Whether one
// is tracked is decidable from `git ls-files`, so it is a check and not a warning in prose
// (doctrine Non-negotiable #8). Pure — the caller supplies the tracked list.
export function trackedCredentialPaths(trackedFiles = []) {
  const hits = [];
  for (const raw of trackedFiles) {
    const p = String(raw).replaceAll("\\", "/");
    if (!p) continue;
    const base = p.slice(p.lastIndexOf("/") + 1);
    if (CREDENTIAL_BASENAME_RES.some((re) => re.test(base))) hits.push(p);
  }
  return hits.sort();
}

// The real `git ls-files` for a target. Fails OPEN in every direction — not a repo, no git on
// PATH, a broken index — because a security WARNING that can abort an install is a worse bug
// than a missed one. -z: a path with a space or a newline must not split.
export function gitTrackedFiles(cwd, fsLike = nodeFs) {
  try {
    if (!fsLike.existsSync(nodePath.join(cwd, ".git"))) return [];
    return execFileSync("git", ["ls-files", "-z"], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    return [];
  }
}

// The harness checkout's HEAD, or null (not a repo, no git, a tarball source). Never throws.
export function sourceHeadCommit(sourceRoot) {
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: sourceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

// .playdreams/harness-version.json at install — the same keys update-harness.mjs writes in its
// step 7, so the first /update-playdreams-harness has a from-version and a merge base. A re-install
// over an existing marker records the old version/commit as previous*. envKeysSeen is carried over
// only when already an array: an EMPTY baseline would make env-sync append every template key to
// .env on the next update, while an absent one gets env-sync's migration default.
export function writeHarnessVersion({ fsLike = nodeFs, sourceRoot, targetRoot, report, now }) {
  const vf = nodePath.join(targetRoot, ".playdreams", "harness-version.json");
  let recorded = null;
  try {
    recorded = JSON.parse(fsLike.readFileSync(vf, "utf8"));
  } catch {
    /* fresh install, or an unreadable marker: no previous version */
  }
  const manifest = JSON.parse(
    fsLike.readFileSync(nodePath.join(sourceRoot, ".playdreams", "template-manifest.json"), "utf8"),
  );
  const record = {
    version: manifest.templateVersion ?? "?",
    commit: sourceHeadCommit(sourceRoot),
    previousVersion: recorded?.version ?? null,
    previousCommit: recorded?.commit ?? null,
    updatedAt: (now ?? new Date()).toISOString(),
    source: sourceRoot,
    ...(Array.isArray(recorded?.envKeysSeen) ? { envKeysSeen: recorded.envKeysSeen } : {}),
    preservedModules: (report.customizedManaged ?? []).concat(report.unknownManaged ?? []).sort(),
  };
  fsLike.mkdirSync(nodePath.dirname(vf), { recursive: true });
  fsLike.writeFileSync(vf, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

// Build/dev junk that must never ship, even nested inside an otherwise-wholesale managed
// directory — e.g. engines/web/templates/phaser-vite/ ships its own package.json, and a
// user (or agent) may `npm install` / `vite build` / run Playwright in-tree. Matched as an
// exact path SEGMENT (folder name), not a substring, so "my-dist-notes/" is untouched.
export const DENIED_DIR_NAMES = new Set([
  "node_modules",
  "dist",
  "test-results",
  "playwright-report",
]);

// Committed build outputs the shipped runtime LOADS — exact paths, the only exceptions to the
// deny-list. playdreams-mcp/godot-bridge.mjs imports the Godot dispatch bundle; without it the
// unified server lists no godot_* tools and its migration probe can never pass.
export const SHIPPED_BUILD_OUTPUTS = new Set([
  ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs",
]);

export function isExcludedPath(relPath, { includeCodeTemplates = true, excludes = [] } = {}) {
  const p = relPath.replaceAll("\\", "/");
  if (p.split("/").some((seg) => DENIED_DIR_NAMES.has(seg)) && !SHIPPED_BUILD_OUTPUTS.has(p))
    return true;
  if (!includeCodeTemplates && p.startsWith(".playdreams/code-templates/")) return true;
  // Unit tests never ship. .playdreams/{scripts,hooks} enforce this by simply never listing
  // *.test.mjs in managed.files; a wholesale-copied directory (e.g. engines/, whose
  // unity/mcp-wrap/*.test.mjs must stay dev-only) needs the same rule applied structurally.
  if (p.endsWith(".test.mjs")) return true;
  // manifest managed.excludeDirectories — vendored subtrees deliberately not shipped
  // (the _bmad diet: unwired workflow families stay in the harness repo only).
  for (const ex of excludes) {
    const prefix = ex.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
    if (p.startsWith(prefix)) return true;
  }
  return false;
}

// "copy" (write/overwrite) · "skip" (seed present, preserve) · "refresh" (seed present
// but stale-stock → safe overwrite) · "decline" (project opted out — never write) ·
// "gitignore" / "gitleaks" (merge, even under force). seedDisposition (from classifySeed) is null for non-seed/absent
// files; force always overwrites.
// SEED_NEVER_REFRESH seeds always "skip" when present — project-owned, never clobbered.
export function copyDecision(
  relPath,
  {
    targetExists = false,
    force = false,
    seedDisposition = null,
    declined = false,
    managedScope = false,
    managedDisposition = null,
  } = {},
) {
  const p = relPath.replaceAll("\\", "/");
  // Checked FIRST, and independently of targetExists — a decline's whole job is to stop the
  // seed coming back after the project deleted it. force overrides so one command gets it back.
  if (declined && !force) return "decline";
  if (p === ".gitignore") return "gitignore";
  if (p === GITLEAKS_REL) return "gitleaks";
  if (SEED_IF_ABSENT.has(p) && targetExists && !force) {
    if (SEED_NEVER_REFRESH.has(p)) return "skip"; // project-owned: never refresh, even if stale-stock
    return seedDisposition === "stale-stock" ? "refresh" : "skip";
  }
  // Managed harness code, classified against stock-hashes.json. "stale-stock" returns "copy"
  // rather than "refresh" on purpose: "refresh" is the SEED vocabulary and feeds report.refreshed,
  // whose message says "auto-refreshed stale-stock SEEDS". A managed module moving to current is
  // an ordinary copy. Everything else preserves — including "unknown" (in scope, on disk, but
  // matching no historical hash), because the harness cannot prove it is unmodified (fail closed).
  if (managedScope && targetExists && !force && managedDisposition) {
    return managedDisposition === "stale-stock" ? "copy" : "skip";
  }
  return "copy";
}

// Append any harness ignore rule the file does not already carry, under the marker.
//
// Append-ONLY, deliberately: unlike replaceHarnessGitignoreSection (strip + re-append) this
// can never drop a line the project added inside the block. It exists because "the marker is
// present, therefore the block is current" was false — the block gains rules between releases,
// and a project that installed before one never received it. Concretely: `.playdreams/var/state/`
// shipped root-ANCHORED (a pattern with a slash is not matched in subdirectories), so every
// install predating the `**/` fix still lets a stray state dir be committed. `git check-ignore`
// answers per pattern, so a redundant older rule sitting beside the newer one is harmless.
export function topUpHarnessGitignore(existingText, engineLines = []) {
  const text = existingText == null ? "" : String(existingText);
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const missing = withoutOptedOut(harnessGitignoreLines(engineLines), have).filter(
    (l) => l.trim() !== "" && l !== HARNESS_GITIGNORE_MARKER && !have.has(l),
  );
  if (!missing.length) return text;
  const base = text.length && !text.endsWith("\n") ? text + "\n" : text;
  // The top-up carries the marker VERBATIM (no date, no suffix): stripHarnessGitignoreSection
  // matches the marker exactly, and it already handles more than one, so eject and
  // replace-block still remove every harness line. A decorated header would strand this one.
  return `${base}\n${HARNESS_GITIGNORE_MARKER}\n${missing.join("\n")}\n`;
}

// The attribute lines the harness needs in a project's OWN .gitattributes (the stock seed covers
// them with `*.jsonl merge=union`): the art registry log is tracked, and each worktree appends to it,
// so a union merge keeps both sides instead of conflicting (plan 2026-11-18 §9.5.5).
const UNION_ALL_JSONL = "*.jsonl merge=union";
// Committed reference images (art-refs.mjs) are content-addressed bytes: no EOL conversion, no diff.
export const HARNESS_GITATTRIBUTES_LINES = Object.freeze([
  ".playdreams/var/art/registry/events.jsonl merge=union",
  ".playdreams/var/art/refs/** binary",
]);

// Append-only top-up of a project's .gitattributes, modelled on topUpHarnessGitignore: only the
// missing lines, under the same verbatim marker; never drops or rewrites a project line.
export function topUpHarnessGitattributes(existingText) {
  const text = existingText == null ? "" : String(existingText);
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  // The stock seed's `*.jsonl merge=union` already covers every harness line.
  const missing = have.has(UNION_ALL_JSONL)
    ? []
    : HARNESS_GITATTRIBUTES_LINES.filter((l) => !have.has(l));
  if (!missing.length) return text;
  const base = text.length && !text.endsWith("\n") ? text + "\n" : text;
  return `${base}${base.length ? "\n" : ""}${HARNESS_GITIGNORE_MARKER}\n${missing.join("\n")}\n`;
}

// Add the harness ignore section (idempotent). A file with no marker gets the whole block;
// one that already has it gets only the rules it is missing (see topUpHarnessGitignore).
export function gitignoreWithHarnessSection(existingText, engineLines = []) {
  const text = existingText == null ? "" : String(existingText);
  if (text.includes(HARNESS_GITIGNORE_MARKER)) return topUpHarnessGitignore(text, engineLines);
  const base = text.length && !text.endsWith("\n") ? text + "\n" : text;
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  return base + withoutOptedOut(harnessGitignoreLines(engineLines), have).join("\n");
}

// Drop an optable harness rule whose negation (`!<rule>`) the project already carries: the
// project's opt-out, honoured wherever it sits (an engine switch re-appends the block AFTER it).
function withoutOptedOut(lines, have) {
  return lines.filter((l) => !(OPTABLE_RULES.has(l) && have.has(`!${l}`)));
}

// Remove the harness ignore block(s): the marker line, the contiguous non-blank
// lines under it, and any blank separators around it. CRLF-tolerant; preserves
// the user's own lines (before and after the block). Handles a duplicate marker.
export function stripHarnessGitignoreSection(existing) {
  const text = existing == null ? "" : String(existing);
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === HARNESS_GITIGNORE_MARKER) {
      while (out.length && out[out.length - 1].trim() === "") out.pop(); // drop the separator before it
      i++;
      while (i < lines.length && lines[i].trim() !== "") i++; // skip block lines
      continue; // for-loop i++ skips the trailing blank
    }
    out.push(lines[i]);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n+$/, "");
}

// Replace a stale harness block with the current one (strip old, append fresh).
// Use on UPDATE / migration — gitignoreWithHarnessSection alone is append-only
// and no-ops when the marker is already present, so it can't refresh the block.
export function replaceHarnessGitignoreSection(existing, engineLines = []) {
  return gitignoreWithHarnessSection(stripHarnessGitignoreSection(existing), engineLines);
}

// Content equality that works for BOTH the real fs (Buffer, byte-exact — correct
// for binary assets) and the test mock fs (string). Either null → not equal.
function sameContent(a, b) {
  if (a == null || b == null) return false;
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) return a.equals(b);
  return String(a) === String(b);
}
function readMaybe(fsLike, p) {
  try {
    return fsLike.readFileSync(p);
  } catch {
    return null;
  }
}

function walkFiles(fsLike, root, rel) {
  const abs = nodePath.join(root, rel);
  if (!fsLike.existsSync(abs)) return [];
  const out = [];
  for (const e of fsLike.readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...walkFiles(fsLike, root, childRel));
    else out.push(childRel.replaceAll("\\", "/"));
  }
  return out;
}

// A retired directory may contain both stock files and local work. Only descend into
// real directories, and only rmdir those emptied by stock deletions. Preview uses
// the same per-child decisions without mutating the tree.
function removeRetired({ fsLike, targetRoot, paths, stockHashes, report, dryRun }) {
  const seen = new Map();
  function visit(rel, checkParents = false) {
    if (seen.has(rel)) return seen.get(rel);
    const dst = nodePath.join(targetRoot, rel);
    let remove = false;
    try {
      if (checkParents) {
        let parent = targetRoot;
        for (const part of rel.split("/").slice(0, -1)) {
          parent = nodePath.join(parent, part);
          if (!fsLike.lstatSync(parent).isDirectory()) {
            report.kept.push(rel);
            return false;
          }
        }
      }
      const stat = fsLike.lstatSync(dst);
      if (stat.isDirectory()) {
        const children = fsLike.readdirSync(dst);
        const results = children.map((name) => visit(`${rel}/${name}`));
        remove = children.length > 0 && results.every(Boolean);
        if (remove && !dryRun) fsLike.rmdirSync(dst);
      } else if (stat.isFile() && Array.isArray(stockHashes?.[rel])) {
        remove = stockHashes[rel].includes(hashManaged(rel, fsLike.readFileSync(dst)));
        if (remove && !dryRun) fsLike.unlinkSync(dst);
      }
    } catch (err) {
      if (err?.code === "ENOENT") return true;
      remove = false;
    }
    seen.set(rel, remove);
    (remove ? report.removed : report.kept).push(rel);
    return remove;
  }
  // A parent and its children can both be listed. Visit the parent first so
  // preview and apply see the same children, even after the last file is gone.
  for (const path of [...paths].sort()) {
    const rel = path.replaceAll("\\", "/");
    if (
      !rel.split("/").some((part) => !part || part === "." || part === ".." || part.includes(":"))
    )
      visit(rel, true);
  }
  if (report.kept.length)
    console.log(`[install] kept retired paths (not proven stock): ${report.kept.join(", ")}`);
}

// Copy managed files/dirs from sourceRoot into targetRoot. Returns a report.
export function install({
  fsLike: baseFs = nodeFs,
  sourceRoot,
  targetRoot,
  includeCodeTemplates = true,
  force = false,
  dryRun = false,
  // Sidecars are the ONLY protection a customized file gets, so they are on by default.
  // Pass false to opt out — for callers that want a pure classification with no writes.
  writeSeedSidecars = true,
  // config.gameDir: shifts GAME_FACING_SEEDS into the engine project. NOTE the ordering
  // caveat — /new-game runs `game-dir.mjs --set Game` AFTER install, so on a genuinely
  // fresh project config still says "." here and the autoload lands at root; it is re-homed
  // on the next update, once config carries gameDir. --game-dir covers the deliberate path.
  gameDir = ".",
  // The project's engine. Omitted (undefined) → resolved from the target's config/scope-state.
  // Known: engine-foreign files are withheld and their stock copies removed (see the module
  // header) — pass a NEW engine here to switch. Explicit null = "unknown": every framework file
  // ships, every engine-tagged seed is suppressed.
  engine = undefined,
  // Injectable for tests; the default shells out to git and fails open (gitTrackedFiles).
  gitTracked = gitTrackedFiles,
  // The mcp-external migration (lib/mcp-external-migrate.mjs): undefined = on for the real
  // filesystem. `externalNpm` is the npm runner, injectable for tests.
  migrateExternal = undefined,
  externalNpm = undefined,
  // The install profile (lib/install-profile.mjs): undefined = the target's config.installProfile
  // (absent = "full", exactly as before); "art" ships only the art profile's file set.
  profile = undefined,
} = {}) {
  // The source checkout's optional private overlay (lib/private-overlay.mjs): its add-on files read
  // as if they sat at their mirrored paths, so they install like any other file. No overlay = baseFs.
  const fsLike = withOverlayFs(baseFs, sourceRoot);
  const targetEngine =
    engine === undefined ? resolveInstallEngine(fsLike, sourceRoot, targetRoot) : engine;
  // + the optional private overlay (lib/manifest-overlay.mjs): add-on files only some checkouts carry.
  const manifest = withManifestOverlay(
    JSON.parse(
      fsLike.readFileSync(
        nodePath.join(sourceRoot, ".playdreams", "template-manifest.json"),
        "utf8",
      ),
    ),
    sourceRoot,
    { fsLike },
  );
  const rels = [];
  for (const d of manifest.managed.directories || [])
    rels.push(...walkFiles(fsLike, sourceRoot, d.replace(/\/+$/, "")));
  for (const f of manifest.managed.files || []) rels.push(f);
  const excludes = manifest.managed.excludeDirectories || [];
  // The engine's TRACK (engines/<engine>/track.json — web only): replaced seed sources, the
  // commands it ships. null for godot/unity, which therefore install exactly as before.
  const track = readTrack(fsLike, sourceRoot, targetEngine);
  const targetConfig = readConfig(targetRoot, (p, enc) => fsLike.readFileSync(p, enc));
  // The PROFILE (full: unchanged; art: only its computed file set ships, its seeds replace stock).
  const plan = profilePlan({
    fsLike,
    sourceRoot,
    targetConfig,
    requested: profile,
    candidates: rels.filter((r) => !isExcludedPath(r, { excludes })),
  });

  // The target's own project.godot, so a game-facing seed lands on the res:// path the project
  // ACTUALLY registers rather than the manifest's guess. Absent/unreadable is normal (a fresh
  // install, a non-Godot project) and falls back to the manifest path — never an error.
  let projectGodot;
  try {
    projectGodot = fsLike.readFileSync(
      nodePath.join(targetRoot, gameDir || ".", "project.godot"),
      "utf8",
    );
  } catch {
    /* no engine project yet — resolveDest falls back to the manifest path */
  }
  const destOf = (rel) => resolveDest(rel, gameDir, { projectGodot });

  // Per-seed historical stock hashes (optional; absent → no auto-refresh, pure seed-if-absent).
  let seedHashes = {};
  try {
    seedHashes = JSON.parse(
      fsLike.readFileSync(nodePath.join(sourceRoot, SEED_HASHES_PATH), "utf8"),
    );
  } catch {
    /* none shipped */
  }

  // Managed harness-code hashes. null (not {}) when the source ships no manifest at all: a source
  // tree that PREDATES this feature is not evidence that everything is customized, so managed
  // classification stays OFF and the installer copies exactly as it always did. Present-but-empty
  // would mean "the feature is on and knows nothing", which fails closed on every file.
  let stockHashes = null;
  try {
    stockHashes = JSON.parse(
      fsLike.readFileSync(nodePath.join(sourceRoot, STOCK_HASHES_PATH), "utf8"),
    );
  } catch {
    /* pre-feature source — managed classification off */
  }
  // Per-file merge bases (lib/install-base-apply.mjs). Reads the target's record — or, for a
  // legacy target, its pre-update harness-version/template-manifest — BEFORE the loop overwrites them.
  const base = createBaseApply({
    fsLike,
    sourceRoot,
    targetRoot,
    stockHashes,
    seedHashes,
    hash: hashContent,
    inManagedHashScope,
  });

  // skipped = preserved state/non-eligible seeds; current = seed identical to new stock;
  // customized = user-edited seed (preserved, optionally sidecar'd as <file>.harness-new).
  // `copied` = files actually written (new or content-changed); `unchanged` = an
  // overwrite skipped because the target already had identical bytes. Splitting them
  // makes copied/dry-run reflect the REAL blast radius, not the raw write count.
  const report = {
    copied: [],
    unchanged: [],
    skipped: [],
    refreshed: [],
    current: [],
    customized: [],
    // settingsHooks = the harness-owned hook wiring merged into a customized .claude/settings.json
    // (null when the seed was absent, current, or force-copied — nothing to merge).
    settingsHooks: null,
    // declined = the project opted out (honored); declinedIgnored = listed but NOT a seed, so
    // shipped anyway; staleRootSeeds = a game-facing seed left at the repo root by an older
    // install, where the engine can't resolve it (reported, never deleted — install never deletes).
    declined: [],
    declinedIgnored: [],
    staleRootSeeds: [],
    // wrongEngineSeeds = an engine-tagged seed this project already has on disk that belongs to
    // a DIFFERENT engine (an older, engine-blind install put it there). Reported, never deleted —
    // install's never-deletes invariant holds, and removeIfPresent cannot express "only when the
    // engine differs" without also stripping it from the projects that legitimately need it.
    wrongEngineSeeds: [],
    // Engine-foreign files (lib/engine-files.mjs), known engine only: skipped = how many shipped
    // files were withheld; removed = target paths of stock copies deleted (a dry run lists what it
    // would delete); kept = copies left in place because they are not provably stock.
    engineForeignSkipped: 0,
    // profile = the install profile this run applied; profileForeignSkipped = shipped files it
    // withheld (full: the profile-owned ones; art: everything outside its set). Removals and kept
    // copies share the engineForeign buckets — the settling rule is the same.
    profile: plan.name,
    profileForeignSkipped: 0,
    engineForeignRemoved: [],
    engineForeignKept: [],
    // Managed harness CODE (as opposed to seeds), kept a separate class because it means
    // something different: a customized seed is expected and normal; a customized module means
    // the project has extended harness machinery and should decide deliberately.
    // customizedManaged = matched no historical stock hash but the file IS in stock-hashes.json;
    // unknownManaged = in scope and on disk but ABSENT from stock-hashes.json, so the harness
    // cannot prove it is unmodified (fail closed — preserved, not overwritten);
    // formattingOnly = the subset of customizedManaged whose only difference from the incoming
    // version is whitespace (report wording only — see differsOnlyInFormatting).
    customizedManaged: [],
    unknownManaged: [],
    formattingOnly: [],
    // How many in-scope managed files were actually PRESENT to classify. The denominator for
    // the updater's volume warning — using `copied` there would count all ~1331 shipped files
    // and make the percentage arm meaningless.
    managedInScope: 0,
    excluded: 0,
    gitignoreMerged: false,
    gitattributesMerged: false,
    gitleaksMerged: false,
    removed: [],
    kept: [],
    // retiredKept = a command this project no longer gets, left in place because it is
    // customized (a stock copy is removed and listed in `removed`).
    retiredKept: [],
    // Signing credentials this project ALREADY tracks. The ignore rules this run installs cannot
    // help them — see trackedCredentialPaths.
    trackedCredentials: [],
    // registeredAutoloads = `register` seeds this run added to project.godot's [autoload] block;
    // projectOwnedAutoloads = `register` seeds skipped because the project owns the name.
    registeredAutoloads: [],
    projectOwnedAutoloads: [],
    // Helper seeds (capture_flow.gd & co.) not installed: the project's own screenshot.gd does not use them.
    unusedHelpers: [],
    // Customized files settled against the recorded merge base, with NO sidecar: keptLocal = upstream
    // did not change it since the base; mergedClean = both sides changed, 3-way merged in place.
    // Deliberately NOT in customized/customizedManaged/unknownManaged (no sidecar exists for them).
    keptLocal: [],
    mergedClean: [],
    // mergeUnparsable = { file, error }: a clean 3-way merge refused because its result does not
    // parse (lib/merge-parse-check.mjs); the file keeps the project's bytes and gets a sidecar.
    mergeUnparsable: [],
    // alreadyMerged = the file already holds every upstream change since its base: kept, no sidecar.
    alreadyMerged: [],
    // backedUp = { file, backup }: an edited file outside the managed scopes, replaced after its
    // bytes were copied to `backup`. backupFailed = { file, error }: no copy, so not replaced.
    backedUp: [],
    backupFailed: [],
    // overlaid = a persona whose inline edits moved to .playdreams/var/<id>/persona.md.
    overlaid: [],
    // Sidecars the project resolved by hand and deleted since the last run: base advanced.
    handResolved: [...(base.handResolved ?? [])],
    // { file, servers }: user-added MCP servers moved out of a harness fragment (lib/mcp-user.mjs).
    mcpUserMoved: [],
    // The project's edited TIERS table, moved to config.json `routing` (lib/routing-convert.mjs).
    routerConversion: null,
  };
  // A file that WAS a seed keeps its history in seed-hashes.json until stock-hashes.json has it.
  const stockOf = (rel) => stockHashes?.[rel] ?? seedHashes[rel];
  // FIRST, before anything is copied: the router is a normal harness file, but the model choice a
  // project wrote into it is the project's.
  if (!isProfileForeign(ROUTER_REL, plan.name, plan.files))
    report.routerConversion = convertRouterTable({
      fsLike,
      sourceRoot,
      targetRoot,
      isStock: (text) =>
        [...(stockHashes?.[ROUTER_REL] ?? []), ...(seedHashes[ROUTER_REL] ?? [])].includes(
          hashContent(text),
        ),
      dryRun,
    });
  if (report.routerConversion?.config != null) {
    report.refreshed.push(CONFIG_REL);
    if (!dryRun) base.wrote(CONFIG_REL, report.routerConversion.config);
  }
  for (const l of routerConversionLines(report.routerConversion, { dryRun, replaced: force }))
    console.log(l);
  // BEFORE any managed file is copied: snapshot the external MCP packages the project has in
  // mcp-servers, seed + install them into the project-owned mcp-external, then (fresh install) seed
  // mcp-external from this checkout when the project has none.
  const extOpts = { fsLike, sourceRoot, targetRoot, dryRun, migrate: migrateExternal };
  report.mcpExternal = externalBeforeCopy({ ...extOpts, npm: externalNpm });
  const declinedSet = readDeclined(fsLike, targetRoot);
  // The path a `register` seed's autoload name points at when the project owns that name, else null.
  const isStockSeedAt = (seedRel, resPath) => {
    const text = readMaybe(fsLike, nodePath.join(targetRoot, gameDir || ".", resPath));
    if (text === null || text === undefined) return false;
    const h = hashContent(String(text));
    const src = nodePath.join(sourceRoot, seedRel);
    return (
      h === hashContent(fsLike.readFileSync(src, "utf8")) || (seedHashes[seedRel] ?? []).includes(h)
    );
  };
  const ownedAutoloadOf = (seedRel) =>
    projectOwnedAutoload(seedRel, projectGodot, {
      isStock: (resPath) => isStockSeedAt(seedRel, resPath),
    });
  const seenRel = new Set();
  const staged = [];
  const keptLocalSources = new Map();
  for (const rel of rels) {
    if (seenRel.has(rel)) continue;
    seenRel.add(rel);
    if (isExcludedPath(rel, { excludes })) {
      report.excluded++;
      continue;
    }
    const src = nodePath.join(sourceRoot, rel);
    if (!fsLike.existsSync(src)) continue;
    const relN = rel.replaceAll("\\", "/");
    // Only another engine (or another install profile) can use it: withhold it, and settle any copy
    // an older install left — removed when its bytes are a stock version (current source, stock- or
    // seed-hashes), else kept. A full install withholds only the profile-owned files.
    const profileForeign = isProfileForeign(relN, plan.name, plan.files);
    const foreign =
      profileForeign ||
      (isEngineForeign(relN, targetEngine, ENGINE_OWNER_OPTS) &&
        !forcedCommand(relN, targetConfig));
    const settle = (dests) =>
      settleForeignCopies({
        fsLike,
        targetRoot,
        dests,
        isStock: (_text, bytes) => {
          const h = hashManaged(relN, bytes);
          if ((seedHashes[relN] ?? []).includes(h) || (stockHashes?.[relN] ?? []).includes(h))
            return true;
          return h === hashManaged(relN, fsLike.readFileSync(src));
        },
        dryRun,
      });
    if (foreign) {
      if (profileForeign) report.profileForeignSkipped++;
      else report.engineForeignSkipped++;
      const settled = settle(isHarnessHomed(relN) ? [destOf(relN)] : [relN, destOf(relN)]);
      report.engineForeignRemoved.push(...settled.removed);
      report.engineForeignKept.push(...settled.kept);
      continue;
    }
    // --no-code-templates on an engine that CAN use the tree: just not copied (nothing removed).
    if (!includeCodeTemplates && isExcludedPath(rel, { includeCodeTemplates, excludes })) {
      report.excluded++;
      continue;
    }
    // Reached only with an UNKNOWN engine (a known one settled it above): tagged seeds fail
    // closed. Skip it, and name any copy already on disk — unproven engine, so never deleted.
    if (!seedAllowedForEngine(relN, targetEngine)) {
      for (const p of new Set([relN, destOf(relN)]))
        if (fsLike.existsSync(nodePath.join(targetRoot, p))) report.wrongEngineSeeds.push(p);
      report.excluded++;
      continue;
    }
    // A command that cannot work here (lib/listed-commands.mjs) is not installed; a STOCK copy an
    // older install left is removed, a customized one is kept and named.
    if (!shipsCommand(relN, { track, config: targetConfig, targetRoot, fsLike })) {
      report.excluded++;
      const settled = settle([relN]);
      report.removed.push(...settled.removed);
      report.retiredKept.push(...settled.kept);
      continue;
    }
    // The track's own bytes for this seed (web: its settings, slim CLAUDE.md, composed .mcp.json).
    const override =
      trackSource(fsLike, sourceRoot, targetEngine, track, relN) ??
      profileSource(fsLike, sourceRoot, plan, relN, composeMcp);
    const readSrc = (enc) => {
      if (override === null) return fsLike.readFileSync(src, enc);
      return enc ? override : Buffer.from(override);
    };
    // The project registers this autoload name at its OWN script: the name is the game's.
    const ownedAt = ownedAutoloadOf(relN);
    if (ownedAt) {
      report.projectOwnedAutoloads.push({
        seed: relN,
        autoload: GAME_FACING_SEEDS.get(relN).autoload,
        path: ownedAt,
      });
      continue;
    }
    // A helper seed ships only where the script it sits beside will use it (lib/helper-seeds.mjs).
    const anchor = GAME_FACING_SEEDS.get(relN)?.beside;
    if (anchor && !force) {
      const anchorAt = ownedAutoloadOf(anchor) ?? resolveDest(anchor, ".", { projectGodot });
      const text = readMaybe(fsLike, nodePath.join(targetRoot, gameDir || ".", anchorAt));
      const anchorDeclined = declinedSet.has(anchor) && SEED_IF_ABSENT.has(anchor);
      const anchorText = text === null ? null : String(text);
      const anchorStock = isStockSeedAt(anchor, anchorAt);
      if (!helperInUse({ helperRel: relN, anchorText, anchorDeclined, anchorStock })) {
        report.unusedHelpers.push(destOf(relN));
        continue;
      }
    }
    const destRel = destOf(relN);
    const dst = nodePath.join(targetRoot, destRel);
    // A binary never meets a merge base: nothing can merge it, so an edited one is always a sidecar.
    const binary = isBinaryPath(relN);
    const recorded = !binary && base.inScope(relN);
    const targetExists = fsLike.existsSync(dst);
    // A game-facing seed shifted into gameDir may ALSO exist at the root from an older
    // install. It is inert there — report it so the project can delete it; never delete it
    // here (install's never-deletes invariant is the one thing a report can't undo).
    if (
      !isHarnessHomed(relN) &&
      dst !== nodePath.join(targetRoot, relN) &&
      fsLike.existsSync(nodePath.join(targetRoot, relN))
    )
      report.staleRootSeeds.push(relN);
    // A declined path is only honored for SEED_IF_ABSENT: declining a framework module
    // (say .playdreams/scripts/paths.mjs) would brick the project with ERR_MODULE_NOT_FOUND.
    // Seeds are the only files a project is entitled to not want.
    const isDeclined = declinedSet.has(relN);
    const declined = isDeclined && SEED_IF_ABSENT.has(relN);
    if (isDeclined && !declined) report.declinedIgnored.push(relN);
    // A project's own .gitattributes first gets the harness lines it lacks (append-only, like the
    // .gitignore top-up); stock copies already cover them, so they stay byte-identical.
    if (relN === ".gitattributes" && targetExists && !force && !dryRun) {
      const had = String(fsLike.readFileSync(dst, "utf8"));
      const topped = topUpHarnessGitattributes(had);
      if (topped !== had) {
        fsLike.writeFileSync(dst, topped);
        report.gitattributesMerged = true;
      }
    }
    // For an eligible seed that already exists, classify it: stale-stock → safe refresh.
    let seedDisposition = null;
    // A track seed's bytes are the track file's: its history (stock-hashes keys the engines/ file)
    // is stock too, and it is the merge base's source — else every older track copy reads customized.
    const trackRel = override !== null ? trackSeedRel(track, targetEngine, relN) : null;
    const seedStockHashes =
      trackRel && seedHashes[relN]
        ? [...seedHashes[relN], ...(stockHashes?.[trackRel] ?? [])]
        : seedHashes[relN];
    if (seedStockHashes && targetExists && !force && SEED_IF_ABSENT.has(relN)) {
      seedDisposition = classifySeed(
        fsLike.readFileSync(dst, "utf8"),
        readSrc("utf8"),
        seedStockHashes,
      );
      if (
        seedDisposition === "stale-stock" &&
        base.choseOld(destRel, fsLike.readFileSync(dst, "utf8"))
      )
        seedDisposition = "customized";
    }
    // Managed harness code: classify before overwriting. Fail CLOSED, with two carve-outs that
    // are what keep "closed" from meaning "frozen":
    //   target ABSENT  -> fall through to copy. A genuinely new file this release has no history
    //                     and must install; refusing it would freeze the harness.
    //   manifest ABSENT (stockHashes === null) -> off entirely, copy as before.
    // In scope + on disk + no entry -> "unknown": preserved + sidecar'd + warned, never silently
    // overwritten. A generator that under-covers now produces loud noise instead of data loss.
    const managedScope = stockHashes !== null && inManagedHashScope(relN);
    let managedDisposition = null;
    let managedTargetText = null;
    let managedSourceText = null;
    if (managedScope && targetExists && !force) {
      report.managedInScope++;
      const entry = stockOf(relN);
      const encoding = binary ? undefined : "utf8";
      managedTargetText = fsLike.readFileSync(dst, encoding);
      managedSourceText = readSrc(encoding);
      managedDisposition = entry
        ? classifySeed(managedTargetText, managedSourceText, entry, relN)
        : "unknown";
      if (
        managedDisposition === "stale-stock" &&
        !binary &&
        base.choseOld(destRel, managedTargetText)
      )
        managedDisposition = "customized";
      // Its model choice is in config.json now: the file is replaced, after a backup.
      if (relN === ROUTER_REL && report.routerConversion?.converted)
        managedDisposition = "stale-stock";
    }
    const decision = copyDecision(rel, {
      targetExists,
      force,
      seedDisposition,
      declined,
      managedScope,
      managedDisposition,
    });
    if (decision === "decline") {
      report.declined.push(relN);
      continue;
    }
    if (decision === "skip") {
      const sidecar = () => {
        if (!writeSeedSidecars || dryRun) return;
        writeSidecar({
          fsLike,
          dst,
          data: readSrc(),
          destRel,
          theirs: theirsText ?? readSrc("utf8"),
          register: recorded ? base.registerPending : null,
        });
      };
      // A customized/unknown file first meets its recorded merge base: upstream unchanged since the
      // base → keep ours; ours unchanged → take upstream; both → 3-way merge. Only a conflict, or
      // no base at all, falls through to the sidecar below.
      const customizedSeed = !managedDisposition && seedDisposition === "customized";
      const needsBase =
        recorded &&
        (customizedSeed || managedDisposition === "customized" || managedDisposition === "unknown");
      const theirsText = needsBase ? (managedSourceText ?? readSrc("utf8")) : null;
      const oursText = !needsBase
        ? null
        : managedDisposition
          ? managedTargetText
          : fsLike.readFileSync(dst, "utf8");
      const bd = needsBase ? base.decide(destRel, trackRel ?? relN, oursText, theirsText) : null;
      // A clean merge whose result does not parse was refused: it lands as today's sidecar.
      if (bd?.parseError) report.mergeUnparsable.push({ file: relN, error: bd.parseError });
      // A pure user addition to an MCP fragment moves to mcp-user.json; upstream's file is taken.
      const moved =
        bd && !["keep-local", "take-upstream"].includes(bd.verdict) && isMcpFragment(relN)
          ? planUserMcpMove({
              fsLike,
              targetRoot,
              ours: oursText,
              base: bd.baseText,
              theirs: theirsText,
              baseHashes: [bd.baseHash, ...(stockHashes?.[relN] ?? [])],
              hash: hashContent,
            })
          : null;
      if (moved) {
        if (!dryRun) {
          fsLike.writeFileSync(nodePath.join(targetRoot, USER_MCP_REL), moved.userText);
          fsLike.writeFileSync(dst, theirsText);
          base.wrote(destRel, theirsText);
        }
        report.mcpUserMoved.push({ file: relN, servers: moved.servers });
        report.refreshed.push(relN);
        base.note(destRel, {
          baseHash: hashContent(theirsText),
          baseText: theirsText,
          diskHash: hashContent(theirsText),
        });
      } else if (bd?.verdict === "overlay") {
        // Persona edits move to the project overlay (lib/persona-overlay-migrate.mjs); agent.md
        // takes upstream's role layer. Staged like any write, so a held persona keeps both as-is.
        staged.push({
          rel: relN,
          relN,
          destRel,
          dst,
          data: theirsText,
          theirs: theirsText,
          bucket: "overlaid",
          onHold: () =>
            base.note(destRel, {
              baseHash: bd.baseHash,
              baseText: bd.baseText,
              diskHash: hashContent(oursText),
            }),
          after: () => {
            if (!dryRun && bd.changed) {
              const p = nodePath.join(targetRoot, bd.overlayRel);
              fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
              fsLike.writeFileSync(p, bd.overlay);
              base.wrote(bd.overlayRel, bd.overlay);
            }
            const h = hashContent(theirsText);
            base.note(destRel, { baseHash: h, diskHash: h });
          },
        });
      } else if (bd?.verdict === "keep-local") {
        // subsumed: the file already holds every upstream change since its base (already merged).
        report[bd.subsumed ? "alreadyMerged" : "keptLocal"].push(relN);
        keptLocalSources.set(relN, theirsText);
        base.note(destRel, {
          baseHash: hashContent(theirsText),
          baseText: theirsText,
          diskHash: hashContent(oursText),
        });
      } else if (bd?.verdict === "take-upstream" || bd?.verdict === "merged") {
        const out = bd.verdict === "merged" ? bd.content : readSrc();
        staged.push({
          rel: relN,
          relN,
          destRel,
          dst,
          data: out,
          theirs: theirsText,
          bucket: bd.verdict === "merged" ? "mergedClean" : "refreshed",
          // Held back: the file keeps the project's bytes, and with them its recorded base.
          onHold: () =>
            base.note(destRel, {
              baseHash: bd.baseHash,
              baseText: bd.baseText,
              diskHash: hashContent(oursText),
            }),
          after: () =>
            base.note(destRel, {
              baseHash: hashContent(theirsText),
              baseText: theirsText,
              diskHash: hashContent(String(out)),
            }),
        });
      } else if (managedDisposition) {
        if (bd?.baseHash)
          base.note(destRel, {
            baseHash: bd.baseHash,
            baseText: bd.baseText,
            diskHash: hashContent(oursText),
          });
        // The sidecar mechanism is reused verbatim (D8) — no .orig, no backup dir. Only the
        // report bucket differs, because the classes need different words to the user.
        if (managedDisposition === "current") {
          report.current.push(relN);
          if (recorded)
            base.note(destRel, {
              baseHash: hashContent(managedSourceText),
              diskHash: hashContent(managedSourceText),
            });
        } else {
          if (managedDisposition === "customized") {
            report.customizedManaged.push(relN);
            if (differsOnlyInFormatting(managedTargetText, managedSourceText, relN))
              report.formattingOnly.push(relN);
          } else report.unknownManaged.push(relN);
          sidecar();
        }
      } else if (seedDisposition === "current") {
        report.current.push(rel);
        if (recorded) {
          const h = hashContent(readSrc("utf8"));
          base.note(destRel, { baseHash: h, diskHash: h });
        }
      } else if (seedDisposition === "customized") {
        if (bd?.baseHash)
          base.note(destRel, {
            baseHash: bd.baseHash,
            baseText: bd.baseText,
            diskHash: hashContent(oursText),
          });
        report.customized.push(rel);
        sidecar();
      } else report.skipped.push(rel); // state seeds / non-eligible: preserved as-is
      // A preserved settings.json still gets the harness hook wiring merged in — the seed
      // contract protects the user's keys, not the hooks the harness ships.
      if (relN === SETTINGS_REL && !managedDisposition && seedDisposition !== "current")
        report.settingsHooks = mergeSettingsHooksFile({
          fsLike,
          sourceRoot,
          targetPath: dst,
          dryRun,
          engine: targetEngine,
          profile: plan.name,
        });
      continue;
    }
    if (decision === "gitignore") {
      const existing = fsLike.existsSync(dst) ? fsLike.readFileSync(dst, "utf8") : "";
      const engineLines = readEngineGitignoreFragment(fsLike, sourceRoot, targetEngine);
      const merged = gitignoreWithHarnessSection(existing, engineLines);
      if (merged !== existing) {
        if (!dryRun) {
          fsLike.mkdirSync(nodePath.dirname(dst), { recursive: true });
          fsLike.writeFileSync(dst, merged);
          base.wrote(destRel, merged);
        }
        report.gitignoreMerged = true;
      }
      continue;
    }
    // The secret-scan config: written where absent, the install-base allowlist merged into a
    // project's own config otherwise — its rules are never replaced (lib/gitleaks-config.mjs).
    if (decision === "gitleaks") {
      const existing = fsLike.existsSync(dst) ? String(fsLike.readFileSync(dst, "utf8")) : null;
      const merged = gitleaksWithInstallBaseAllowlist(existing, readSrc("utf8"));
      if (merged !== existing) {
        if (!dryRun) {
          fsLike.writeFileSync(dst, merged);
          base.wrote(destRel, merged);
        }
        report.gitleaksMerged = true;
      }
      continue;
    }
    // A plain "copy" whose target is already byte-identical is a no-op write — count
    // it as unchanged (a refresh is by definition a real change, so it's exempt).
    const data =
      relN === CONFIG_REL && targetExists
        ? keepRouting(readSrc(), readMaybe(fsLike, dst))
        : readSrc();
    const noteStock = () => {
      if (!recorded) return;
      const h = hashContent(String(data));
      base.note(destRel, { baseHash: h, diskHash: h });
    };
    if (decision === "copy" && targetExists && sameContent(data, readMaybe(fsLike, dst))) {
      report.unchanged.push(rel);
      noteStock();
      continue;
    }
    // Staged, not written: flushStagedWrites holds back an importer of a file kept at the
    // project's version (lib/install-held-group.mjs) and writes everything else.
    const prev = targetExists ? readMaybe(fsLike, dst) : null;
    const edited =
      prev != null &&
      ((relN === ROUTER_REL && report.routerConversion !== null) ||
        (!managedScope &&
          stockHashes !== null &&
          !SEED_IF_ABSENT.has(relN) &&
          inBackupScope(relN) &&
          classifySeed(prev, data, stockHashes[relN] ?? [], relN) === "customized"));
    staged.push({
      rel,
      backup: edited ? prev : null,
      relN,
      destRel,
      dst,
      data,
      theirs: data,
      bucket: decision === "refresh" ? "refreshed" : "copied",
      onHold: () => {
        if (!recorded || prev == null) return;
        const ph = hashContent(String(prev));
        base.note(destRel, { baseHash: ph, diskHash: ph });
      },
      after: () => {
        noteStock();
        // The offer an earlier update left beside the router is answered: its edits are a setting now.
        const offer = `${ROUTER_REL}.harness-new`;
        if (relN !== ROUTER_REL || !report.routerConversion?.converted) return;
        if (!fsLike.existsSync(nodePath.join(targetRoot, offer))) return;
        if (!dryRun) fsLike.rmSync(nodePath.join(targetRoot, offer), { force: true });
        report.removed.push(offer);
      },
    });
  }
  flushStagedWrites({
    staged,
    report,
    fsLike,
    targetRoot,
    destOf,
    dryRun,
    writeSidecars: writeSeedSidecars,
    base,
    groups: manifest.managed.groups,
    keptLocalSources,
    inScope: plan.files,
    version: manifest.templateVersion,
  });

  // The legacy-deps bridge: old launch paths keep working until the migration finishes.
  report.mcpExternal = externalAfterCopy(report.mcpExternal, extOpts);

  // Register the `register` seeds the project now holds as stock. Only where a project.godot
  // already exists (install never creates one — a fresh project registers on its next update), and
  // only for a file this run shipped or proved stock: a customized/declined/yielded one is not ours.
  if (projectGodot !== undefined) {
    const ours = new Set(
      [...report.copied, ...report.refreshed, ...report.current, ...report.unchanged].map((r) =>
        r.replaceAll("\\", "/"),
      ),
    );
    const { text: next, names } = withSeedAutoloads(projectGodot, (rel) => ours.has(rel));
    report.registeredAutoloads.push(...names);
    if (names.length && !dryRun) {
      fsLike.writeFileSync(nodePath.join(targetRoot, gameDir || ".", "project.godot"), next);
      base.wrote(nodePath.posix.join(gameDir || ".", "project.godot"), next);
    }
  }
  const noRecord = dryRun || !writeSeedSidecars; // finalize below writes no record then
  for (const line of [
    ...handResolvedLines(report.handResolved, "[update]", { dryRun: noRecord }),
    ...settledLines(report),
  ])
    console.log(line);
  // dryRun writes nothing; writeSeedSidecars:false is a pure classification run — no record either.
  if (!dryRun && writeSeedSidecars) {
    const err = base.finalize({ version: manifest.templateVersion ?? null });
    if (err)
      console.warn(
        `[install] could not record merge bases (${err}); next update falls back to sidecars`,
      );
  }
  for (const name of report.registeredAutoloads)
    console.log(`[install] registered the ${name} autoload in project.godot`);
  for (const o of report.projectOwnedAutoloads)
    console.log(
      `[install] note: this project registers its own ${o.autoload} (res://${o.path}); ${o.seed} was NOT installed.\n` +
        `          Harness skills and runners use ${o.autoload}'s ${GAME_FACING_SEEDS.get(o.seed).api} — give yours that.`,
    );
  for (const note of [
    unusedHelpersNote(report.unusedHelpers),
    hiddenCommandsLine(report, { dryRun }),
  ])
    if (note) console.log(note);

  removeRetired({
    fsLike,
    targetRoot,
    paths: manifest.managed.removeIfPresent ?? [],
    stockHashes,
    report,
    dryRun,
  });
  // Field-knowledge store files this release does not list move to a dated quarantine (moved, not deleted).
  report.quarantinedKnowledge = quarantineUnlistedKnowledge({
    fsLike,
    targetRoot,
    manifest,
    dryRun,
  });
  // The return path (Wave R4): map this project's sent lessons onto the decided records and
  // refusals this release ships; update-harness prints report.knowledgeReturn.line.
  if (!dryRun) report.knowledgeReturn = reconcileForInstall(targetRoot, fsLike);

  // Run here because install/update is the exact moment the credential rules reach a project —
  // and the only moment anything looks at whether they arrived too late. Warned from inside
  // install() rather than left to each caller's reporting: a security finding that only one of
  // the two callers happens to print is a finding that silently does not exist on the other path.
  report.trackedCredentials = trackedCredentialPaths(gitTracked(targetRoot, fsLike));
  if (report.trackedCredentials.length)
    console.warn(
      `[install] SECURITY: ${report.trackedCredentials.length} signing credential(s) are already TRACKED in git — ` +
        "the ignore rules just installed do NOT untrack them, and the file is in every clone of this history:\n" +
        report.trackedCredentials.map((p) => `          ${p}`).join("\n") +
        "\n          Treat each as COMPROMISED: reissue it, then `git rm --cached <path>` and commit.",
    );
  // An existing Unity game keeps the UI system it already uses (the harness default is UI Toolkit).
  // In install() so both the CLI and /update-playdreams-harness record it.
  if (targetEngine === "unity")
    report.unityUiSystem = recordUnityUiSystem({ targetRoot, dryRun, fsLike });
  // A harness skill this run brings in that overlaps a project's own local- skill: reported, never acted on.
  report.skillOverlaps = findOverlaps(targetRoot, report.copied, { fsLike, sourceRoot });
  if (!dryRun)
    recordOverlaps(targetRoot, report.skillOverlaps, {
      fsLike,
      version: manifest.templateVersion ?? null,
    });
  // The project's studio extensions against the studio this release ships, and its edited studio files.
  report.studio = studioReport({
    root: targetRoot,
    engine: targetEngine,
    sourceRoot,
    report,
    ships:
      !isProfileForeign(VERSIONS_REL, plan.name, plan.files) &&
      fsLike.existsSync(nodePath.join(sourceRoot, VERSIONS_REL)),
  });
  if (writeSeedSidecars) sayStudio(targetRoot, report.studio);
  return report;
}

// --- CLI ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const target = argv.find((a) => !a.startsWith("--"));
  const flag = (k) => argv.includes(k);
  const opt = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!target) {
    console.error(
      "usage: install-into.mjs <targetDir> [--engine godot|unity|web | --profile art] [--game-dir <d>] [--unity-dir <d>] [--no-code-templates] [--no-tools] [--no-trial] [--dry-run] [--force]",
    );
    process.exit(2);
  }
  const dryRun = flag("--dry-run");
  const force = flag("--force");
  const engine = opt("--engine");
  const sourceRootEarly = nodePath.resolve(
    nodePath.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
  );
  // --profile art: the art studio only, no engine (lib/install-profile.mjs). Spawned as its own
  // module so this file stays the engine installer; it calls install() with profile "art".
  if (opt("--profile") !== undefined || readConfig(nodePath.resolve(target))?.installProfile) {
    const { runProfileCli } = await import("./lib/install-profile-cli.mjs");
    const handled = await runProfileCli({
      argv,
      target: nodePath.resolve(target),
      sourceRoot: sourceRootEarly,
      install,
      writeHarnessVersion,
    });
    if (handled === 0) process.exit(0);
    if (handled !== null) process.exit(2); // runProfileCli's only refusal is USAGE
  }
  // --engine over an art install is the PROMOTION to a full install: the art seeds still stock are
  // dropped first so install() seeds the full ones, and installProfile is removed below.
  let leftProfile = null;
  if (engine && readConfig(nodePath.resolve(target))?.installProfile) {
    const { prepareProfileLeave } = await import("./lib/install-profile-cli.mjs");
    leftProfile = prepareProfileLeave({
      target: nodePath.resolve(target),
      sourceRoot: sourceRootEarly,
      dryRun,
    });
    for (const p of leftProfile.kept)
      console.log(
        `[install] note: ${p} was changed from the ${leftProfile.leaving} profile's — kept`,
      );
  }
  const unityDir = opt("--unity-dir");
  // The compileable game may live in a subdir so harness files don't bleed into it.
  // --game-dir is the general field; --unity-dir is the legacy alias (also sets gameDir).
  let gameDir = opt("--game-dir") || unityDir;
  const sourceRoot = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const targetRoot = nodePath.resolve(target);
  // An existing game NESTED one or two levels down (repo/game/project.godot) is found and recorded
  // as gameDir=<sub>, mode subdir. A root marker still wins (repo-root, below); several candidates
  // are never guessed between — listed with the exact command, and nothing is recorded.
  if (!gameDir && engine && gameDirMode(readConfig(targetRoot)) === "unset") {
    const loc = locateGame(nodeFs, targetRoot, { engine });
    if (loc.mode === "subdir") {
      gameDir = loc.gameDir;
      console.log(
        `[install] found the ${engine} project in ${gameDir}/ — recording gameDir ${gameDir}`,
      );
    } else if (loc.mode === "ambiguous") {
      console.warn(
        [
          `[install] ${loc.candidates.length} ${engine} projects below the target — not guessing; gameDir NOT recorded:`,
          ...loc.candidates.map((c) => `          ${c.dir}`),
          `          Re-run naming it: node .playdreams/scripts/install-into.mjs ${target} --engine ${engine} --game-dir ${loc.candidates[0].dir}`,
        ].join("\n"),
      );
    }
  }
  if (targetRoot === sourceRoot) {
    console.error("[install] target must differ from the harness source");
    process.exit(2);
  }
  // --engine wins; otherwise a re-install must not forget what the project already is.
  const effectiveEngine = engine || resolveInstallEngine(nodeFs, sourceRoot, targetRoot);
  if (!effectiveEngine) {
    console.error(`[install] ${targetRoot} declares no engine — pass --engine godot|unity|web`);
    process.exit(2);
  }
  const includeCodeTemplates =
    !flag("--no-code-templates") && includeCodeTemplatesFor(effectiveEngine);

  // A RE-install over an existing project must not forget the project's layout: fall back to
  // the target's own config.gameDir when --game-dir wasn't passed.
  const effectiveGameDir = gameDir || gameDirRel(readConfig(targetRoot));
  // A game already there (before this install wrote anything) is set up with /setup-game.
  const existingGame =
    detectEngine(nodeFs, nodePath.join(targetRoot, effectiveGameDir || ".")).engine !== "unknown";
  // The version for the EFFECTIVE engine (--engine or the project's own), from evidence read BEFORE
  // the install writes anything: the shared precedence (stored → detected → unset) over the
  // target's own config, never a seeded copy of the harness's.
  let versionPick = null;
  if (!dryRun && isKnownEngine(effectiveEngine)) {
    try {
      versionPick = resolveEngineSelection({
        root: targetRoot,
        engine: effectiveEngine,
        cfg: readConfig(targetRoot) ?? {},
        gameRoot: nodePath.join(targetRoot, effectiveGameDir || "."),
        env: process.env,
      });
    } catch (e) {
      versionPick = { error: e.message };
    }
  }
  const report = install({
    sourceRoot,
    targetRoot,
    includeCodeTemplates,
    force,
    dryRun,
    gameDir: effectiveGameDir,
    engine: effectiveEngine,
    migrateExternal: toolFlags(argv).migrateExternal, // --no-tools: no external-tool install at all
    // An explicit --engine is a FULL install (over an art install, the promotion).
    profile: engine ? "full" : undefined,
  });

  const cp = nodePath.join(targetRoot, ".playdreams", "config.json");
  if (!dryRun && versionPick && nodeFs.existsSync(cp)) {
    // The version lives under its engine (lib/engine-version.mjs): the target's own valid entry is
    // kept, else the detected one, else unset (no default; the neutral line, once). A seeded config
    // carries no other engine's entry. A below-floor version is refused, never dropped: config
    // stays as recorded and the install says so (the floor check in onboard is the gate).
    const before = nodeFs.readFileSync(cp, "utf8");
    const c = JSON.parse(before);
    const seeded = report.copied.includes(".playdreams/config.json");
    if (versionPick.error)
      console.error(`[install] ${versionPick.error} — config.json version left as recorded`);
    else {
      const base = seeded ? { ...c, engineVersions: {} } : c;
      const next = withEngineVersion(base, effectiveEngine, versionPick.version, {
        root: targetRoot,
      });
      if (versionPick.version === null) console.log(noVersionLine(effectiveEngine));
      const text = `${JSON.stringify(next, null, 2)}\n`;
      if (text !== before) nodeFs.writeFileSync(cp, text);
      const recorded = next.engineVersions?.[effectiveEngine] ?? null;
      fillLedgerEngineVersion(nodeFs, targetRoot, effectiveEngine, recorded);
    }
  }

  if (!dryRun && engine) {
    if (nodeFs.existsSync(cp)) {
      const c = JSON.parse(nodeFs.readFileSync(cp, "utf8"));
      c.engine = engine;
      delete c.installProfile; // an explicit --engine install is a full one
      if (unityDir) c.unityProjectDir = unityDir; // legacy Unity field (kept for back-compat)
      // The general field the runners resolve — recorded WITH its mode, so "." can no
      // longer mean both "this repo IS the game" and "nobody ever set it". An explicit
      // --game-dir is the deliberate answer; absent one, an engine project already at the
      // target root IS an onboarded repo-root game and is recorded as such. A target with
      // no engine project yet is left alone: /new-game records the choice at intake.
      // A freshly SEEDED config carries the harness source's own layout, never this target's.
      if (report.copied.includes(".playdreams/config.json")) {
        delete c.gameDir;
        delete c.gameDirMode;
      }
      if (gameDir) {
        Object.assign(c, setGameDir(c, gameDir));
      } else if (gameDirMode(c) === "unset" && detectEngine(nodeFs, targetRoot).engine === engine) {
        Object.assign(c, setGameDir(c, ".", { mode: "repo-root" }));
      }
      nodeFs.writeFileSync(cp, JSON.stringify(c, null, 2) + "\n");
    }
  }

  // A freshly seeded .mcp.json is the harness's own (Godot) composition: recompose it for the
  // engine just recorded, in the seeded config's layout. Track engines (web) recompose below.
  if (
    !dryRun &&
    engine &&
    report.copied.includes(".mcp.json") &&
    !readTrack(nodeFs, targetRoot, engine)
  ) {
    try {
      const composed = buildMcpConfig({ root: targetRoot });
      nodeFs.writeFileSync(
        nodePath.join(targetRoot, ".mcp.json"),
        `${JSON.stringify(composed, null, 2)}\n`,
      );
    } catch (e) {
      console.log(
        `[install] .mcp.json not recomposed (${e.message}) — run node .playdreams/scripts/mcp-build.mjs`,
      );
    }
  }

  if (!dryRun) writeHarnessVersion({ sourceRoot, targetRoot, report });

  let projected = false;
  if (!dryRun) {
    try {
      // --prune: the projection is engine-filtered (config.json.engine was just
      // set above), so a re-install over an older all-engine .claude/skills/
      // must also remove the other engines' now-stale generated skills.
      execFileSync(
        "node",
        [nodePath.join(targetRoot, ".playdreams", "scripts", "projection-build.mjs"), "--prune"],
        { stdio: "ignore" },
      );
      projected = true;
    } catch {
      /* run manually */
    }
  }
  // --engine <e> onto an engine with a track (web): a RE-install over an existing project also
  // switches the seeds install() never overwrites (.mcp.json, CLAUDE.md, a customized settings.json).
  // Spawned (the target's own copy, like projection-build above): engine-track imports this module.
  if (!dryRun && engine && readTrack(nodeFs, targetRoot, engine)) {
    try {
      execFileSync(
        "node",
        [
          nodePath.join(targetRoot, ".playdreams", "scripts", "engine-track.mjs"),
          engine,
          "--no-project",
        ],
        { stdio: "inherit" },
      );
    } catch {
      console.log(`[install] run manually: node .playdreams/scripts/engine-track.mjs ${engine}`);
    }
  }

  console.log(`[install] ${dryRun ? "DRY RUN — " : ""}target: ${targetRoot}`);
  console.log(
    `[install] copied ${report.copied.length}, unchanged ${report.unchanged.length}, refreshed ${report.refreshed.length}, preserved-existing ${report.skipped.length}, excluded ${report.excluded}` +
      `${report.gitignoreMerged ? ", .gitignore merged" : ""}${report.gitleaksMerged ? ", .gitleaks.toml merged" : ""}${engine ? `, engine=${engine}` : ""}${projected ? ", .claude projected" : ""}${report.removed.length ? `, removed ${report.removed.length}` : ""}`,
  );
  for (const line of overlapLines(report.skillOverlaps, "[install]")) console.log(line);
  if (report.refreshed.length)
    console.log(
      `[install] auto-refreshed stale-stock seeds (no local edits): ${report.refreshed.join(", ")}`,
    );
  if (report.skipped.length)
    console.log(`[install] preserved your existing (customized): ${report.skipped.join(", ")}`);
  // Sidecars are written by default now, so the CLI must name them — it was writing files it
  // never mentioned. Mirrors update-harness.mjs's REVIEW line.
  if (report.customized.length)
    console.log(
      `[install] REVIEW — your customized files were NOT changed; new versions saved alongside for you to diff/adopt: ${report.customized
        .map((f) => `${f}.harness-new`)
        .join(", ")}`,
    );
  for (const line of renderSettingsHooksReport(report.settingsHooks, "[install]"))
    console.log(line);
  if (report.customizedManaged.length)
    console.log(
      `[install] REVIEW — ${report.customizedManaged.length} harness module(s) you modified were NOT changed` +
        `${report.formattingOnly.length ? ` (${report.formattingOnly.length} differ only in formatting)` : ""}: ` +
        report.customizedManaged.map((f) => `${f}.harness-new`).join(", "),
    );
  if (report.unknownManaged.length)
    console.log(
      `[install] unverifiable (${report.unknownManaged.length}) — in a protected scope but absent from ${STOCK_HASHES_PATH},\n` +
        "          so the harness cannot prove they are unmodified. Preserved, not overwritten: " +
        report.unknownManaged.map((f) => `${f}.harness-new`).join(", "),
    );
  if (report.declined.length)
    console.log(`[install] declined (you opted out): ${report.declined.join(", ")}`);
  if (report.declinedIgnored.length)
    console.log(
      `[install] WARNING: ${DECLINED_PATH} lists non-seed path(s) — shipped anyway, declining a framework module would break the project: ${report.declinedIgnored.join(", ")}`,
    );
  // Only reachable for a seed this engine actually uses — a wrong-engine seed is skipped above,
  // so this Godot-autoload-semantics note never reaches a Unity or web project.
  for (const p of report.staleRootSeeds)
    console.log(
      `[install] note: ${p} also exists at the repo root, where the engine cannot resolve it\n` +
        `          (your game is in ${effectiveGameDir}/). It is inert — delete it when convenient.`,
    );
  for (const p of report.wrongEngineSeeds)
    console.log(
      `[install] note: ${p} belongs to another engine's lane; this project is` +
        ` ${effectiveEngine ?? "of an undetermined engine"}. It was NOT installed or updated —\n` +
        "          the existing copy is inert here and safe to delete.",
    );
  if (report.removed.length)
    console.log(`[install] removed orphaned: ${report.removed.join(", ")}`);
  if (report.engineForeignSkipped)
    console.log(
      `[install] withheld ${report.engineForeignSkipped} file(s) only another engine uses (engine=${effectiveEngine})`,
    );
  if (report.engineForeignRemoved.length)
    console.log(
      `[install] ${dryRun ? "would remove" : "removed"} engine-foreign (stock): ${report.engineForeignRemoved.length} file(s)`,
    );
  for (const p of report.engineForeignKept)
    console.log(`[install] kept engine-foreign (customized): ${p}`);
  if (report.retiredKept.length)
    console.log(
      `[install] note: not used in this project, kept because you changed them: ${report.retiredKept.join(", ")}`,
    );
  for (const line of migrationLines(report.mcpExternal, "[install]")) console.log(line);
  // D1: the project starts with its tools (what the user has, else the newest past the release age).
  const tools = runToolsStep(targetRoot, { dryRun, noTools: toolFlags(argv).noTools });
  let unityArtPending = false;
  if (effectiveEngine === "unity") {
    // Generated art must import with the right sprite settings: ship the import rules into the
    // Unity project (first import only; a project-edited rules file is kept).
    const art = installArtImport({ root: targetRoot, dryRun });
    const ui = report.unityUiSystem;
    if (ui?.status === "recorded")
      console.log(
        `[install] unityUiSystem: recorded ${ui.system} (the project's existing UI system)`,
      );
    if (ui?.note) console.log(`[install] note: ${ui.note}`);
    if (art.v.status === "pass") console.log(`[install] unity art import rules: ${art.v.detail}`);
    else unityArtPending = true;
  }
  // No sign-in and no question: the trial line (lib/install-sign-in.mjs), then the next steps.
  const trial = installTrialStep({ argv, dryRun });
  if (trial.warning) console.log(`[install] warning: ${trial.warning}`);
  const lines = nextStepLines({
    engine: effectiveEngine,
    trial,
    gitRepo: isGitRepo(targetRoot),
    existingGame,
    tools,
    unityArtPending,
    dryRun,
  });
  for (const line of lines) console.log(line);
  // Telemetry is on by default: say so, and how to turn it off (the first session start shows it on screen).
  try {
    for (const line of (await import("./telemetry-banner.mjs")).DISCLOSURE_LINES)
      console.log(line.replace("[PlayDreams]", "[install]"));
  } catch {
    /* a notice must never fail the install; the first session start shows it */
  }
}
