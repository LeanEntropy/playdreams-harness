// IS THE GAME DIRECTORY SELF-CONTAINED? Prove it, then fix it if not.
//
// The invariant: copy the game directory alone to another location, with no harness
// present, and it still compiles and runs. This tool answers that three ways, in
// increasing strength:
//
//   1. SCAN (always, cheap) — every escaping reference in the tree, every harness file
//      inside it, and whether the game root swallows the harness. Static, whole-tree,
//      no engine needed. Same rules the write-time gate uses (game-containment.mjs), so
//      what the gate blocks and what the doctor reports can never diverge.
//   2. MOVE TEST (`--prove`) — THE REAL PROOF, and the reason the scan is not the last
//      word: copy the game dir to a temp location with NO harness anywhere near it, and
//      run the engine against the copy. Godot imports AND BOOTS headless (the boot is the
//      part that resolves ext_resource paths — see prove()); web installs and builds.
//      A reference the scan's extractors never thought to look for still fails here.
//   3. MIGRATION (`--fix`) — relocate a non-portable game, then run 1 and 2 on the result.
//
// The write-time gate stops new violations; none of that helps the project that is
// already wrong, and one exists today: a `project.godot` at a repo root that also holds
// `.playdreams/`, so the game cannot be lifted out at all. This is the other half.
//
// THE MIGRATION IS THE RISKY PART, so it is the part that is checked:
//   - `git mv`, never a plain rename. A plain move records a delete + an untracked
//     working copy; forty tracked art files (an approved icon master among them) once
//     survived a move only as untracked residue, one disk failure from gone
//     (harness insight #113). `git mv` keeps the index entry regardless of .gitignore.
//   - TRACKING IS VERIFIED, not assumed: the tracked set is captured BEFORE the move
//     and every previously-tracked file must be tracked at its NEW path afterwards.
//     (A blanket disk-vs-index diff would also flag files that were untracked all
//     along — build output, local scratch — so it is not the check that matters.)
//   - THE MOVED ENTRYPOINT IS RUN. Relative-path breakage is invisible to text search
//     (harness insight #114): a Godot project whose main scene no longer resolves
//     still greps clean. So the doctor launches the relocated project headless and
//     reports the exit status. When it CANNOT run it (no engine binary, Unity's editor
//     requirement, an unbuilt web tree) it reports SKIPPED and says what to run by
//     hand — never a pass.
//
// Dry run by default. `--fix` is the only thing that moves a byte.
//
// Usage:
//   node .playdreams/scripts/game-dir-doctor.mjs [--root <p>] [--json]
//   node .playdreams/scripts/game-dir-doctor.mjs --prove [--game <dir>]   # the move test
//   node .playdreams/scripts/game-dir-doctor.mjs --fix [--to Game] [--no-verify] [--keep <entry,...>]
//   (--keep: root entries the user deselected from the move; they stay where they are)

import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodeOs from "node:os";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectEngine, ENGINE_MARKERS } from "./engine-detect.mjs";
import {
  escapingReferences,
  fileIsReferenceBearing,
  gameRootSwallowsHarness,
  harnessArtifactInside,
  nameVerdict,
} from "./game-containment.mjs";
import {
  gameDirMode,
  gameDirRel,
  normalizeDir,
  placementAction,
  projectEngine,
  readConfig,
  readScopeState,
  setGameDir,
} from "./game-dir.mjs";
// The installer owns the game-facing seed list (with its engine/autoload metadata); re-homing
// reads it from there rather than keeping a second copy that could drift.
import { GAME_FACING_SEEDS } from "./install-into.mjs";
import { execFileSync, spawnSyncCmd } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { isHarnessHomed } from "./lib/harness-home.mjs";
import { buildDist } from "./web-run-util.mjs";

const GAME_FACING_SEED_PATHS = [...GAME_FACING_SEEDS.keys()];

const HARNESS_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");

// Root entries that are NEVER the game — harness installation, vendored code, VCS and
// tooling infrastructure, and the harness's own out-of-game outputs. Everything else at
// a repo root belongs to the game and moves with it.
//
// The .playdreams/** entries are not guessed: they are the top-level segments of
// template-manifest.json's managed tree, read at runtime so this list cannot drift from
// what the installer actually owns.
const INFRA_ROOTS = new Set([
  ".git",
  "node_modules",
  "docs",
  "screenshots",
  "harness-dev",
  "prototypes",
  "dev",
  ".playdreams",
  ".claude",
  "_bmad",
  "CLAUDE.md",
  "AGENTS.md",
  "MEMORY.md",
]);

// Node tooling at a repo root belongs to the REPO, not to a Godot/Unity game — but for
// the WEB engine `package.json` IS the project marker, so this list is engine-conditional.
const NODE_TOOLING = [
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "biome.json",
  "biome.jsonc",
  "tsconfig.json",
  ".npmrc",
];

// Engine caches/config that DO belong to the project and must travel with it, even
// though they are dot-entries (which are otherwise treated as repo tooling below).
const ENGINE_DOT_ENTRIES = new Set([".godot", ".import", ".gdignore", ".gitattributes"]);

