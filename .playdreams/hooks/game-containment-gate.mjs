// THE GAME DIRECTORY MUST BE SELF-CONTAINED — enforced at write time.
//
// The invariant is portability: copy the game directory alone, with no harness present,
// and it still compiles and runs. Directory NAME is only a preference (Godot/Unity read
// better under `Game/`, web may use any name — `prototypes/<id>/` is correct as-is), so a
// wrong name is an ADVISORY here, never a block.
//
// A new project once ended up with `project.godot` at the REPO ROOT and nothing caught it.
// Under this framing that is not a naming problem: a game rooted at "." CONTAINS
// `.playdreams/`, `.claude/` and the rest, so it can never be lifted out on its own. Same
// defect, stated as the thing that actually matters.
//
// WHAT THIS GATE BLOCKS — three decidable events, all resolvable from the payload alone:
//   1. OUT — a write into the game tree whose CONTENT carries a reference resolving
//      outside it (`../..` climbing past the root, an absolute path). Decided by
//      RESOLVING the reference, not by matching a pattern; only real reference syntax is
//      extracted, so a `../` in a comment is never even a candidate. See game-containment.mjs.
//   2. IN — a harness artifact written INSIDE the game tree (`.playdreams/`, `.claude/`,
//      `CLAUDE.md`, …). Removing the harness must not take part of the game with it. In
//      repo-root mode the harness's root files are allowed; only nested harness state blocks.
//   3. A write that would ESTABLISH a game root swallowing the harness — creating an
//      engine marker at a repo root that holds `.playdreams/`, while no game dir has been
//      recorded. This is the original defect, and it is the one case where the gate has to
//      look at the repo root rather than the payload.
//
// WHY A WRITE-TIME REFERENCE SCAN AND NOT THE MOVE TEST: the move test (copy the tree,
// run the engine against the copy) is the real proof, but it costs a filesystem copy and
// an engine launch — impossible on every Write. So the split is deliberate: this gate
// catches an escape AS IT IS AUTHORED, which is both the cheapest moment to fix it and the
// only moment the offending line is in hand; `game-dir-doctor.mjs --prove` runs the actual
// move test on demand and in the migration path.
//
// FAIL OPEN on everything unresolvable: a non-Write tool, an unreadable config, an unknown
// engine, a path outside the project, a game dir that was never recorded, and the
// `{"gameContainment":{"enabled":false}}` escape hatch. A false block would be reverted, so
// every ambiguity resolves to allow.

import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ENGINE_MARKERS, markerMatches } from "../scripts/engine-detect.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  escapingReferences,
  gameRootSwallowsHarness,
  harnessArtifactInside,
  harnessArtifactNestedInRepoRoot,
  nameVerdict,
} from "../scripts/game-containment.mjs";
import {
  gameDirMode,
  gameDirRel,
  normalizeDir,
  projectEngine,
  readConfig,
  readScopeState,
} from "../scripts/game-dir.mjs";

// Trees that are never a game: harness internals (which SHIP template files full of
// engine references — engines/web/templates/phaser-vite/src/main.ts is real game code
// that is NOT in a game), vendored code, and dependency trees.
// ROOT-ANCHORED: only the harness's OWN copy at the repo root is exempt. A `.playdreams/`
// nested inside a game directory is not an exemption, it is precisely the direction-IN
// violation — matching this prefix anywhere in the path let `Game/.playdreams/config.json`
// slip past the check that exists to catch it.
const EXEMPT_ROOTS = [".playdreams", ".claude", "_bmad", "harness-dev"];
// ANYWHERE: a dependency tree or VCS metadata is never game source, at any depth. A game's
// own `Game/node_modules/` is legitimate and gating its contents would be a false-block flood.
const EXEMPT_ANYWHERE = ["node_modules", ".git"];

const FS_FOLDS_CASE = process.platform === "win32" || process.platform === "darwin";

function normalize(p) {
  return String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
}

function relToRoot(fp, root) {
  let rel;
  try {
    rel = normalize(relative(resolve(root), resolve(root, fp)));
  } catch {
    return null;
  }
  if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
  return rel;
}

