// One kind of thing gets exactly ONE home in a game tree.
//
// A game tree drifts into duplicate homes for the same kind of thing — `art/`
// beside `assets/`, `screens/` beside `scenes/`, `autoload/` beside `autoloads/`
// — because nothing decides where a NEW file goes, so each agent guesses, and
// guesses differently each time. Undoing it later is a migration (~1900 root
// violations and ~250 in-tree files on the run that produced this gate).
//
// WHAT THIS GATE IS NOT: it does not impose a harness-preferred directory list.
// There isn't one to impose — the harness's own corpus is measurably split
// (`art/` 82 refs vs `assets/` 78; `autoloads/` 38 vs `autoload/` 8), and the
// ownership classifier deliberately accepts both spellings. Encoding a guess
// would be worse than nothing.
//
// WHAT IT IS: the project's OWN first choice, enforced against itself. The gate
// fires on exactly one event — a write is about to CREATE a directory that means
// the same kind of thing as a directory the project already has, under the same
// parent. Everything already on disk is that project's answer and is never
// second-guessed, which is why the gate is structurally incapable of firing on a
// layout that predates it: it only ever looks at a directory that does not exist
// yet.
//
// "Same kind of thing" is decided two ways, neither of them taste:
//   1. Singular/plural of the same word (`autoload` ≡ `autoloads`) — computed.
//   2. A short synonym table the harness has ALREADY committed to elsewhere
//      (ownership.mjs classifies `art/` and `assets/` as one owner, so they are
//      one kind by the harness's own definition).
// A directory name in neither bucket is its own kind and is never gated.
//
// Escape hatch (a project may genuinely want two homes): in
// `.playdreams/config.json`, `"tree": { "allow": ["assets"] }` exempts a name, and
// `"tree": { "enabled": false }` turns the gate off for the project.

import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { gameDirRel, readConfig } from "../scripts/game-dir.mjs";

// Directory names the harness itself already treats as ONE kind. The value is the
// group id; membership is matched on the SINGULARIZED name, so `assets` and
// `asset` both land here via `asset`. Deliberately short — `resources` vs `data`
// vs `config` are genuinely different kinds and are NOT listed, because guessing
// there is the failure this gate exists to avoid.
const SYNONYMS = new Map([
  // ownership.mjs: both `art/` and `assets/` classify to the Jen (visual) track.
  ["art", "art"],
  ["asset", "art"],
  ["graphic", "art"],
  ["image", "art"],
  ["sprite", "art"],
  ["texture", "art"],
  ["gfx", "art"],
  ["scene", "scene"],
  ["screen", "scene"],
  ["script", "script"],
  ["src", "script"],
  ["code", "script"],
  ["autoload", "autoload"],
  ["singleton", "autoload"],
  ["global", "autoload"],
  ["test", "test"],
  ["spec", "test"],
  ["audio", "audio"],
  ["sound", "audio"],
  ["sfx", "audio"],
  ["ui", "ui"],
  ["gui", "ui"],
]);

// Top-level directories that are definitionally NOT the game tree — harness
// infrastructure, vendored code, dev artifacts, documentation. They are neither
// gated as a destination nor counted as a rival home. This matters most when
// gameDir is "." (the repo-root layout), where the game tree and the project
// scaffolding share a parent.
const NON_GAME_ROOTS = new Set([
  ".playdreams",
  ".claude",
  ".github",
  ".githooks",
  "_bmad",
  "harness-dev",
  "node_modules",
  "docs",
  "screenshots",
  "dev",
]);

// The kind a directory name denotes. A trailing "s" is stripped first, so the
// singular/plural collision is caught for EVERY name without listing any of them
// (`shader` ≡ `shaders`, `level` ≡ `levels`). An unlisted name is its own kind —
// which means two unrelated directories can never be reported as duplicates.
export function kindOf(name) {
  const singular = String(name).toLowerCase().replace(/s$/, "");
  return SYNONYMS.get(singular) ?? singular;
}

function normalize(p) {
  return String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
}

// The write target as a path relative to the PROJECT ROOT — the form every comparison below assumes.
//
// Hook payloads deliver `tool_input.file_path` ABSOLUTE. Without this step the gate normalised slashes
// and stopped: with gameDir "Game" nothing ever started with "Game/" (so it returned null and never
// fired), and with gameDir "." the drive and every leading directory of the absolute path became
// "directory segments" in the walk. The gate was inert in real use — the 2026-08-13 review's finding
// #2. Same shape as the other PreToolUse gates (guard-generated, ownership-guard): absolute paths are
// made relative to the project root, relative ones are already in that form.
//
// Returns null for anything that does not resolve INSIDE the project (a different drive, a path above
// the root), which fails the write OPEN — the deliberate default for everything this gate cannot
// resolve. It runs on every Write in every project; being wrong must cost nothing.
//
// A RELATIVE path is resolved against the root like any other, NOT returned as-is: returning it
// unchanged left `../` segments in place, so the escape check below never saw them and a legitimate
// write to a sibling project (`../other-game/assets/icon.png`) walked out of this tree through
// join(gameRoot, "..") and could be BLOCKED on the OTHER project's directories — a false block on
// work this gate has no business judging.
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

// Path comparison folds case only where the FILESYSTEM folds it. On Windows and macOS `Game\` and
// `game\` are one directory, so a case-sensitive compare let `game/assets/…` slip past the gate and
// create the duplicate home it exists to prevent. On Linux they are two genuinely different
// directories and conflating them would be its own bug.
const FS_FOLDS_CASE = process.platform === "win32" || process.platform === "darwin";