// Is a repo-root entry part of the game? Three exclusions, none of them taste:
//   - it is harness-owned or repo infrastructure (below, incl. the real manifest);
//   - it is a dot-entry that is not a known engine cache (.vscode, .github, .superpowers,
//     .env — repo tooling by construction, and a game never needs one to compile);
//   - it is a root-level Markdown file (README/CHANGELOG/docs — never compiled).
export function isGameEntry(name, owned) {
  if (owned.has(name)) return false;
  if (name.startsWith(".") && !ENGINE_DOT_ENTRIES.has(name)) return false;
  if (/\.md$/i.test(name)) return false;
  return true;
}

export function harnessOwnedRoots(root = HARNESS_ROOT, fsLike = nodeFs, engine = null) {
  const out = new Set(INFRA_ROOTS);
  if (engine !== "web") for (const n of NODE_TOOLING) out.add(n);
  try {
    const manifest = JSON.parse(
      fsLike.readFileSync(nodePath.join(root, ".playdreams", "template-manifest.json"), "utf8"),
    );
    const managed = manifest?.managed ?? {};
    for (const p of [...(managed.directories ?? []), ...(managed.files ?? [])]) {
      // LICENSE/NOTICE/LICENSES install under .playdreams/: a root one is the game's own.
      if (isHarnessHomed(p)) continue;
      const head = String(p).replaceAll("\\", "/").split("/")[0];
      if (head) out.add(head);
    }
  } catch {
    /* no manifest (an ejected or partial install) — the fixed infra list still holds */
  }
  return out;
}

// ---- scan -------------------------------------------------------------------

// Walk `root` to `maxDepth`, collecting every engine-project marker for `engine`.
// Skips infra trees so the harness's own shipped template markers
// (engines/web/templates/phaser-vite/package.json) are never reported as a game.
export function findMarkers(root, engine, { fsLike = nodeFs, maxDepth = 3 } = {}) {
  const markers = ENGINE_MARKERS[engine] ?? [];
  if (!markers.length) return [];
  const found = [];
  const skip = new Set([".git", "node_modules", ".playdreams", ".claude", "_bmad", "harness-dev"]);

  const walk = (relDir, depth) => {
    const abs = relDir ? nodePath.join(root, relDir) : root;
    for (const marker of markers) {
      const rel = relDir ? `${relDir}/${marker}` : marker;
      try {
        if (fsLike.existsSync(nodePath.join(root, ...rel.split("/")))) found.push(rel);
      } catch {
        /* unreadable — nothing to report */
      }
    }
    if (depth >= maxDepth) return;
    let entries = [];
    try {
      entries = fsLike.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory?.() || skip.has(e.name) || e.name.startsWith(".")) continue;
      walk(relDir ? `${relDir}/${e.name}` : e.name, depth + 1);
    }
  };
  walk("", 0);
  return [...new Set(found)].sort();
}

// Every file under a game root, relative to it. Skips dependency/VCS trees (never game
// source) but NOT harness trees — a `.playdreams/` inside the game dir is the thing we are
// looking for, so it must not be skipped here the way the marker walk skips it.
export function gameFiles(gameAbs, { fsLike = nodeFs, maxFiles = 20000 } = {}) {
  const out = [];
  const skip = new Set(["node_modules", ".git", ".godot", ".import", "dist", "build", ".vite"]);
  const walk = (rel) => {
    if (out.length >= maxFiles) return;
    let entries = [];
    try {
      entries = fsLike.readdirSync(rel ? nodePath.join(gameAbs, rel) : gameAbs, {
        withFileTypes: true,
      });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory?.()) {
        if (!skip.has(e.name)) walk(child);
      } else if (e.isFile?.()) {
        out.push(child);
      }
    }
  };
  walk("");
  return out;
}

// The game directories this project declares. One for most shapes; MANY for a prototypes
// workspace, where each `prototypes/<id>/` is its own self-contained game.
export function gameRoots(root, cfg, { fsLike = nodeFs } = {}) {
  if (gameDirMode(cfg) === "prototypes-workspace") {
    try {
      return fsLike
        .readdirSync(nodePath.join(root, "prototypes"), { withFileTypes: true })
        .filter((e) => e.isDirectory?.())
        .map((e) => `prototypes/${e.name}`)
        .sort();
    } catch {
      return [];
    }
  }
  return [normalizeDir(gameDirRel(cfg))];
}