// A linked git worktree is a SECOND CHECKOUT of this same repo, so `.worktrees/<name>/x` is the
// same file as `x` and must classify identically. Without this, a repo whose gameDir is "." read
// every harness write into `.worktrees/<name>/.playdreams/…` as "a harness file INSIDE the game
// directory" and blocked it — which taught agents to route around a PreToolUse gate with Bash.
// (`.claude/worktrees/…` needs no entry: `.claude` is already an EXEMPT_ROOT.)
const WORKTREE_ROOTS = [".worktrees"];

function stripWorktreePrefix(rel) {
  if (!rel) return rel;
  const parts = rel.split("/");
  return WORKTREE_ROOTS.includes(parts[0]) && parts.length > 2 ? parts.slice(2).join("/") : rel;
}

function isExempt(rel) {
  const parts = rel.split("/");
  if (EXEMPT_ROOTS.includes(parts[0])) return true;
  return parts.some((p) => EXEMPT_ANYWHERE.includes(p));
}

// The path relative to the GAME ROOT, or null when the write is outside the game tree.
function relToGame(rel, gameDir, caseInsensitive) {
  if (!gameDir || gameDir === ".") return rel;
  const fold = (s) => (caseInsensitive ? s.toLowerCase() : s);
  if (fold(rel) === fold(gameDir)) return null;
  return fold(rel).startsWith(`${fold(gameDir)}/`) ? rel.slice(gameDir.length + 1) : null;
}

// A prototypes workspace has MANY game roots, one per prototype. The game root for a write
// under `prototypes/<id>/…` is that prototype's own directory — each must be independently
// self-contained, which is exactly what makes `prototypes/<id>/` legitimate.
function prototypeRootOf(rel) {
  const parts = rel.split("/");
  return parts.length >= 2 && parts[0] === "prototypes" ? `${parts[0]}/${parts[1]}` : null;
}

function escapeReason({ fileRel, gameRel, escapes }) {
  const lines = [
    `BLOCKED (game containment): "${fileRel}" would reference something OUTSIDE the game directory.`,
    `  The game directory must be SELF-CONTAINED — copy "${gameRel}/" alone to another machine, with no`,
    "  harness present, and it must still compile and run. A reference that leaves the tree breaks that.",
  ];
  for (const e of escapes)
    lines.push(
      `    "${e.ref}" — ${e.why}${e.resolvesTo ? ` (resolves to ${e.resolvesTo}, above the game root)` : ""}`,
    );
  lines.push(
    `  Fix: bring the target INSIDE ${gameRel}/ (copy or move the asset/module in) and reference it from there,`,
    "  or use an engine-internal form (Godot res://, Unity Assets/, a bare npm specifier) that travels with the tree.",
  );
  return lines.join("\n");
}

function harnessInsideReason({ fileRel, gameRel, offender }) {
  return [
    `BLOCKED (game containment): "${fileRel}" would put a harness file ("${offender}") INSIDE the game directory.`,
    `  The separation runs both ways: nothing the game needs may live outside "${gameRel}/", and no harness`,
    "  file may live inside it — removing the harness must not break the game, and the game must not carry",
    "  harness state to its new home.",
    `  Fix: write it at the repo root instead (outside ${gameRel}/), where the harness lives.`,
  ].join("\n");
}

function swallowReason({ fileRel, marker, offender }) {
  return [
    `BLOCKED (game containment): "${fileRel}" would root the engine project at the REPO ROOT, which contains the harness ("${offender}/").`,
    "  A game rooted here can never be separated: copying it means copying the harness with it, and deleting",
    "  the harness means deleting part of the game. The game directory must be self-contained.",
    "  Record where the game goes first, then write the marker there:",
    "    node .playdreams/scripts/game-dir.mjs --set Game        # Godot/Unity (preferred name)",
    "    node .playdreams/scripts/game-dir.mjs --set <name>      # web — any name is fine",
    `  Then write ${marker} under the directory you chose.`,
    "  Already-wrong projects: node .playdreams/scripts/game-dir-doctor.mjs (--fix relocates with git mv).",
  ].join("\n");
}

