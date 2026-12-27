#!/usr/bin/env node
// /update-playdreams-harness — safe from-within-project harness updater.
// --source selects a local clone or GitHub HTTPS repo. --allow-unsigned skips
// publisher authentication for one run. --resolve also merges safe sidecars.
// Checks for a newer harness version, fetches it, and installs it via the existing
// safe install() core (seed-if-absent, auto-refresh, excludeDirectories, removeIfPresent)
// WITHOUT clobbering customized files: customized seeds + .mcp.json are preserved and
// their new versions written alongside as <file>.harness-new for the user to adopt.
// Git fetch sits behind an injected gitRunner so the logic is unit-testable offline.
// (Design rationale is recorded in the harness R&D log — dev-only, not shipped.)
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
// Namespace import, not `{ gameDirRel, projectEngine }`: projectEngine is NEWER than most installed
// projects, and a static NAMED import of an export the project's game-dir.mjs lacks is a link-time
// SyntaxError that bricks the very updater shipping the fix (the v1.66 bootstrap deadlock).
import * as gameDirMod from "./game-dir.mjs";
// Namespace import for the same reason: includeCodeTemplatesFor is newer than most installed
// projects, so it is feature-detected rather than named-imported (a missing named export is a
// link-time SyntaxError that would brick the updater on exactly the trees needing the fix).
import * as installInto from "./install-into.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { harnessCacheDir } from "./lib/harness-cache.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { overlapLines } from "./lib/skill-overlap.mjs";
// Namespace import: the gate's newer exports (evaluateCleanTree & co.) are feature-detected.
import * as cleanTree from "./lib/update-clean-tree.mjs";
import { runPostSteps } from "./lib/update-post-steps.mjs";
import { verifyAndStage } from "./lib/update-release.mjs";
import * as freshness from "./lib/update-source-freshness.mjs";
import { buildMcpConfig, MCP_FRAGMENT_PENDING } from "./mcp-build.mjs";

// resolve-sidecars.mjs is likewise newer than the projects this updater runs in. Load it
// defensively for the same reason as env-sync below: absent => --resolve degrades to a nudge.
let resolveSidecarsFns = null;
try {
  resolveSidecarsFns = await import("./resolve-sidecars.mjs");
} catch {
  /* pre-feature project — --resolve unavailable until the next update */
}

// env-sync is a NEWER module that a pre-fix project (installed before it was added to the
// manifest) may be missing. Load it DEFENSIVELY: a missing env-sync.mjs must degrade to
// "skip the .env reconcile", never brick the updater at import time — the updater is the
// self-healing path and MUST be able to run to deliver the very fix that ships the missing
// module (the v1.66 bootstrap deadlock: a static import of an unshipped module can't load).
let reconcileEnv;
try {
  ({ reconcileEnv } = await import("./env-sync.mjs"));
} catch {
  /* pre-fix project — .env reconcile skipped */
}
// Stray dev-directory cleanup (lib/stray-dev-dir.mjs): newer too, so loaded the same defensive way.
let cleanStrayDevDir = () => ({ action: "none" });
let strayDevDirLine = () => null;
try {
  ({ cleanStrayDevDir, strayDevDirLine } = await import("./lib/stray-dev-dir.mjs"));
} catch {
  /* pre-feature project — no stray-directory cleanup until the next update */
}

// The project-wide update lock and the mcp-external report lines — newer than most installed
// projects, so loaded defensively too: absent => the update runs unlocked, as it always did.
let acquireUpdateLock = null;
let migrationLines = () => [];
try {
  ({ acquireUpdateLock } = await import("./lib/update-lock.mjs"));
  ({ migrationLines } = await import("./lib/mcp-external-install.mjs"));
} catch {
  /* pre-feature project — no lock, no migration report until the next update */
}
// The summary's derived lines (lib/update-summary.mjs) — newer too; absent => the plain summary.
// The retired-repo list (lib/retired-repos.mjs) — newer too; absent => nothing is treated as retired.
let isRetiredRepo = () => false;
try {
  ({ isRetiredRepo } = await import("./lib/retired-repos.mjs"));
} catch {
  /* pre-feature project */
}
let summary = null;
try {
  summary = await import("./lib/update-summary.mjs");
} catch {
  /* pre-feature project */
}
let resolvedNames = null;
try {
  resolvedNames = await import("./lib/update-resolved-lines.mjs");
} catch {
  /* pre-feature project — the resolved count line alone */
}
// Base advance for --adopt (lib/base-advance.mjs) — newer too.
let baseAdvance = null;
try {
  baseAdvance = await import("./lib/base-advance.mjs");
} catch {
  /* pre-feature project — an adopt leaves the recorded base where it was */
}

// The engine track (lib/engine-track.mjs) is newer than most installed projects: loaded the same
// defensive way. Absent => no track is ever seen, i.e. the pre-track (Godot/Unity) behaviour.
let readTrack = () => null;
try {
  ({ readTrack } = await import("./lib/engine-track.mjs"));
} catch {
  /* pre-track project — every engine is treated as track-less until the next update */
}

// The stale .git/index.lock report and the held-group lines — newer too, loaded the same way.
let indexLockLines = () => [];
let heldGroupLines = () => [];
try {
  ({ indexLockLines } = await import("./lib/git-index-lock.mjs"));
  ({ heldGroupLines } = await import("./lib/import-group.mjs"));
} catch {
  /* pre-feature project */
}

// The studio downgrade check (lib/studio-downgrade-guard.mjs) — newer too, loaded the same way.
export let studioDowngradeStop = () => [];
try {
  ({ studioDowngradeStop } = await import("./lib/studio-downgrade-guard.mjs"));
} catch {
  /* pre-feature project */
}

// What an earlier update left behind (lib/update-held.mjs) — newer too, loaded the same way.
let trackedRecord = (record) => ({ record, line: null });
let heldFileLines = () => [];
let regenerateAfterMerge = () => {};
try {
  ({ trackedRecord, heldFileLines, regenerateAfterMerge } = await import("./lib/update-held.mjs"));
} catch {
  /* pre-feature project */
}

// The legacy default: a project whose tree has no .playdreams/update-source.json (installed before
// the stamp shipped) keeps following the private dev repo, exactly as before.
export const DEFAULT_HARNESS_REPO = "https://github.com/LeanEntropy/playdreams-harness.git";
// Which repo this distribution updates from — ONE stamped file. The dev tree ships the dev repo; the
// public export overwrites it with the public repo's stamp.
// It is a managed file, so every install/update copies the stamp of the tree it came from and an
// installed project keeps following whichever repo installed it.
export const UPDATE_SOURCE_FILE = ".playdreams/update-source.json";
const VERSION_FILE = ".playdreams/harness-version.json";
const REPORT_FILE = ".playdreams/var/state/update-report.json";
const looksGit = (s) =>
  !/^[a-z]:[\\/]/i.test(s) && (/^(?:[^/\\:]+:|git@|[/\\]{2})/i.test(s) || /\.git$/i.test(s));