// THE SELF-CONTAINMENT SCAN. Static, whole-tree, no engine required. Reports both
// directions plus the name preference; `verdict` is "ok" only when the tree would survive
// the move test as far as static analysis can tell (the move test itself is `prove()`).
export function scan(root = ".", { fsLike = nodeFs } = {}) {
  const cfg = readConfig(root) ?? {};
  const state = readScopeState(root);
  const engine = projectEngine(cfg, state);
  const gameDir = normalizeDir(gameDirRel(cfg));
  const mode = gameDirMode(cfg);
  const base = {
    engine,
    gameDir,
    mode,
    // /setup-game step 0 acts on this, never on prose: record | offer-move | none.
    placement: { action: placementAction(cfg), decision: cfg.placement?.decision ?? null },
    roots: [],
    markers: [],
    misplaced: [],
    siblings: [],
    escapes: [],
    harnessInside: [],
    nameAdvisories: [],
    verdict: "ok",
    notes: [],
  };

  if (!engine) {
    base.verdict = "unknown-engine";
    base.notes.push(
      "No engine recorded (config.json engine / scope-state engine.engine) — containment cannot be judged.",
    );
    return base;
  }

  base.markers = findMarkers(root, engine, { fsLike });
  base.roots = gameRoots(root, cfg, { fsLike });

  // Direction IN, the structural case: a game root of "." contains the harness itself, so
  // the tree can never be lifted out. This is the reported defect, stated portably.
  let rootEntries = new Set();
  try {
    rootEntries = new Set(fsLike.readdirSync(root));
  } catch {
    /* unreadable root — the per-file scan below simply finds nothing */
  }
  const swallowed = base.roots.some((r) => gameRootSwallowsHarness(r, rootEntries));
  if (swallowed) {
    const offender = gameRootSwallowsHarness(".", rootEntries);
    const atRoot = base.markers.filter((m) => !m.includes("/"));
    // Three distinct states, kept distinct because the remedies differ: an engine project
    // that IS at the root (relocate it), and an empty project that has simply never
    // recorded where its game will go (record it before anything is created).
    base.verdict =
      mode !== "unset" ? "not-portable" : atRoot.length ? "unrecorded-root" : "unrecorded";
    base.notes.push(
      atRoot.length
        ? `The game root is the repo root, which contains the harness ("${offender}/") — the game cannot be copied out on its own, so it is NOT portable.`
        : `No game directory has been recorded, so the game root defaults to the repo root, which contains the harness ("${offender}/") — anything created here would not be portable.`,
      mode === "unset"
        ? 'config.gameDirMode is unset, so "." means both "chosen deliberately" and "never set". Record it: game-dir.mjs --set Game (Godot/Unity) or --set <name> (web — any name).'
        : "This shape is GRANDFATHERED (an onboarded existing game keeps working and is never blocked), but it cannot satisfy the portability rule.",
      atRoot.length
        ? "Remedy: --fix moves the game under Game/ with git mv, records the decision, and re-proves it."
        : "Nothing to move yet — record the game directory before the engine project is created.",
    );
    base.misplaced = atRoot;
    // Nested projects beside a root game are separate projects: diagnosed, never moved.
    base.siblings = base.markers
      .filter((m) => m.includes("/"))
      .map((m) => projectRootOf(engine, m));
    // STOP HERE. When the game root is the repo root, every harness file is trivially
    // "inside the game" and every harness script is trivially a game file — walking on
    // would bury the one finding that matters under thousands of derived ones (a real run
    // produced 385KB of output). The structural verdict subsumes them, and the remedy is
    // migration, not a file list.
    return base;
  }
  if (mode === "prototypes-workspace") {
    base.misplaced = base.markers.filter((m) => !m.startsWith("prototypes/"));
  } else if (gameDir !== ".") {
    // Only a marker at the repo root is THIS game misplaced; one in another subdirectory is a
    // sibling project (a monorepo neighbour, a tool), reported and never a move source.
    const outside = base.markers.filter((m) => !m.startsWith(`${gameDir}/`));
    base.misplaced = outside.filter((m) => projectRootOf(engine, m) === "");
    base.siblings = outside
      .filter((m) => projectRootOf(engine, m) !== "")
      .map((m) => projectRootOf(engine, m));
  }

  // Direction OUT + direction IN, per file, for every declared game root.
  for (const gameRel of base.roots) {
    const gameAbs = gameRel === "." ? root : nodePath.join(root, ...gameRel.split("/"));
    for (const fileRel of gameFiles(gameAbs, { fsLike })) {
      const offender = harnessArtifactInside(fileRel);
      if (offender) {
        base.harnessInside.push({ game: gameRel, file: fileRel, offender });
        continue; // a harness file's own contents are not the game's references
      }
      if (!fileIsReferenceBearing(engine, fileRel)) continue;
      let content = "";
      try {
        content = fsLike.readFileSync(nodePath.join(gameAbs, ...fileRel.split("/")), "utf8");
      } catch {
        continue;
      }
      for (const esc of escapingReferences(engine, fileRel, content))
        base.escapes.push({ game: gameRel, file: fileRel, ...esc });
    }
    const nv = nameVerdict(engine, gameRel);
    if (!nv.ok) base.nameAdvisories.push(nv.reason);
  }

  if (base.verdict === "ok" && (base.escapes.length || base.harnessInside.length))
    base.verdict = "not-portable";
  else if (base.verdict === "ok" && base.misplaced.length) base.verdict = "misplaced";
  return base;
}

// ---- running an engine, and actually READING what it said ---------------------

// Run a command and return BOTH streams plus the exit status.
//
// This exists because getting it wrong produced a false PASS on the very first live run:
// Godot logs resource failures to STDERR and still exits 0, while `execFileSync` returns
// only stdout — so an import that printed "Error importing 'res://art/hero.png'" was
// reported as a successful portability proof. A verification that cannot see the failure
// output is not a verification.
//
// `runFn` is injectable for tests and must return { status, out } with the streams already
// combined.
export function runCombined(cmd, args, opts = {}, runFn = null) {
  if (runFn) return runFn(cmd, args, opts);
  const r = spawnSyncCmd(cmd, args, { encoding: "utf8", ...opts });
  return {
    status: r.error ? -1 : (r.status ?? -1),
    out: `${r.stdout ?? ""}\n${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`,
  };
}