// Returns { block, reason } or { warn, reason }. Injected fs/config for testing. Never throws.
export function decide(
  payload,
  {
    root = null,
    exists = existsSync,
    readdir = readdirSync,
    loadConfig = null,
    loadState = null,
    caseInsensitive = FS_FOLDS_CASE,
  } = {},
) {
  if (payload?.tool_name !== "Write" && payload?.tool_name !== "Edit") return { block: false };
  const raw = normalize(payload?.tool_input?.file_path);
  if (!raw) return { block: false };

  const projectRoot = root ?? payload?.cwd ?? process.env.HARNESS_PROJECT_DIR ?? ".";
  const rel = stripWorktreePrefix(relToRoot(raw, projectRoot));
  if (!rel || isExempt(rel)) return { block: false };

  let cfg;
  let state;
  try {
    cfg = (loadConfig ? loadConfig() : readConfig(projectRoot)) ?? {};
    state = (loadState ? loadState() : readScopeState(projectRoot)) ?? null;
  } catch {
    return { block: false };
  }
  if (cfg?.gameContainment?.enabled === false) return { block: false };

  const engine = projectEngine(cfg, state);
  if (!engine) return { block: false };

  const mode = gameDirMode(cfg);
  const gameDir = normalizeDir(gameDirRel(cfg));
  const content = payload?.tool_input?.content ?? payload?.tool_input?.new_string ?? "";

  // ── event 3: would this write ESTABLISH a game root that swallows the harness? ──
  // Only when nothing has been recorded yet — a project that has already declared its
  // game dir (including a grandfathered repo-root one) is never re-litigated here.
  if (mode === "unset" && gameDir === ".") {
    const marker = markerMatches(engine, rel, content);
    if (marker && !rel.includes("/")) {
      let present;
      try {
        if (exists(join(projectRoot, rel))) return { block: false }; // already the project's answer
        present = new Set(readdir(projectRoot));
      } catch {
        return { block: false };
      }
      // An engine project ALREADY at the root is an established layout (onboarding
      // installs the harness INTO an existing game) — grandfathered, never blocked.
      const established = (ENGINE_MARKERS[engine] ?? []).some((m) =>
        m === rel ? false : exists(join(projectRoot, m)),
      );
      if (established) return { block: false };
      const offender = gameRootSwallowsHarness(".", present);
      if (offender)
        return { block: true, reason: swallowReason({ fileRel: rel, marker, offender }) };
    }
    return { block: false }; // no recorded game dir and no marker event — nothing to judge
  }

  // ── which game root does this write belong to? ──
  // A prototypes workspace has one root per prototype; every other shape has exactly one.
  let gameRel;
  let fileRel;
  if (mode === "prototypes-workspace") {
    gameRel = prototypeRootOf(rel);
    if (!gameRel) return { block: false }; // workspace-level file, not inside any game
    fileRel = rel.slice(gameRel.length + 1);
  } else {
    gameRel = gameDir;
    fileRel = relToGame(rel, gameDir, caseInsensitive);
    if (fileRel === null) return { block: false }; // outside the game tree — the harness's own side
  }
  if (!fileRel) return { block: false };

  // ── event 2: a harness artifact INSIDE the game tree ──
  // Repo-root mode: the harness's root files legitimately live inside the game, so only nested
  // harness state is judged (see harnessArtifactNestedInRepoRoot).
  const offender =
    mode === "repo-root"
      ? harnessArtifactNestedInRepoRoot(fileRel)
      : harnessArtifactInside(fileRel);
  if (offender)
    return { block: true, reason: harnessInsideReason({ fileRel: rel, gameRel, offender }) };

  // ── event 1: an escaping reference in the content ──
  const escapes = escapingReferences(engine, fileRel, content);
  if (escapes.length)
    return { block: true, reason: escapeReason({ fileRel: rel, gameRel, escapes }) };

  // ── the NAME preference: advisory only, and only when the game root is first created ──
  if (mode === "subdir" && markerMatches(engine, rel, content)) {
    const nv = nameVerdict(engine, gameRel);
    if (!nv.ok)
      return { block: false, warn: true, reason: `WARN (game containment): ${nv.reason}` };
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = decide(payload);
  if (!d.block) {
    if (d.warn && d.reason) process.stderr.write(`${d.reason}\n`);
    process.exit(0);
  }
  await logHookGateBlock(
    "game-containment",
    (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/"),
  );
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