const GITHUB_HTTPS = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+?(?:\.git)?$/;

// --- pure helpers (unit-tested) ---

/** The stamped update source of the tree at `root` → { repo, distribution, private }. A missing,
 * unreadable, invalid (only a github.com https URL is accepted) or RETIRED stamp → the legacy default.
 * Retired is per distribution (lib/retired-repos.mjs): a public stamp always keeps its own repo. */
export function readUpdateSource(root, { fsLike = nodeFs } = {}) {
  const s = readJson(fsLike, nodePath.join(root, UPDATE_SOURCE_FILE));
  if (s && typeof s.repo === "string" && GITHUB_HTTPS.test(s.repo) && !isRetiredRepo(s.repo, s)) {
    return {
      repo: s.repo,
      distribution: typeof s.distribution === "string" ? s.distribution : "unknown",
      private: s.private !== false,
    };
  }
  return { repo: DEFAULT_HARNESS_REPO, distribution: "legacy", private: true };
}

// A RETIRED recorded source or default (lib/retired-repos.mjs) reads as "not set"; the next successful
// update then records the source it really used, so harness-version.json stops carrying it.
// A public install (distribution "public") keeps its stamp and never falls back to the legacy default.
export function resolveSource(
  { sourceFlag, distribution, log = console.log } = {},
  recorded,
  defaultRepo = DEFAULT_HARNESS_REPO,
) {
  const d = { distribution };
  const fallback =
    isRetiredRepo(defaultRepo, d) || !GITHUB_HTTPS.test(defaultRepo)
      ? DEFAULT_HARNESS_REPO
      : defaultRepo;
  const stale = (u) =>
    isRetiredRepo(u, d) || (distribution === "public" && u === DEFAULT_HARNESS_REPO);
  const explicit = sourceFlag != null;
  const pick = explicit ? sourceFlag : recorded?.source;
  if (!explicit && (!pick || (typeof pick === "string" && stale(pick))))
    return { kind: "git", value: fallback };
  if (typeof pick === "string" && pick.trim() === pick && pick && !pick.startsWith("--")) {
    if (GITHUB_HTTPS.test(pick)) return { kind: "git", value: pick };
    if (!looksGit(pick)) return { kind: "local", value: pick };
  }
  if (explicit) {
    log(
      "[update] Invalid --source. Choose an https://github.com/owner/repo URL or a local clone. See docs/updating-and-removing.md § Signed updates.",
    );
    return null;
  }
  log(`[update] WARNING: ignoring invalid recorded source. Using ${fallback}.`);
  return { kind: "git", value: fallback };
}

export function compareVersions(installedCommit, sourceCommit, force) {
  if (force) return "update";
  return installedCommit && installedCommit === sourceCommit ? "up-to-date" : "update";
}

export function cleanlinessDecision({ isGit, dirty, force }) {
  if (!isGit) return "warn-go";
  if (!dirty) return "go";
  return force ? "go" : "block";
}

export function sourceLine(source, sourceFlag, recorded) {
  const origin =
    sourceFlag != null ? "explicit" : recorded?.source === source.value ? "recorded" : "stamped";
  return `[update] Source: ${source.value} (${origin})`;
}

// A fresh cache starts empty so we never download a moving branch just to discover tags.
export function fetchSource(
  source,
  cacheDir,
  { gitRunner, fsLike = nodeFs, log = console.log, ref },
) {
  if (source.kind === "local") return source.value;
  if (ref != null && !/^[\w][\w./-]*$/.test(ref)) throw new Error("Invalid --ref");
  const git = (...args) => gitRunner(args, cacheDir);
  if (fsLike.existsSync(nodePath.join(cacheDir, ".git"))) {
    // The machine-wide cache can serve different installations.
    git("remote", "set-url", "origin", source.value);
  } else {
    fsLike.mkdirSync(cacheDir, { recursive: true });
    git("init", "--quiet");
    git("remote", "add", "origin", source.value);
  }
  if (ref == null) {
    const tags = git("ls-remote", "--tags", "origin");
    const latest = freshness.latestRelease(freshness.releaseVersions(tags));
    if (latest) {
      log(`[update] Fetching release v${latest}.`);
      git("fetch", "--depth", "1", "origin", "tag", `v${latest}`);
    } else {
      log("[update] No release tag found. Falling back to main.");
      ref = "main";
    }
  }
  if (ref != null) git("fetch", "--depth", "1", "origin", ref);
  git("checkout", "--detach", "--force", "FETCH_HEAD");
  return cacheDir;
}

export function mcpNeedsSidecar(composed, current) {
  return JSON.stringify(composed) !== JSON.stringify(current);
}

// A shipped-but-not-loaded doctrine file is inert until the project runs /migrate-claude-md.
// A track engine (web) ships its own slim CLAUDE.md and no /migrate-claude-md: never nudge it.
export function doctrineNudge({ doctrinePresent, claudeMdImports, track = null }) {
  if (track || !doctrinePresent || claudeMdImports) return null;
  return "[update] → .playdreams/harness-doctrine.md shipped but not loaded — run /migrate-claude-md to adopt the split";
}

// The installer and the tree it installs from are two halves of ONE contract: the fetched
// manifest/seed-hashes are only meaningful to the fetched classifier. The static import at the
// top of this file resolves to "./" — i.e. THIS PROJECT'S OWN installed install-into.mjs — so
// running it against a freshly fetched source pairs an old installer with a new source. That is
// how every installer fix landed one release late: it shipped as inert data and first executed
// on the update AFTER the one that delivered it.
//
// So: load install/pruneObsoleteTemplates/buildMcpConfig from the FETCHED sourceRoot. Same
// reasoning as the env-sync guard above (:17-27) and the spawned projection-build below —
// run the NEW code, degrade to the old one, never brick.
export async function loadInstaller(sourceRoot, { log = console.log, importFn } = {}) {
  const local = {
    install: installInto.install,
    pruneObsoleteTemplates: installInto.pruneObsoleteTemplates,
    renderSettingsHooksReport: installInto.renderSettingsHooksReport ?? null,
    buildMcpConfig,
    scopes: installInto.MANAGED_HASH_SCOPES,
    from: "installed",
  };
  const imp = importFn || ((u) => import(u));
  try {
    const urlOf = (rel) => pathToFileURL(nodePath.join(sourceRoot, rel)).href;
    const mod = await imp(urlOf(".playdreams/scripts/install-into.mjs"));
    const mcpMod = await imp(urlOf(".playdreams/scripts/mcp-build.mjs"));
    if (
      typeof mod?.install !== "function" ||
      typeof mod?.pruneObsoleteTemplates !== "function" ||
      typeof mcpMod?.buildMcpConfig !== "function"
    )
      throw new Error("fetched installer is missing an expected export");
    return {
      install: mod.install,
      pruneObsoleteTemplates: mod.pruneObsoleteTemplates,
      // Newer than most installed projects: feature-detected, never required.
      renderSettingsHooksReport: mod.renderSettingsHooksReport ?? null,
      buildMcpConfig: mcpMod.buildMcpConfig,
      scopes: mod.MANAGED_HASH_SCOPES,
      from: "fetched",
    };
  } catch (e) {
    log(
      `[update] note: could not load the fetched installer (${e.message}) — using this project's installed one. ` +
        "Installer-level fixes in this release will take effect on the NEXT update.",
    );
    return local;
  }
}