// The path relative to the game tree, or null when it is outside it. `caseInsensitive` folds the
// COMPARISON only — the returned slice keeps the caller's own spelling, which is what the
// filesystem checks and the block message use.
function relToGame(fp, gameDir, caseInsensitive) {
  if (!gameDir || gameDir === ".") return fp;
  const fold = (s) => (caseInsensitive ? s.toLowerCase() : s);
  if (fold(fp) === fold(gameDir)) return null;
  return fold(fp).startsWith(`${fold(gameDir)}/`) ? fp.slice(gameDir.length + 1) : null;
}

function reasonFor({ dirName, rivals, parentRel }) {
  const where = parentRel ? `${parentRel}/` : "the game root";
  const list = rivals.map((r) => `${r}/`).join(", ");
  return [
    `BLOCKED (tree convention): this project already files that kind of thing under ${list}.`,
    `  You are creating a SECOND home for it — "${dirName}/" under ${where} — which is how a game tree`,
    "  drifts into art/ beside assets/ and screens/ beside scenes/. One kind of thing, one home.",
    `  Fix: write the file under ${rivals[0]}/ instead.`,
    `  If "${dirName}/" is genuinely a DIFFERENT kind of thing, say so deliberately — add it to`,
    `  .playdreams/config.json as {"tree":{"allow":["${dirName}"]}} — rather than letting it appear by accident.`,
  ].join("\n");
}

// Returns { block, reason }. Injected fs/config for testing. Never throws: every
// filesystem read is guarded, and an unreadable tree allows the write.
export function decide(
  payload,
  {
    root = null,
    exists = existsSync,
    readdir = readdirSync,
    loadConfig = null,
    caseInsensitive = FS_FOLDS_CASE,
  } = {},
) {
  // Creating a file is the only event that can invent a directory. Edit targets a
  // file that already exists, so its directory is already the project's answer.
  if (payload?.tool_name !== "Write") return { block: false };
  const raw = normalize(payload?.tool_input?.file_path);
  if (!raw) return { block: false };

  // The project root every path below is resolved against. The payload carries the RUNTIME's own cwd;
  // process.cwd() in a hook is whatever directory the triggering tool call happened to be in, so it is
  // the last resort, not the first.
  const projectRoot = root ?? payload?.cwd ?? process.env.HARNESS_PROJECT_DIR ?? ".";
  const fp = relToRoot(raw, projectRoot);
  if (!fp?.includes("/")) return { block: false }; // unresolvable, outside the project, or a root-level file
  // Harness internals are not the game tree.
  if (fp.startsWith(".playdreams/") || fp.includes("/.playdreams/")) return { block: false };
  // An existing file's home was already decided.
  if (exists(join(projectRoot, fp))) return { block: false };

  let cfg;
  try {
    cfg = (loadConfig ? loadConfig() : readConfig(projectRoot)) ?? {};
  } catch {
    return { block: false };
  }
  const tree = cfg.tree ?? {};
  if (tree.enabled === false) return { block: false };
  const allow = new Set((tree.allow ?? []).map((n) => String(n).toLowerCase()));

  const gameDir = normalize(gameDirRel(cfg) ?? ".").replace(/\/+$/, "") || ".";
  const rel = relToGame(fp, gameDir, caseInsensitive);
  if (!rel?.includes("/")) return { block: false }; // outside the game tree, or a file at its root
  if (NON_GAME_ROOTS.has(rel.split("/")[0])) return { block: false };

  // Only a real engine project has a game tree. This keeps the gate inert in a
  // docs-only repo and on the web lane (prototypes/<id>/, which is exempt from
  // gameDir by doctrine). A tree carrying project.godot / ProjectSettings IS an
  // engine project by its own declaration and is gated — the harness dev repo's
  // skeleton project.godot included, where the game roots are art/ + autoloads/ +
  // tests/ and everything else is a NON_GAME_ROOT.
  const gameRoot = gameDir === "." ? projectRoot : join(projectRoot, gameDir);
  const isEngineProject =
    exists(join(gameRoot, "project.godot")) || exists(join(gameRoot, "ProjectSettings"));
  if (!isEngineProject) return { block: false };

  // Walk down to the FIRST directory level that does not exist yet — that is the
  // one this write would create. Deeper levels can't be compared (their parents
  // don't exist either), and shallower ones are already the project's answer.
  const segments = rel.split("/").slice(0, -1); // directories only
  for (let i = 0; i < segments.length; i++) {
    const dirName = segments[i];
    const parentRel = segments.slice(0, i).join("/");
    const parentAbs = parentRel ? join(gameRoot, parentRel) : gameRoot;
    if (exists(join(parentAbs, dirName))) continue; // already a home
    if (allow.has(dirName.toLowerCase())) return { block: false };

    const kind = kindOf(dirName);
    let entries;
    try {
      entries = readdir(parentAbs, { withFileTypes: true });
    } catch {
      return { block: false }; // parent unreadable — nothing to compare against
    }
    const rivals = entries
      .filter(
        (e) =>
          e?.isDirectory?.() &&
          !e.name.startsWith(".") &&
          !NON_GAME_ROOTS.has(e.name) &&
          !allow.has(e.name.toLowerCase()),
      )
      .map((e) => e.name)
      .filter((n) => kindOf(n) === kind)
      .sort();
    if (rivals.length) return { block: true, reason: reasonFor({ dirName, rivals, parentRel }) };
    return { block: false }; // a genuinely new kind — the project's first answer for it
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = decide(payload);
  if (!d.block) process.exit(0);
  await logHookGateBlock(
    "tree-convention",
    (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/"),
  );
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