// Godot's own failure vocabulary. It exits 0 on a resource error, so the OUTPUT is the
// truth — and these are the exact strings a broken relocation produces (a missing import,
// an unresolvable res:// path, a scene that will not parse).
const GODOT_FAILURE =
  /(Failed to load|Cannot open file|Error importing|Error loading|Parse Error|does not exist|ERR_FILE_(NOT_FOUND|CORRUPT))/i;

// ---- the move test: THE REAL PROOF -------------------------------------------

// Copy the game directory ALONE to a uniquely named OS-temp dir — no harness anywhere near it —
// and run the engine against the copy. The ONE allowlisted out-of-project copy of project files
// (no-out-of-project-storage.test.mjs): an in-project copy keeps the project as an ancestor, so
// module lookup walks up and a broken web prototype passes. The copy is deleted in `finally`, on
// every path, and never outlives the run (`onCopy` is the tests' seam for inspecting it). This is the acceptance test the whole rule is written for,
// and it catches what the static scan cannot: a reference form the extractors do not know,
// a file the game needs that nobody declared, an engine setting pointing off-tree.
//
// Returns { status: "pass"|"fail"|"skipped", detail, tmp }. SKIPPED is never dressed up as
// a pass — it names what to run by hand.
export function prove(
  root = ".",
  gameRel = null,
  { fsLike = nodeFs, execFn = null, onCopy = null } = {},
) {
  const cfg = readConfig(root) ?? {};
  const engine = projectEngine(cfg, readScopeState(root));
  const rel = gameRel ?? gameRoots(root, cfg, { fsLike })[0];
  if (!engine || !rel) return { status: "skipped", detail: "no engine or game directory resolved" };
  const src = rel === "." ? root : nodePath.join(root, ...rel.split("/"));
  if (!fsLike.existsSync(src)) return { status: "skipped", detail: `${rel} does not exist` };

  const tmp = fsLike.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "portability-"));
  const dest = nodePath.join(tmp, nodePath.basename(src) || "game");
  try {
    // The copy is the point: nothing else comes with it. cpSync mirrors the tree only.
    fsLike.cpSync(src, dest, { recursive: true });
    onCopy?.(dest, tmp);
    // Prove the harness really is absent — a copy that dragged .playdreams/ along would
    // make this test pass for the wrong reason.
    for (const n of [".playdreams", ".claude", "_bmad"])
      if (fsLike.existsSync(nodePath.join(dest, n)))
        return {
          status: "fail",
          detail: `the copied game still contains ${n}/ — it is not separable from the harness`,
          tmp,
        };

    if (engine === "godot") {
      const bin = process.env.GODOT_BIN || process.env.GODOT_EDITOR_PATH;
      if (!bin)
        return {
          status: "skipped",
          detail: `no Godot binary (set GODOT_BIN). The copy is at ${dest} — run: <godot> --headless --path "${dest}" --import --quit`,
          tmp,
        };
      // TWO PASSES, and the second is the one that matters.
      //
      // `--import` only scans and imports ASSETS. It does not load the main scene, so it
      // never resolves an `ext_resource` path — a scene pointing at `../../shared-art/x.png`
      // imports perfectly cleanly and the test passes while the game is plainly broken
      // (verified against Godot 4.6.2: `--import` silent, boot reports "Resource file not
      // found: res://../shared-art/outside.png"). Booting the main scene is what actually
      // resolves the dependency graph, so the boot is the proof and the import merely
      // prepares the cache.
      for (const [phase, args] of [
        ["import", ["--headless", "--path", dest, "--import", "--quit"]],
        ["boot", ["--headless", "--path", dest, "--quit"]],
      ]) {
        const r = runCombined(bin, args, { timeout: 300000 }, execFn);
        if (r.status !== 0)
          return {
            status: "fail",
            detail: `the copied game FAILED to ${phase} standalone (exit ${r.status}):\n${r.out.trim()}`,
            tmp,
          };
        // Exit 0 is NOT enough: Godot reports a missing resource on stderr and still exits 0,
        // so a relocation that broke every asset would otherwise read as a pass.
        const bad = r.out.match(GODOT_FAILURE);
        if (bad)
          return {
            status: "fail",
            detail: `the copied game ${phase}ed with resource errors (exit 0, but "${bad[0]}" in the output) — it is not self-contained:\n${r.out.trim()}`,
            tmp,
          };
      }
      return {
        status: "pass",
        detail: `the isolated copy imported AND booted headless with no resource errors (${dest})`,
        tmp,
      };
    }
    if (engine === "web") {
      for (const args of [
        ["install", "--no-audit", "--no-fund"],
        ["run", "build"],
      ]) {
        const r = runCombined("npm", args, { cwd: dest, timeout: 600000 }, execFn);
        if (r.status !== 0)
          return {
            status: "fail",
            detail: `the copied game FAILED to \`npm ${args[0]}\` standalone (exit ${r.status}):\n${r.out.trim()}`,
            tmp,
          };
      }
      return { status: "pass", detail: `the isolated copy installed and built (${dest})`, tmp };
    }
    return {
      status: "skipped",
      detail:
        "Unity cannot be proven headless from here. Copy the game dir ALONE to a folder outside the project, open it in the Unity editor and confirm it loads with 0 console errors, then delete that copy.",
      tmp,
    };
  } finally {
    try {
      fsLike.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

// Is it SAFE to create an engine project root right now? The question the non-Write
// doors ask (apply-template clones a project.godot with fs, so the PreToolUse gate never
// sees it). Unsettled means: no recorded mode, gameDir still the "." default, and no
// engine project on disk to inherit the answer from — i.e. the clone would decide the
// repo layout by accident. A tree that is already not portable is unsettled too.
export function placementSettled(root = ".", { fsLike = nodeFs } = {}) {
  const report = scan(root, { fsLike });
  if (["misplaced", "unrecorded-root", "unrecorded", "not-portable"].includes(report.verdict))
    return { settled: false, verdict: report.verdict, report };
  return { settled: true, verdict: report.verdict, report };
}

// THE WRITER FIX: re-home game-facing seeds stranded outside the game directory.
//
// `install-into.mjs` shifts GAME_FACING_SEEDS (the Godot capture autoload) by `config.gameDir`
// — but on a genuinely fresh project the harness is installed BEFORE `/new-game` records the
// game dir, so config still says "." and the seed lands at the repo root. Its own source
// comment admitted it ("re-homed on the next update"). That is the harness writing a
// game-required file outside the game directory: the 2026-06-06 fix made the READERS
// gameDir-aware and left this writer alone, which is why the defect recurred.
//
// Called when the game dir CHANGES, so the stranding cannot outlive the step that causes it.
// `git mv` first (the index entry must survive), plain rename for untracked files.
export function rehomeGameFacingSeeds(root, fromDir, toDir, { fsLike = nodeFs } = {}) {
  const moved = [];
  const failed = [];
  const from = normalizeDir(fromDir);
  const to = normalizeDir(toDir);
  if (from === to || to === ".") return { moved, failed };
  for (const rel of GAME_FACING_SEED_PATHS) {
    const src = from === "." ? rel : `${from}/${rel}`;
    const dst = `${to}/${rel}`;
    const srcAbs = nodePath.join(root, ...src.split("/"));
    const dstAbs = nodePath.join(root, ...dst.split("/"));
    if (!fsLike.existsSync(srcAbs) || fsLike.existsSync(dstAbs)) continue;
    try {
      fsLike.mkdirSync(nodePath.dirname(dstAbs), { recursive: true });
      try {
        git(["mv", src, dst], root);
      } catch {
        fsLike.renameSync(srcAbs, dstAbs);
      }
      moved.push({ from: src, to: dst });
    } catch (err) {
      failed.push({ from: src, why: err?.message ?? String(err) });
    }
  }
  return { moved, failed };
}

// ---- plan -------------------------------------------------------------------

// What has to move, given a misplaced marker. Two shapes:
//   - the marker is at the REPO ROOT   → every non-infra root entry is the game.
//   - the marker is in a subdirectory  → that whole subdirectory is the game.
// The engine-project root a marker path implies: the path minus the marker's OWN
// segments. `ProjectSettings/ProjectVersion.txt` is two segments, so
// `Game/ProjectSettings/ProjectVersion.txt` → `Game`, and a root one → "".
export function projectRootOf(engine, rel) {
  const parts = String(rel).split("/");
  for (const marker of ENGINE_MARKERS[engine] ?? []) {
    const n = marker.split("/").length;
    if (parts.slice(-n).join("/") === marker) return parts.slice(0, -n).join("/");
  }
  return "";
}

// The manifest's per-file ownership: every managed file, and the root directories that hold
// managed FILES but are not harness directories themselves (autoloads/, tests/) — the names a
// game commonly uses too, so ownership there is decided file by file.
function manifestFileOwnership(root, fsLike) {
  const files = new Set();
  const wholeHeads = new Set(INFRA_ROOTS);
  try {
    const managed =
      JSON.parse(
        fsLike.readFileSync(nodePath.join(root, ".playdreams", "template-manifest.json"), "utf8"),
      )?.managed ?? {};
    for (const d of managed.directories ?? [])
      if (!isHarnessHomed(d)) wholeHeads.add(String(d).split("/")[0]);
    for (const f of managed.files ?? [])
      if (!isHarnessHomed(f)) files.add(String(f).replaceAll("\\", "/"));
  } catch {
    /* no manifest: no per-file ownership to apply */
  }
  const perFileHeads = new Set(
    [...files].filter((f) => f.includes("/")).map((f) => f.split("/")[0]),
  );
  for (const h of wholeHeads) perFileHeads.delete(h);
  return { files, perFileHeads };
}

// Planning a root game's move. A root entry is harness-owned as a whole (infra, a harness
// directory, a managed root file) or decided per file: a directory such as autoloads/ that holds
// both the game's files and harness files stays only if every file in it is the harness's; else
// its game files move — whole when all of them are game files, one by one otherwise. Game-facing
// seeds count as game files: they must live wherever project.godot points. `siblings` (other
// projects) and `exclude` (entries the user deselected) never move.
export function planMoves(
  root,
  misplaced,
  to,
  { engine = "godot", fsLike = nodeFs, siblings = [], exclude = [] } = {},
) {
  const dest = normalizeDir(to);
  const owned = harnessOwnedRoots(root, fsLike, engine);
  const { files: ownedFiles, perFileHeads } = manifestFileOwnership(root, fsLike);
  const seeds = new Set(GAME_FACING_SEED_PATHS);
  const keep = new Set([dest, ...exclude, ...siblings.map((s) => s.split("/")[0])]);
  const moves = new Set();
  for (const marker of misplaced) {
    const source = projectRootOf(engine, marker).split("/")[0];
    if (!source) {
      let entries = [];
      try {
        entries = fsLike.readdirSync(root, { withFileTypes: true });
      } catch {
        return { dest, moves: [], error: `cannot read ${root}` };
      }
      for (const e of entries) {
        if (keep.has(e.name)) continue;
        if (perFileHeads.has(e.name) && e.isDirectory?.()) {
          const all = gameFiles(nodePath.join(root, e.name), { fsLike }).map(
            (f) => `${e.name}/${f}`,
          );
          const game = all.filter((f) => !ownedFiles.has(f) || seeds.has(f));
          if (game.length === all.length && game.length) moves.add(e.name);
          else for (const f of game) moves.add(f);
          continue;
        }
        if (isGameEntry(e.name, owned)) moves.add(e.name);
      }
    } else if (source !== dest && !keep.has(source)) {
      moves.add(source);
    }
  }
  return { dest, moves: [...moves].sort() };
}

// ---- move + verify ----------------------------------------------------------

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// Index entries ({ path, mode, blob }) under any of `prefixes`. `ls-files -s -z`: NUL-separated,
// so a non-ASCII path arrives exactly as stored, never in git's quoted form (which a prefix match
// silently skips). execFileSync, never a shell pipe — a truncated list would be a false PASS.
export function trackedUnder(root, prefixes) {
  let all = [];
  try {
    all = git(["ls-files", "-s", "-z"], root).split("\0").filter(Boolean);
  } catch {
    return null; // not a git repo — the caller reports tracking as UNVERIFIABLE
  }
  return all
    .map((line) => {
      const [meta, path] = line.split("\t");
      const [mode, blob] = meta.split(" ");
      return { path, mode, blob };
    })
    .filter((e) => prefixes.some((p) => e.path === p || e.path.startsWith(`${p}/`)));
}

// Every entry tracked before must be tracked at its new path with the same mode and blob.
// `lost` left the index; `changed` is there under a different mode or content. Plain path
// strings are accepted too (mode and blob are then not compared).
export function trackingVerdict(before, after, dest) {
  const entry = (e) => (typeof e === "string" ? { path: e } : e);
  const now = new Map(after.map(entry).map((e) => [e.path, e]));
  const lost = [];
  const changed = [];
  for (const b of before.map(entry)) {
    const a = now.get(`${dest}/${b.path}`);
    if (!a) lost.push(b.path);
    else if ((b.mode && a.mode && a.mode !== b.mode) || (b.blob && a.blob && a.blob !== b.blob))
      changed.push(b.path);
  }
  const bad = lost.length + changed.length;
  return {
    ok: bad === 0,
    checked: before.length,
    lost,
    changed,
    reason: bad
      ? `${lost.length} of ${before.length} previously-tracked file(s) are NOT tracked at their new path — the move dropped index entries (use git mv)${changed.length ? `; ${changed.length} changed mode or content` : ""}`
      : `all ${before.length} previously-tracked file(s) still tracked under ${dest}/`,
  };
}

// Why a move must not start at all: a sparse checkout (paths outside the cone are absent from
// the tree, so a move would misplace them) or a gitlink (submodule) inside the move set.
export function moveRefusals(root, moves) {
  const out = [];
  try {
    if (git(["config", "--bool", "core.sparseCheckout"], root).trim() === "true")
      out.push("the checkout is sparse (core.sparseCheckout) — disable it before moving");
  } catch {
    /* unset: not sparse */
  }
  for (const e of trackedUnder(root, moves) ?? [])
    if (e.mode === "160000")
      out.push(`${e.path} is a submodule (gitlink) inside the move set — move it by hand`);
  return out;
}

// RUN the relocated entrypoint. Returns { status: "pass"|"fail"|"skipped", detail }.
// "skipped" is never dressed up as a pass — it carries the command to run by hand.
export function runEntrypoint(root, engine, dest, { fsLike = nodeFs, execFn = null } = {}) {
  const abs = nodePath.join(root, dest);
  if (engine === "godot") {
    const bin = process.env.GODOT_BIN || process.env.GODOT_EDITOR_PATH;
    if (!bin)
      return {
        status: "skipped",
        detail: `no Godot binary (set GODOT_BIN). Run by hand: <godot> --headless --path ${dest} --quit`,
      };
    // Both streams, and the output is read — see runCombined: an exit-0 Godot run that
    // logged a missing resource to stderr is a broken relocation, not a pass.
    const r = runCombined(
      bin,
      ["--headless", "--path", abs, "--quit"],
      { timeout: 180000 },
      execFn,
    );
    if (r.status !== 0)
      return {
        status: "fail",
        detail: `headless boot FAILED (exit ${r.status}):\n${r.out.trim()}`,
      };
    const bad = r.out.match(GODOT_FAILURE);
    if (bad)
      return {
        status: "fail",
        detail: `the moved project booted but logged "${bad[0]}" — the relocation broke a path:\n${r.out.trim()}`,
      };
    return { status: "pass", detail: `${bin} --headless --path ${dest} --quit → exit 0, clean` };
  }
  if (engine === "web") {
    if (!fsLike.existsSync(nodePath.join(abs, "node_modules")))
      return {
        status: "skipped",
        detail: `dependencies not installed. Run by hand: (cd ${dest} && npm install && npm run build)`,
      };
    // buildDist: this output stays in the project, so it is scanned for secrets like any other build.
    const run = (cwd, args, scrub) => {
      const r = runCombined("npm", args, { cwd, timeout: 300000, scrub }, execFn);
      return { ok: r.status === 0, exitCode: r.status, output: r.out };
    };
    const b = buildDist(abs, { run });
    if (!b.ok)
      return {
        status: "fail",
        detail: `build FAILED (${b.exitCode ? `exit ${b.exitCode}` : "secret check"}):\n${b.output.trim()}`,
      };
    return { status: "pass", detail: `npm run build in ${dest} → exit 0` };
  }
  return {
    status: "skipped",
    detail: `Unity cannot be booted headless from here. Run by hand: open ${dest} in the Unity editor and confirm 0 console errors (unity-validate).`,
  };
}

// References that point AT the project from OUTSIDE the moved tree, so `git mv` cannot
// fix them. Reported as manual follow-ups, not silently patched — rewriting a CI file
// or a .gitignore on the user's behalf is a wider blast radius than this tool owns.
export function outsideReferences(root, moves, { fsLike = nodeFs } = {}) {
  const hits = [];
  const candidates = [".gitignore", ".github/workflows", ".githooks"];
  const names = new Set(moves);
  for (const c of candidates) {
    const abs = nodePath.join(root, c);
    let files = [];
    try {
      const st = fsLike.statSync(abs);
      files = st.isDirectory() ? fsLike.readdirSync(abs).map((f) => nodePath.join(abs, f)) : [abs];
    } catch {
      continue;
    }
    for (const f of files) {
      let txt = "";
      try {
        txt = fsLike.readFileSync(f, "utf8");
      } catch {
        continue;
      }
      for (const line of txt.split(/\r?\n/)) {
        const head = line
          .trim()
          .replace(/^[!/]+/, "")
          .split(/[/\s]/)[0];
        if (head && names.has(head)) {
          hits.push(`${nodePath.relative(root, f).replaceAll("\\", "/")}: ${line.trim()}`);
          break;
        }
      }
    }
  }
  return hits;
}

export function fix(root, { to = "Game", verify = true, fsLike = nodeFs, exclude = [] } = {}) {
  const report = scan(root, { fsLike });
  if (!report.misplaced.length)
    return {
      ...report,
      fixed: false,
      note: report.escapes.length
        ? "nothing to RELOCATE — but the tree has escaping references, which a move cannot fix. Bring each target inside the game dir (see `escapes`)."
        : "nothing to relocate",
    };

  const { dest, moves } = planMoves(root, report.misplaced, to, {
    engine: report.engine,
    fsLike,
    siblings: report.siblings,
    exclude,
  });
  if (!moves.length) return { ...report, fixed: false, note: "no movable entries resolved" };

  const refusals = moveRefusals(root, moves);
  if (refusals.length)
    return { ...report, fixed: false, error: `move refused: ${refusals.join("; ")}` };
  const before = trackedUnder(root, moves);
  const refs = outsideReferences(root, moves, { fsLike });

  fsLike.mkdirSync(nodePath.join(root, dest), { recursive: true });
  const moved = [];
  const fallbacks = [];
  for (const entry of moves) {
    const target = `${dest}/${entry}`;
    // A per-file move (tests/test_x.gd) needs its parent at the destination first.
    fsLike.mkdirSync(nodePath.dirname(nodePath.join(root, ...target.split("/"))), {
      recursive: true,
    });
    try {
      git(["mv", entry, target], root);
      moved.push(entry);
    } catch {
      // Untracked entries have no index entry to preserve; a plain rename is correct
      // for them and WRONG for anything else, so it is recorded either way.
      try {
        fsLike.renameSync(nodePath.join(root, entry), nodePath.join(root, dest, entry));
        moved.push(entry);
        fallbacks.push(entry);
      } catch (err) {
        return { ...report, fixed: false, error: `failed to move ${entry}: ${err?.message}` };
      }
    }
  }

  // Record the decision that was missing in the first place.
  const cfgPath = nodePath.join(root, ".playdreams", "config.json");
  const next = setGameDir(readConfig(root) ?? {}, dest, { mode: "subdir" });
  fsLike.writeFileSync(cfgPath, JSON.stringify(next, null, 2) + "\n");

  const verification = {
    tracking:
      before === null
        ? { ok: null, reason: "not a git repository — tracking UNVERIFIED" }
        : trackingVerdict(before, trackedUnder(root, [dest]) ?? [], dest),
    engine: (() => {
      const d = detectEngine(fsLike, nodePath.join(root, dest));
      return {
        ok: d.engine === report.engine,
        reason: `detectEngine(${dest}) → ${d.engine}/${d.version} (expected ${report.engine})`,
      };
    })(),
    entrypoint: verify
      ? runEntrypoint(root, report.engine, dest)
      : { status: "skipped", detail: "--no-verify" },
    // THE ACCEPTANCE TEST, re-run on the result: is the relocated tree actually portable?
    // Running the entrypoint in place proves the move did not break it; only the isolated
    // copy proves the game is separable, which is the thing being fixed.
    portable: verify ? prove(root, dest, { fsLike }) : { status: "skipped", detail: "--no-verify" },
    containment: (() => {
      const after = scan(root, { fsLike });
      return {
        ok: after.verdict === "ok",
        verdict: after.verdict,
        escapes: after.escapes,
        harnessInside: after.harnessInside,
      };
    })(),
  };

  return {
    ...report,
    fixed: true,
    dest,
    moved,
    fallbacks,
    gameDir: dest,
    mode: "subdir",
    verification,
    manualFollowUps: refs,
  };
}

// ---- CLI --------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvOrExit(process.cwd());
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const root = nodePath.resolve(opt("--root", "."));
  const json = argv.includes("--json");
  const keep = (opt("--keep", "") ?? "").split(",").filter(Boolean);
  const TAG = "[game-dir]";

  // --prove: the move test on its own. The strongest check available, on demand.
  if (argv.includes("--prove")) {
    const r = prove(root, opt("--game", null));
    if (json) console.log(JSON.stringify(r, null, 2));
    else console.log(`${TAG} portability ${r.status.toUpperCase()}: ${r.detail}`);
    process.exit(r.status === "fail" ? 1 : 0);
  }

  if (!argv.includes("--fix")) {
    const report = scan(root);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `${TAG} engine=${report.engine ?? "unknown"} gameDir="${report.gameDir}" mode=${report.mode}`,
      );
      console.log(`${TAG} game roots: ${report.roots.join(", ") || "(none)"}`);
      console.log(`${TAG} markers: ${report.markers.join(", ") || "(none found)"}`);
      for (const n of report.notes) console.log(`${TAG} ${n}`);
      // Capped: a findings list is for acting on, and a thousand lines is not actionable.
      const CAP = 20;
      const more = (n) =>
        n > CAP ? `${TAG} … and ${n - CAP} more (use --json for the full list)` : null;
      for (const h of report.harnessInside.slice(0, CAP))
        console.log(
          `${TAG} HARNESS FILE INSIDE the game (${h.game}/): ${h.file} — "${h.offender}"`,
        );
      if (more(report.harnessInside.length)) console.log(more(report.harnessInside.length));
      for (const e of report.escapes.slice(0, CAP))
        console.log(
          `${TAG} ESCAPING REFERENCE (${e.game}/): ${e.file} → "${e.ref}" — ${e.why}${e.resolvesTo ? ` (${e.resolvesTo})` : ""}`,
        );
      if (more(report.escapes.length)) console.log(more(report.escapes.length));
      for (const a of report.nameAdvisories) console.log(`${TAG} note (advisory): ${a}`);
      if (report.misplaced.length) {
        const { dest, moves } = planMoves(root, report.misplaced, opt("--to", "Game"), {
          engine: report.engine,
          siblings: report.siblings,
          exclude: keep,
        });
        console.log(`${TAG} OUTSIDE the game dir: ${report.misplaced.join(", ")}`);
        console.log(`${TAG} --fix would git mv into ${dest}/: ${moves.join(", ")}`);
      }
      if (report.verdict === "ok")
        console.log(
          `${TAG} OK — no escaping references, no harness files inside. Prove it for real: --prove`,
        );
    }
    process.exit(report.verdict === "ok" ? 0 : 1);
  }

  const r = fix(root, {
    to: opt("--to", "Game"),
    verify: !argv.includes("--no-verify"),
    exclude: keep,
  });
  if (json) {
    console.log(JSON.stringify(r, null, 2));
  } else if (!r.fixed) {
    console.log(`${TAG} ${r.error ?? r.note}`);
    for (const e of r.escapes ?? [])
      console.log(`${TAG} ESCAPING REFERENCE (${e.game}/): ${e.file} → "${e.ref}" — ${e.why}`);
  } else {
    console.log(`${TAG} moved into ${r.dest}/: ${r.moved.join(", ")}`);
    if (r.fallbacks.length)
      console.log(`${TAG} NOT via git mv (were untracked): ${r.fallbacks.join(", ")}`);
    console.log(`${TAG} config.gameDir = ${r.dest} (mode: subdir)`);
    console.log(`${TAG} tracking:   ${r.verification.tracking.reason}`);
    console.log(`${TAG} engine:     ${r.verification.engine.reason}`);
    console.log(
      `${TAG} entrypoint  ${r.verification.entrypoint.status.toUpperCase()}: ${r.verification.entrypoint.detail}`,
    );
    console.log(
      `${TAG} PORTABLE    ${r.verification.portable.status.toUpperCase()}: ${r.verification.portable.detail}`,
    );
    console.log(`${TAG} containment after the move: ${r.verification.containment.verdict}`);
    for (const e of r.verification.containment.escapes)
      console.log(`${TAG} STILL ESCAPING: ${e.file} → "${e.ref}" — ${e.why}`);
    for (const f of r.manualFollowUps)
      console.log(`${TAG} MANUAL follow-up (outside the moved tree) — ${f}`);
  }
  const ok =
    r.fixed &&
    r.verification.tracking.ok !== false &&
    r.verification.engine.ok &&
    r.verification.entrypoint.status !== "fail" &&
    r.verification.portable.status !== "fail" &&
    r.verification.containment.ok;
  process.exit(ok ? 0 : 1);
}