// --- helpers (impure, thin) ---

const realGit = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// The SAME command without .trim(). realGit's trim is right for `rev-parse`/`status` but destroys
// file content: a `git show <rev>:<path>` base stripped of its trailing newline makes git merge-file
// see "\ No newline at end of file" on the last line and conflict where nothing conflicts.
// stderr piped, never inherited: the resolver probes paths a revision may lack, and git's raw
// `fatal: path … exists on disk, but not in <sha>` is an expected answer, not a message for the user.
const realGitRaw = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
function readJson(fsLike, p) {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
function safeGit(g, a, c) {
  try {
    return g(a, c);
  } catch {
    return null;
  }
}

// --- orchestration ---

// Projection, migrations and post-steps can write outside the installer report.
// Without --exclude-standard, --others includes ignored files too. Compare only
// metadata, never contents. Skip this scan in the normal case (ignored state).
function outsideIndex(gitRunner, cwd, fsLike) {
  const files = new Map();
  for (const p of gitRunner(["ls-files", "--others", "-z"], cwd).split("\0")) {
    if (!p || p === ".playdreams/var/tool-currency/update.lock") continue;
    const s = fsLike.lstatSync(nodePath.join(cwd, p));
    files.set(p, [s.ino, s.size, s.mtimeMs, s.ctimeMs].join("/"));
  }
  return files;
}

// Capture the index BEFORE the installer runs. Passing the cleanliness gate
// alone says nothing about unrelated untracked files or update-owned changes.
function rollbackCheck({ gitRunner, cwd, fsLike, porcelain, force }) {
  const uncertain =
    "[update] Git cannot restore ignored or untracked files. Could not verify Git tracking for this update.";
  if (
    typeof porcelain !== "string" ||
    safeGit(gitRunner, ["rev-parse", "--is-inside-work-tree"], cwd) !== "true"
  )
    return () =>
      "[update] Git cannot restore this update without a verified working tree. Use a backup.";
  if (force || porcelain.trim())
    return () =>
      `[update] ${force ? "--force was used" : "The tree already had changes"}. Git cannot restore prior uncommitted edits or ignored and untracked files. Review the diff before undoing changes.`;
  try {
    const tracked = new Set(gitRunner(["ls-files", "-z"], cwd).split("\0"));
    const before =
      tracked.has(VERSION_FILE) && tracked.has(REPORT_FILE)
        ? outsideIndex(gitRunner, cwd, fsLike)
        : null;
    return (writes) => {
      const missing = new Set(writes.filter((p) => !tracked.has(p)));
      if (!missing.size && before) {
        try {
          const after = outsideIndex(gitRunner, cwd, fsLike);
          for (const p of new Set([...before.keys(), ...after.keys()]))
            if (before.get(p) !== after.get(p)) missing.add(p);
        } catch {
          return uncertain;
        }
      }
      if (missing.size)
        return `[update] Git cannot restore ignored or untracked files, including ${[...missing].slice(0, 8).join(", ")}${missing.size > 8 ? " …" : ""}. Use a backup for those files.`;
      if (!before) return uncertain;
      return "[update] This update is reversible: git checkout -- .";
    };
  } catch {
    return () => uncertain;
  }
}

// Keep staged bytes alive through the last import and clean up on every exit.
export async function withUpdateStage(root, run) {
  let stage;
  try {
    return await run(() => (stage ??= makeProjectTempDir("pd-update-", { root })));
  } finally {
    if (stage) nodeFs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function runUpdate(opts = {}) {
  return withUpdateStage(opts.cwd ?? process.cwd(), async (createStage) => {
    const { reportRollback, ...result } = await runWithLock({ ...opts, createStage });
    if (reportRollback) {
      await opts.afterUpdate?.(result);
      reportRollback();
    }
    return result;
  });
}

// The whole update runs under the project-wide update lock (lib/update-lock.mjs) — the same lock a
// tool-currency apply/recover and the mcp-external migration take (the migration, inside the fetched
// installer, re-enters it). A dry run writes nothing and takes no lock; neither does a fake fs.
async function runWithLock(opts) {
  const { cwd = process.cwd(), fsLike = nodeFs, log = console.log, dryRun = false } = opts;
  if (dryRun || fsLike !== nodeFs || !acquireUpdateLock) return runUpdateLocked(opts);
  let lock;
  try {
    lock = acquireUpdateLock(cwd, { holder: "update-harness" });
  } catch {
    return runUpdateLocked(opts); // unwritable var/: never let the lock stop an update
  }
  if (lock.held) {
    const path = lock.path
      ? nodePath.relative(cwd, lock.path).replaceAll("\\", "/")
      : ".playdreams/var/tool-currency/update.lock";
    log(
      `[update] BLOCKED: another tool update holds ${path} (${lock.holder?.holder ?? "?"}, pid ${lock.holder?.pid ?? "?"}). Wait for it to finish. If you confirm no update is running, you can delete that file and retry.`,
    );
    return { ok: false, locked: true };
  }
  try {
    return await runUpdateLocked(opts);
  } finally {
    lock.release();
  }
}

async function runUpdateLocked(opts = {}) {
  const {
    cwd = process.cwd(),
    fsLike = nodeFs,
    gitRunner = realGit,
    log = console.log,
    sourceFlag = null,
    force = false,
    // --force bypasses the cleanliness block + the version check (its long-standing meaning).
    // Overwriting the project's OWN customizations is a separate, deliberately louder flag:
    // wiring --force through to install({force}) would make the routine dirty-tree escape
    // hatch silently destroy every customized file.
    adoptAll = false,
    // Run the 3-way sidecar resolver after the install and land only the EXACT verdicts.
    resolve = false,
    // Separate from gitRunner because gitRunner trims: the resolver reads file content via git.
    gitRawRunner = realGitRaw,
    dryRun = false,
    cacheDir = harnessCacheDir(),
    reconcileEnvFn = reconcileEnv,
    importFn,
    // lib/update-flow.mjs runs this on a copy of the project: { sourceRoot, version } of the release the
    // old updater already fetched and verified. The flow does the clean-tree check, the projection and
    // the import check itself.
    prepared = null,
  } = opts;
  const J = (p) => nodePath.join(cwd, p);

  // 1. locate self
  if (!fsLike.existsSync(J(".playdreams/template-manifest.json"))) {
    log(
      "[update] Not a harness project here (no .playdreams/template-manifest.json). Run this from a game project that has the harness installed.",
    );
    return { ok: false };
  }
  // 1b. A leftover .git/index.lock fails every git write later on: say so up front (never deleted).
  try {
    for (const l of opts.indexLockLinesFn?.(cwd) ?? (fsLike === nodeFs ? indexLockLines(cwd) : []))
      log(l);
  } catch {
    /* reporting only — never blocks the update */
  }

  // 2. The git cleanliness gate runs at 4c: its untracked half needs the update's write plan.
  // 3. resolve + fetch source
  const trackedVersion =
    readJson(fsLike, J(".playdreams/template-manifest.json"))?.templateVersion ?? null;
  const { record: recorded, line: rolledBack } = trackedRecord(
    readJson(fsLike, J(VERSION_FILE)),
    trackedVersion,
  );
  if (rolledBack) log(rolledBack);
  // The version this tree came FROM. A project installed before the installer wrote the marker has
  // none, so fall back to its own manifest — read now, before install() overwrites it. Display and
  // merge-base only: up-to-date still keys on recorded.commit (no commit known → not up to date).
  const fromVersion = recorded?.version ?? trackedVersion;
  const stamp = readUpdateSource(cwd, { fsLike });
  let source = resolveSource(
    { sourceFlag, distribution: stamp.distribution, log },
    recorded,
    stamp.repo,
  );
  if (!source) return { ok: false };
  // A RECORDED local clone behind the org repo's newest release is not used silently (I232).
  if (source.kind === "local" && !sourceFlag) {
    const orgReleases =
      opts.orgReleasesFn ?? (fsLike === nodeFs ? freshness.orgReleases : () => null);
    const at = nodePath.join(source.value, ".playdreams/template-manifest.json");
    const r = freshness.checkSourceFreshness({
      source,
      localVersion: readJson(fsLike, at)?.templateVersion ?? null,
      releases: orgReleases(stamp.repo),
      orgRepo: stamp.repo,
    });
    for (const l of r.lines) log(l);
    source = r.source;
  }
  log(sourceLine(source, sourceFlag, recorded));
  let fetchedRoot;
  try {
    const fetched = source.kind === "local" ? source.value : cacheDir;
    fetchedRoot = prepared
      ? fetched
      : fetchSource(source, cacheDir, { gitRunner, fsLike, log, ref: opts.ref });
  } catch (e) {
    log(
      stamp.private
        ? `[update] Can't reach the harness source (${e.message}). The repo is org-private — make sure your GitHub account has read access, or pass --source=<path to a local harness clone>.`
        : `[update] Can't reach the harness source (${e.message}). Check your network, or pass --source=<path to a local harness clone>.`,
    );
    return { ok: false };
  }

  // Nothing from the fetched tree runs on the no-op path.
  const sourceCommit = safeGit(gitRunner, ["rev-parse", "HEAD"], fetchedRoot);
  if (compareVersions(recorded?.commit, sourceCommit, force) === "up-to-date") {
    log(`[update] Already up to date (v${fromVersion ?? "?"}).`);
    try {
      const report = readJson(fsLike, J(REPORT_FILE));
      const gameDir = gameDirMod.gameDirRel(readJson(fsLike, J(".playdreams/config.json")));
      const held = resolveSidecarsFns?.findSidecars({ fsLike, root: cwd, report, gameDir }) ?? [];
      for (const l of heldFileLines(held)) log(l);
    } catch {
      /* reporting only */
    }
    return { ok: true, upToDate: true };
  }

  const allowUnsigned = opts.allowUnsigned === true;
  const verified = prepared
    ? { ok: true, ...prepared }
    : await verifyAndStage({
        fetchedRoot,
        cwd,
        fsLike,
        fromVersion,
        allowUnsigned,
        log,
        createStage: opts.createStage,
        isExcludedPath: installInto.isExcludedPath,
      });
  if (!verified.ok) return { ok: false };
  const { sourceRoot, version: toV } = verified;
  log(
    `[update] v${fromVersion ?? "?"} -> v${toV}${dryRun ? "  (DRY RUN — no changes written)" : ""}`,
  );

  // 4b. Run the FETCHED installer, not this project's installed one (see loadInstaller).
  const installer = await loadInstaller(sourceRoot, { log, importFn });
  // An older installer may not protect an edited studio file: stop before it runs.
  const stop = adoptAll
    ? []
    : studioDowngradeStop({ root: cwd, sourceRoot, scopes: installer.scopes, fsLike });
  for (const l of stop) log(l);
  if (stop.length) return { ok: false };

  // 5 (inputs). engine-aware install: install() withholds engine-foreign files and removes their
  // stock copies, lib/engine-files.mjs. The engine comes from config.json, then the
  // scope-state ledger; only the three supported names are trusted, a typo resolves to null. The
  // template rule then fails OPEN for an unknown engine — withholding files from an undetermined
  // project can break it outright, which is worse than shipping a tree it never reads.
  const cfg = readJson(fsLike, J(".playdreams/config.json"));
  const scopeState = readJson(fsLike, J(".playdreams/var/state/scope-state.json"));
  const engine = gameDirMod.projectEngine?.(cfg, scopeState) ?? cfg?.engine ?? null;
  const includeCodeTemplates = installInto.includeCodeTemplatesFor
    ? installInto.includeCodeTemplatesFor(engine)
    : engine !== "unity";
  const gameDir = gameDirMod.gameDirRel(cfg);
  const installOpts = { fsLike, sourceRoot, targetRoot: cwd, includeCodeTemplates, gameDir };
  Object.assign(installOpts, { writeSeedSidecars: true, force: adoptAll });
  if (prepared) installOpts.externalNpm = () => ({ ok: false, output: "runs after the update" });
  const destOf = (r) => installInto.resolveDest?.(r, gameDir) ?? r;

  // 4c. Clean-tree gate (lib/update-clean-tree.mjs): blocks on tracked changes the update did not
  // make and on untracked paths it would overwrite — never on other untracked material. A dry run
  // reports the verdict and still exits 0; --force reports it and proceeds.
  let porcelain = null;
  try {
    porcelain = gitRunner(["status", "--porcelain"], cwd);
  } catch {
    if (!dryRun)
      log("[update] WARNING: could not check Git status. Keep a backup of this project.");
  }
  if (porcelain !== null && !prepared) {
    const planWrites = () =>
      cleanTree.plannedWrites(installer.install({ ...installOpts, dryRun: true }), destOf);
    const verdict = cleanTree.evaluateCleanTree
      ? cleanTree.evaluateCleanTree({
          porcelain,
          root: cwd,
          hash: installInto.hashContent,
          fsLike,
          planWrites,
        })
      : {
          blocking: cleanTree
            .dirtyPaths(porcelain)
            .filter((p) => !cleanTree.isVolatile(p))
            .map((path) => ({ path, reason: "dirty" })),
        };
    const mode = dryRun ? "dry-run" : force ? "force" : "block";
    const lines =
      cleanTree.cleanTreeLines?.(verdict, mode) ??
      verdict.blocking.map((b) => `[update] ${mode}: ${b.path}`);
    for (const l of lines) log(l);
    if (mode === "block" && verdict.blocking.length)
      return { ok: false, blocking: verdict.blocking };
  }

  // 5. safe install
  const rollback = !dryRun && rollbackCheck({ gitRunner, cwd, fsLike, porcelain, force });
  const rootBefore = summary?.rootEntries(cwd, fsLike) ?? new Set();
  const report = installer.install({ ...installOpts, dryRun });

  // 5a. Migration: drop stale local template trees now served from the hosted catalog.
  const { pruned } = installer.pruneObsoleteTemplates({
    fsLike,
    sourceRoot,
    targetRoot: cwd,
    dryRun,
  });
  if (pruned.length) {
    log(
      `[update] pruned ${pruned.length} obsolete local template(s) now served from the hosted catalog: ${pruned.slice(0, 6).join(", ")}${pruned.length > 6 ? " …" : ""}`,
    );
  }
  // 5a2. A stray dev directory an early installer copied in: removed when it is exactly that copy,
  // otherwise reported (stray-dev-dir.mjs). Never blocks the update.
  try {
    const line = strayDevDirLine(cleanStrayDevDir(cwd, { fsLike, dryRun }));
    if (line) log(line);
  } catch {
    /* unreadable directory — leave it, the update proceeds */
  }

  // 5b. .env reconcile — append any config keys new in this version's refreshed .env.example,
  //     and carry the updated seen-baseline into the step-7 state write. The envSeen init is the
  //     error-path fallback: it preserves the prior baseline if reconcile throws. Never blocks an update.
  let envAppended = [];
  let envSeen = recorded?.envKeysSeen ?? null;
  if (reconcileEnvFn) {
    try {
      const envRes = reconcileEnvFn({ root: cwd, version: toV, fsLike, dryRun });
      envAppended = envRes.appended;
      envSeen = envRes.seen;
    } catch {
      /* malformed .env / no .env.example — skip, never block the update */
    }
  }

  // 5c. Reproject .claude/ from the just-updated canonical layer. The projection is
  // engine-filtered (config.json.engine), so a pre-filter install's all-engine
  // .claude/skills/ gets pruned down to this project's engine on first update.
  // Spawned (not imported) so the NEW projection-build that install() just copied
  // runs, not the old in-memory one. Defensive: a failure never blocks the update —
  // the drift gate will surface it with the fix.
  let reprojected = false;
  if (!dryRun && !prepared) {
    try {
      execFileSync("node", [J(".playdreams/scripts/projection-build.mjs"), "--prune"], {
        cwd,
        stdio: "ignore",
      });
      reprojected = true;
    } catch {
      /* reproject manually: node .playdreams/scripts/projection-build.mjs --prune */
    }
  }

  // 6. .mcp.json: recompose in memory; if it differs, write a sidecar — never overwrite
  let mcpSidecar = false;
  // A fragment sidecar blocks composing (buildMcpConfig refuses with a coded error whose message
  // says what to run) — reported in the summary, never swallowed.
  let mcpPending = null;
  try {
    const composed = installer.buildMcpConfig({ fsLike, root: cwd });
    const current = readJson(fsLike, J(".mcp.json"));
    if (mcpNeedsSidecar(composed, current)) {
      if (!dryRun)
        fsLike.writeFileSync(J(".mcp.json.harness-new"), JSON.stringify(composed, null, 2) + "\n");
      mcpSidecar = true;
    }
  } catch (e) {
    if (e?.code === MCP_FRAGMENT_PENDING) mcpPending = e.message;
    /* else: base/engine fragment not present yet — skip */
  }

  // 6b. Managed harness code the install classified as locally-modified. Kept separate from the
  // seed sidecars below: a customized seed is expected and normal, while a customized MODULE means
  // the project has extended harness machinery and should decide deliberately.
  const customizedManaged = report.customizedManaged ?? [];
  const unknownManaged = report.unknownManaged ?? [];
  const formattingOnly = report.formattingOnly ?? [];
  const preservedModules = customizedManaged.concat(unknownManaged).sort();

  // 7. record state
  if (!dryRun) {
    fsLike.writeFileSync(
      J(VERSION_FILE),
      JSON.stringify(
        {
          version: toV,
          // A one-run exception must never authorize the next no-op check.
          commit: allowUnsigned ? null : sourceCommit,
          // The version/commit this tree came FROM. That is the 3-way MERGE BASE the sidecar
          // resolver needs, and it is only knowable here — one line later it is overwritten.
          previousVersion: fromVersion,
          previousCommit: recorded?.commit ?? null,
          updatedAt: new Date().toISOString(),
          source: allowUnsigned ? recorded?.source || stamp.repo : source.value,
          envKeysSeen: envSeen ?? [],
          // What this update deliberately held back. Without it, `version: "1.97.0"` is a claim
          // the tree does not satisfy — these modules are still running the project's older code.
          // harness-status.mjs surfaces it in /game-status. (This file is gitignored, so it is local
          // inspectable state, not a committed artifact.)
          preservedModules,
        },
        null,
        2,
      ) + "\n",
    );
  }

  // 7b. Smoke-import gate. Preserving customized modules deliberately produces MIXED-VERSION
  // trees, and the hazard that creates is a preserved module importing a sibling that moved in
  // this release. Import every shipped .mjs in the INSTALLED tree (post-install, so it tests what
  // the project will actually run) and report failures. NEVER changes the exit code — the updater
  // must not become the thing that stops a project from updating. Loaded from the fetched source
  // for the same reason as loadInstaller, and defensively: absent module => gate simply skipped.
  let smokeReport = null;
  if (!dryRun && !prepared) {
    try {
      const url = pathToFileURL(
        nodePath.join(sourceRoot, ".playdreams/scripts/smoke-import.mjs"),
      ).href;
      const gate = await (importFn ? importFn(url) : import(url));
      // A step back leaves the newer release's modules in place, unmanaged now: hundreds of files, and
      // the gate would start one process for each. So it checks only what the older release manages.
      const older = summary?.compareVersion?.(toV, fromVersion) === -1;
      const manifest = older ? gate.readManifest?.(cwd) : null;
      const targets = manifest
        ? gate.smokeImportTargets(cwd).filter((p) => gate.isManagedModule(p, manifest))
        : undefined;
      smokeReport = gate.smokeImport(cwd, targets && { targets });
    } catch {
      /* pre-feature source or an unusable gate — never block the update */
    }
  }
  if (smokeReport?.failures.length) {
    log(
      `[update] WARNING: ${smokeReport.failures.length} harness module(s) failed to import after the update:`,
    );
    for (const f of smokeReport.failures) log(`  ${f.path} — ${f.message}`);
    log(
      "  If one of these is a module you customized, the update preserved YOUR version — and your\n" +
        "  version imports something this release moved. Diff it against its .harness-new sidecar.",
    );
  }

  // 7c. Machine-readable run report, for tooling and for a human comparing two updates.
  // .playdreams/var/state/ is already gitignored, so this adds no git noise.
  if (!dryRun) {
    try {
      const p = J(REPORT_FILE);
      fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
      fsLike.writeFileSync(
        p,
        JSON.stringify(
          {
            version: toV,
            at: new Date().toISOString(),
            copied: report.copied.length,
            unchanged: report.unchanged.length,
            refreshed: report.refreshed.length,
            customizedSeeds: report.customized,
            settingsHooks: report.settingsHooks ?? null,
            customizedManaged,
            formattingOnly,
            unknownManaged,
            heldWithDependency: report.heldWithDependency ?? [],
            backedUp: report.backedUp ?? [],
            backupFailed: report.backupFailed ?? [],
            declined: report.declined,
            engineForeignRemoved: report.engineForeignRemoved ?? [],
            engineForeignKept: report.engineForeignKept ?? [],
            smokeImport: smokeReport ?? { skipped: true },
          },
          null,
          2,
        ) + "\n",
      );
    } catch {
      /* reporting is never allowed to fail an update */
    }
  }

  // 7d. Autonomous sidecar resolution (--resolve). A 3-way merge against the version this tree came
  // FROM: exact verdicts (upstream-unchanged / project-unchanged / clean merge) land, everything
  // else stays as a sidecar for a human. Loaded from the FETCHED source for the same reason as
  // loadInstaller, and never allowed to fail the update. requireClean is false here on purpose —
  // step 2 already demanded a clean tree, so update+resolve is still ONE reviewable diff.
  let resolution = null;
  if (resolve && !dryRun) {
    try {
      const url = pathToFileURL(
        nodePath.join(sourceRoot, ".playdreams/scripts/resolve-sidecars.mjs"),
      ).href;
      let mod = null;
      try {
        mod = await (importFn ? importFn(url) : import(url));
      } catch {
        mod = resolveSidecarsFns;
      }
      const run = mod?.runResolveSidecars ?? resolveSidecarsFns?.runResolveSidecars;
      if (!run) throw new Error("resolve-sidecars.mjs unavailable");
      const res = run({
        root: cwd,
        argv: ["--apply-safe"],
        fsLike,
        // gitRawRunner, not gitRunner: the resolver reads FILE CONTENT through git, and realGit
        // trims — a base missing its trailing newline conflicts against every last line.
        gitRunner: gitRawRunner,
        requireClean: false,
        previousCommit: recorded?.commit ?? null,
        previousVersion: fromVersion,
        upstreamDir: fetchedRoot,
        out: { write: (s) => log(String(s).replace(/\n$/, "")) },
      });
      resolution = { applied: res.appliedFiles ?? [], residue: res.plan?.residue ?? [] };
    } catch (e) {
      log(`[update] --resolve unavailable (${e.message}) — sidecars left for manual review.`);
    }
  }

  // 8. report + restart reminder. `copied` = files that actually CHANGED (new or
  // different bytes); `unchanged` = overwrites skipped as byte-identical — so the
  // headline reflects the real blast radius, not the raw file count.
  const removedClause =
    summary?.removalClause(report, engine, { seedEngineTag: installInto.seedEngineTag }) ??
    `removed ${report.removed.length}`;
  log(
    `[update] changed ${report.copied.length}, unchanged ${report.unchanged.length}, refreshed ${report.refreshed.length}, up-to-date ${report.current.length}, preserved ${report.skipped.length}, ${removedClause}${reprojected ? ", .claude reprojected" : ""}`,
  );
  // Data-driven (lib/release-notices.json): notices for the versions crossed, env-key features.
  const notices = summary?.readNotices({ fsLike, sourceRoot }) ?? { notices: [], envKeys: {} };
  for (const l of summary?.releaseNoticeLines(fromVersion, toV, notices.notices) ?? []) log(l);
  const rootLine = summary?.newRootLine(
    rootBefore,
    [...report.copied, ...report.refreshed].map((r) => destOf(String(r).replaceAll("\\", "/"))),
  );
  if (rootLine) log(rootLine);
  // Files only another engine uses (lib/engine-files.mjs): stock copies removed, changed ones kept.
  // An installer without the buckets reports nothing.
  if (report.engineForeignRemoved?.length)
    log(
      `[update] ${dryRun ? "would remove" : "removed"} engine-foreign (stock): ${report.engineForeignRemoved.length} file(s)`,
    );
  for (const p of report.engineForeignKept ?? [])
    log(`[update] kept engine-foreign (customized): ${p}`);
  // A new harness skill overlapping a local- one (an installer without the field reports nothing).
  if (report.skillOverlaps) for (const line of overlapLines(report.skillOverlaps)) log(line);
  // The return path (Wave R7): what the owner decided about this project's lessons, once.
  if (report.knowledgeReturn?.line) log(report.knowledgeReturn.line);
  // The project-owned external MCP tree: seeded, migrated (versions kept), pending, or finished.
  for (const line of migrationLines(report.mcpExternal, "[update]")) log(line);
  // Sidecars --resolve already landed are GONE from disk; listing them as pending review would be
  // a lie. Filter every REVIEW block by what actually remains.
  // And a sidecar the resolver removed without "applying" it (a KEEP_LOCAL drop) is gone too: after
  // a real run every REVIEW line is computed from what is actually on disk now.
  const resolvedSet = new Set((resolution?.applied ?? []).map((a) => a.file));
  const sidecarOnDisk = (f) => dryRun || fsLike.existsSync(J(`${destOf(f)}.harness-new`));
  const pending = (list) =>
    (list ?? []).filter(
      (f) => !resolvedSet.has(String(f).replaceAll("\\", "/")) && sidecarOnDisk(f),
    );
  if (resolution) {
    log(
      `[update] resolved ${resolution.applied.length} sidecar(s) automatically (3-way merge); ${resolution.residue.length} left for review.`,
    );
  }
  // Files the project resolved by hand (sidecar deleted) are named with the auto-resolved ones.
  // The questions of an update from one command don't need them again.
  const handRows = (prepared ? [] : (report.handResolved ?? [])).map((file) => ({
    file,
    verdict: "HAND_RESOLVED",
  }));
  const namedRows = [...(resolution?.applied ?? []), ...handRows];
  for (const l of resolvedNames?.resolvedLines(namedRows) ?? []) log(l);
  // Harness hook wiring merged into a customized .claude/settings.json (old-shape tolerant: an
  // installer without the merge reports nothing here).
  if (report.settingsHooks && installer.renderSettingsHooksReport)
    for (const line of installer.renderSettingsHooksReport(report.settingsHooks, "[update]"))
      log(line);
  const sidecars = pending(report.customized)
    .concat(pending(mcpSidecar ? [".mcp.json"] : []))
    .map((f) => `${f}.harness-new`);
  // Files held back WITH a dependency kept at the project's version (lib/install-held-group.mjs).
  const heldGroup = new Map(
    (report.heldWithDependency ?? [])
      .filter((h) => pending([h.file]).length)
      .map((h) => [h.file, h]),
  );
  for (const l of heldGroupLines(heldGroup, "[update] REVIEW —")) log(l);
  if (sidecars.length)
    log(
      `[update] REVIEW — your customized files were NOT changed; new versions saved alongside for you to diff/adopt: ${sidecars.join(", ")}`,
    );
  const pendingManaged = pending(customizedManaged);
  if (pendingManaged.length) {
    const pendingFormatting = pending(formattingOnly);
    const semantic = pendingManaged.filter((f) => !pendingFormatting.includes(f));
    log(
      `[update] REVIEW — harness code you modified (${semantic.length} semantic, ${pendingFormatting.length} formatting-only) was NOT changed:`,
    );
    for (const f of pendingManaged) log(`    ${f}.harness-new`);
    if (semantic.length)
      log(
        `  ^ ${semantic.length} module(s) differ semantically — diff each one; an update you adopt blindly\n` +
          "    loses your change, one you ignore forever drifts from upstream.",
      );
    if (pendingFormatting.length)
      log(
        `  ^ ${pendingFormatting.length} differ only in whitespace/formatting. Did you run a formatter over .playdreams/?\n` +
          "    Adopt just those with: node .playdreams/scripts/update-harness.mjs --adopt-formatting-only",
      );
  }
  const pendingUnknown = pending(unknownManaged);
  if (pendingUnknown.length) {
    log(`[update] unverifiable (${pendingUnknown.length}):`);
    for (const f of pendingUnknown) log(`    ${f}.harness-new`);
    log(
      "  ^ in a protected scope but absent from .playdreams/stock-hashes.json, so the harness cannot\n" +
        "    prove they are unmodified. Preserved, not overwritten. If you did not edit them, report this.",
    );
  }
  // A stale stock-hash manifest and a heavily-diverged project look identical from here, and the
  // first is far likelier. Say so — but never stall: preservation is always the safe direction,
  // and stalling would brick the self-healing update path (the same reason loadInstaller degrades).
  const flagged = customizedManaged.length + unknownManaged.length;
  const inScopePresent = report.managedInScope ?? flagged;
  if (flagged > Math.max(25, Math.round(inScopePresent * 0.1)))
    log(
      `[update] WARNING: ${flagged} harness modules classified as locally-modified. That is unusually high\n` +
        "and more likely a stale stock-hash manifest than that many real customizations. Nothing was\n" +
        "overwritten. Before adopting any .harness-new file, report this.",
    );
  if (mcpPending)
    log(
      `[update] .mcp.json was NOT recomposed — an MCP fragment update is pending. To get the new MCP servers: ${mcpPending}`,
    );
  if (mcpSidecar)
    log(
      "[update] → .mcp.json: the post-update step adopts it automatically unless it would drop servers only your .mcp.json has; then: node .playdreams/scripts/mcp-resolve.mjs (dry-run), then --apply",
    );
  // NON-BLOCKING offer, printed only when sidecars actually remain and --resolve was not used.
  if (!resolution && (sidecars.length || pendingManaged.length || pendingUnknown.length))
    log(
      "[update] → most of these resolve deterministically: node .playdreams/scripts/resolve-sidecars.mjs (dry-run), then --apply-safe",
    );
  // A harness update ships .playdreams/harness-doctrine.md, but an un-migrated project's frozen
  // CLAUDE.md won't @import it yet — the file lands inert. Nudge once toward /migrate-claude-md.
  {
    const doctrinePresent = fsLike.existsSync(J(".playdreams/harness-doctrine.md"));
    let claudeMd = "";
    try {
      claudeMd = fsLike.readFileSync(J("CLAUDE.md"), "utf8");
    } catch {
      /* no CLAUDE.md in the target — treat as not importing */
    }
    const msg = doctrineNudge({
      doctrinePresent,
      claudeMdImports: claudeMd.includes("@.playdreams/harness-doctrine.md"),
      track: readTrack(fsLike, cwd, engine),
    });
    if (msg) log(msg);
  }
  // Tolerate an old-shape report: loadInstaller prefers the FETCHED installer, so a deliberate
  // downgrade (--source at an older checkout, e.g. incident recovery) runs an OLD install() whose
  // report predates these buckets. Guard exactly as step 6c does with `?? []` above.
  for (const l of summary?.mcpMovedLines(report.mcpUserMoved ?? []) ?? []) log(l);
  for (const p of report.declined ?? []) log(`[update] declined (you opted out): ${p}`);
  if ((report.declinedIgnored ?? []).length)
    log(
      `[update] WARNING: .playdreams/declined.json lists non-seed path(s) — shipped anyway, declining a framework module would break the project: ${report.declinedIgnored.join(", ")}`,
    );
  // "the engine cannot resolve it" is Godot-autoload semantics (res:// is rooted at project.godot),
  // and it was printed for every engine. ADVICE fails CLOSED: say it only when the engine is known
  // to be Godot; stay silent rather than assert something that may be false for this project.
  {
    const dir = gameDirMod.gameDirRel(cfg);
    for (const p of report.staleRootSeeds ?? [])
      if (engine === "godot")
        log(
          `[update] note: ${p} also exists at the repo root, where the engine cannot resolve it (your game is in ${dir}/). It is inert — delete it when convenient.`,
        );
    // A seed belonging to ANOTHER engine's lane, already on disk. install() no longer ships or
    // refreshes it; without this line the project is never told the leftover is inert.
    for (const p of report.wrongEngineSeeds ?? [])
      log(
        `[update] note: ${p} belongs to another engine's lane; this project is ${engine ?? "of an undetermined engine"}. It was NOT installed or updated — the existing copy is inert here and safe to delete.`,
      );
  }
  const envLine = envAppended.length
    ? (summary?.envKeyLine(envAppended, notices.envKeys) ??
      `[update] added ${envAppended.length} new config key(s) to .env — configure: ${envAppended.join(", ")}`)
    : null;
  if (envLine) log(envLine);
  function reportRollback() {
    const writes = [
      VERSION_FILE,
      REPORT_FILE,
      ...[...report.copied, ...report.refreshed].map((p) =>
        destOf(String(p).replaceAll("\\", "/")),
      ),
      ...report.removed,
      ...(report.engineForeignRemoved ?? []),
      ...pruned,
      ...[...report.customized, ...preservedModules].map((p) => `${destOf(p)}.harness-new`),
      ...(resolution?.applied ?? []).map((a) => a.file),
    ];
    if (mcpSidecar) writes.push(".mcp.json.harness-new");
    if (envAppended.length) writes.push(".env");
    if (report.gitignoreMerged) writes.push(".gitignore");
    if (report.gitleaksMerged) writes.push(".gitleaks.toml");
    if (report.mcpUserMoved?.length) writes.push(".playdreams/mcp-user.json");
    log(rollback(writes.map((p) => String(p).replaceAll("\\", "/"))));
  }
  log("[update] Restart Claude Code to load MCP/hook changes.");
  const more = { fromVersion, fetchedRoot, gameDir, previousCommit: recorded?.commit ?? null };
  return {
    ok: true,
    report,
    sidecars,
    rootBefore,
    reportRollback: dryRun ? null : reportRollback,
    more,
  };
}

// --- per-file adopt ---

// The lever --adopt-all never gave: adopt ONE file's sidecar. --adopt-all is all-or-nothing and
// destroys every customization at once, so a project with one formatting drift and one real
// extension had no safe move. Explicit paths only — no classification, no guessing.
export function adoptSidecars({
  cwd = process.cwd(),
  fsLike = nodeFs,
  paths = [],
  dryRun = false,
  log = console.log,
  gitRunner = realGit,
} = {}) {
  const adopted = [];
  const advanced = [];
  const missing = [];
  const removedTracked = [];
  // A sidecar can have been COMMITTED by an earlier update (*.harness-new is not in the shipped
  // ignore block), and removing a tracked file shows up as a deletion in the next commit. Say so.
  let tracked = new Set();
  try {
    tracked = new Set(
      gitRunner(["ls-files", "-z", "--", "*.harness-new"], cwd)
        .split("\0")
        .filter(Boolean)
        .map((p) => p.replaceAll("\\", "/")),
    );
  } catch {
    /* not a git repo, or no tracked sidecars — nothing to warn about */
  }
  for (const raw of paths) {
    const rel = String(raw)
      .replaceAll("\\", "/")
      .replace(/\.harness-new$/, "");
    const side = nodePath.join(cwd, `${rel}.harness-new`);
    if (!fsLike.existsSync(side)) {
      missing.push(rel);
      continue;
    }
    if (!dryRun) {
      const theirs = fsLike.readFileSync(side);
      fsLike.writeFileSync(nodePath.join(cwd, rel), theirs);
      fsLike.rmSync(side, { force: true });
      advanced.push({ rel, theirs: String(theirs), onDisk: String(theirs) });
    }
    if (tracked.has(`${rel}.harness-new`)) removedTracked.push(`${rel}.harness-new`);
    adopted.push(rel);
  }
  // The adopted bytes ARE upstream's: they become each file's recorded base (blob-free).
  try {
    if (advanced.length)
      baseAdvance?.advanceBase(cwd, advanced, { fsLike, hash: installInto.hashContent });
  } catch (e) {
    log(`[update] WARNING: could not update the install-base record (${e.message}).`);
  }
  for (const p of adopted)
    log(
      dryRun
        ? `[update] would adopt ${p} and remove ${p}.harness-new`
        : `[update] adopted ${p} (its .harness-new sidecar is gone)`,
    );
  for (const p of missing) log(`[update] no .harness-new sidecar for ${p} — nothing to adopt`);
  if (removedTracked.length)
    log(
      dryRun
        ? `[update] NOTE: would remove tracked sidecar(s): ${removedTracked.join(", ")}`
        : `[update] NOTE: ${removedTracked.length} removed sidecar(s) were TRACKED in git and will show as deletions in your next commit: ${removedTracked.join(", ")}`,
    );
  return { adopted, missing, removedTracked };
}

// The `formattingOnly` bucket install() already computes: same code, different whitespace. Adopting
// it loses nothing semantic, so it is the one class that can be batch-adopted without judgment.
export function formattingOnlyPaths({ cwd = process.cwd(), fsLike = nodeFs } = {}) {
  const r = readJson(fsLike, nodePath.join(cwd, ".playdreams/var/state/update-report.json"));
  return (r?.formattingOnly ?? []).map((p) => String(p).replaceAll("\\", "/"));
}

// --- CLI ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (k) => argv.includes(k);
  const opt = (k) => {
    const i = argv.findIndex((a) => a === k || a.startsWith(k + "="));
    if (i < 0) return null;
    return argv[i].includes("=") ? argv[i].split("=").slice(1).join("=") : argv[i + 1];
  };
  if (flag("--help") || flag("-h")) {
    console.log(
      [
        "usage: update-harness.mjs [--dry-run] [--force] [--resolve] [--adopt <path>]",
        "                          [--adopt-formatting-only] [--adopt-all] [--source=<path-or-url>]",
        "                          [--allow-unsigned]",
        "  --source <path-or-url>    local clone or https://github.com/owner/repo (verified and logged)",
        "  --allow-unsigned          skip publisher signature for this run only (owner only). Checks hashes when a manifest exists.",
        "                            Also the only way to downgrade to an older release (warns, names both versions).",
        "                            See docs/updating-and-removing.md § Signed updates.",
        "  --dry-run                 report what would change; write nothing",
        "  --force                   update even on a dirty tree / when already on this commit",
        "  --resolve                 after the update, 3-way-merge the .harness-new sidecars and land",
        "                            only the EXACT verdicts; the rest is left for you",
        "  --adopt <path>            adopt one sidecar (repeatable). Add --dry-run to preview.",
        "  --adopt-formatting-only   adopt every sidecar whose only diff is whitespace. Does not update.",
        "                            Both modes accept --dry-run and skip the harness update.",
        "  --adopt-all               overwrite ALL your customizations with the incoming versions (destructive)",
      ].join("\n"),
    );
    process.exit(0);
  }
  // --adopt / --adopt-formatting-only are standalone MODES: they act on the sidecars a previous
  // update already left behind, and never run an update themselves.
  const adoptTargets = argv.flatMap((a, i) =>
    a === "--adopt" && argv[i + 1] && !argv[i + 1].startsWith("--")
      ? [argv[i + 1]]
      : a.startsWith("--adopt=")
        ? [a.slice("--adopt=".length)]
        : [],
  );
  if (flag("--adopt-formatting-only")) adoptTargets.push(...formattingOnlyPaths({}));
  if (adoptTargets.length || flag("--adopt-formatting-only")) {
    const dryRun = flag("--dry-run");
    const { adopted } = adoptSidecars({ paths: adoptTargets, dryRun });
    if (!dryRun) regenerateAfterMerge(process.cwd(), adopted);
    console.log(`[update] ${dryRun ? "would adopt" : "adopted"} ${adopted.length} sidecar(s).`);
    process.exit(0);
  }
  const res = await runUpdate({
    dryRun: flag("--dry-run"),
    force: flag("--force"),
    adoptAll: flag("--adopt-all"),
    resolve: flag("--resolve"),
    sourceFlag: opt("--source") ?? (flag("--source") ? "" : null),
    ref: opt("--ref") ?? (flag("--ref") ? "" : null),
    allowUnsigned: flag("--allow-unsigned"),
    afterUpdate: runPostStepsAndReport,
  });
  // After a real update the new scripts are in place: the layout migration, then the pd-gdk one.
  function runPostStepsAndReport(res) {
    runPostSteps();
    // Root entries the post-update steps created (e.g. .codex/config.toml from mcp-build).
    const before = res.rootBefore ?? new Set();
    const announced = new Set(
      (cleanTree.plannedWrites?.(res.report) ?? []).map((p) => p.split("/")[0]),
    );
    const line = summary?.rootAddedSince(process.cwd(), before, { announced });
    if (line)
      console.log(
        line.replace("new at the project root", "post-update steps added at the project root"),
      );
  }
  process.exit(res.ok ? 0 : 1);
}
