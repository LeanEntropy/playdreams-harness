import assert from "node:assert/strict";
import { isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { decide, kindOf } from "./tree-convention-gate.mjs";

// A fake game tree: a set of posix paths that "exist" (dirs listed as dirs), addressed
// RELATIVE to the tree's root. `root` defaults to "." so paths compare as-written; a test
// that needs the absolute payloads hooks really deliver passes an absolute root, and every
// path the gate hands back is folded to root-relative here the same way real fs calls would
// resolve it.
function fakeTree({ dirs = [], files = [], gameDir = ".", config = {}, root = "." } = {}) {
  const dirSet = new Set(dirs.map((d) => d.replace(/\/+$/, "")));
  const fileSet = new Set(files);
  const absRoot = resolve(root);
  const norm = (p) => {
    const s = String(p).replaceAll("\\", "/").replace(/^\.\//, "");
    if (!isAbsolute(s)) return s;
    return relative(absRoot, resolve(s)).replaceAll("\\", "/");
  };
  return {
    root,
    exists: (p) => dirSet.has(norm(p)) || fileSet.has(norm(p)),
    readdir: (p) => {
      const n = norm(p);
      const parent = n === "." || n === "" ? "" : n;
      const prefix = parent ? `${parent}/` : "";
      const kids = new Set();
      for (const d of dirSet) {
        if (!d.startsWith(prefix)) continue;
        const rest = d.slice(prefix.length);
        if (!rest || rest.includes("/")) continue;
        kids.add(rest);
      }
      return [...kids].map((name) => ({ name, isDirectory: () => true }));
    },
    loadConfig: () => ({ gameDir, ...config }),
  };
}

const write = (fp) => ({ tool_name: "Write", tool_input: { file_path: fp } });
const edit = (fp) => ({ tool_name: "Edit", tool_input: { file_path: fp } });

// A minimal Godot project that already files art under art/.
const godotWithArt = () =>
  fakeTree({ dirs: ["art", "scenes", "scripts"], files: ["project.godot"] });

test("kindOf collapses singular/plural without any table", () => {
  assert.equal(kindOf("autoloads"), kindOf("autoload"));
  assert.equal(kindOf("shaders"), kindOf("shader"));
  assert.equal(kindOf("levels"), kindOf("level"));
});

test("kindOf collapses the harness's own declared synonyms", () => {
  assert.equal(kindOf("assets"), kindOf("art"));
  assert.equal(kindOf("screens"), kindOf("scenes"));
  assert.equal(kindOf("src"), kindOf("scripts"));
});

test("kindOf keeps genuinely different kinds apart (no guessing)", () => {
  assert.notEqual(kindOf("resources"), kindOf("data"));
  assert.notEqual(kindOf("data"), kindOf("config"));
  assert.notEqual(kindOf("themes"), kindOf("ui"));
});

test("blocks inventing a SECOND home for a kind the project already files", () => {
  const d = decide(write("assets/tile.png"), godotWithArt());
  assert.equal(d.block, true);
  assert.match(d.reason, /already files that kind of thing under art\//);
  assert.match(d.reason, /write the file under art\/ instead/);
});

test("blocks the singular/plural duplicate (autoload beside autoloads)", () => {
  const t = fakeTree({ dirs: ["autoloads", "scripts"], files: ["project.godot"] });
  assert.equal(decide(write("autoload/game_state.gd"), t).block, true);
});

test("blocks screens/ when the project already has scenes/", () => {
  assert.equal(decide(write("screens/menu.tscn"), godotWithArt()).block, true);
});

test("blocks a duplicate home at ANY depth, not just the game root", () => {
  const t = fakeTree({
    dirs: ["scenes", "scenes/ui", "scripts"],
    files: ["project.godot"],
  });
  const d = decide(write("scenes/gui/popup.tscn"), t);
  assert.equal(d.block, true);
  assert.match(d.reason, /under scenes\//);
});

test("allows writing into the home the project already has", () => {
  assert.equal(decide(write("art/tile.png"), godotWithArt()).block, false);
  assert.equal(decide(write("art/tiles/bamboo.png"), godotWithArt()).block, false);
});

test("allows a genuinely new kind — the project's first answer for it", () => {
  assert.equal(decide(write("shaders/water.gdshader"), godotWithArt()).block, false);
  assert.equal(decide(write("levels/01.tres"), godotWithArt()).block, false);
});

// The fail-open property that makes this safe to ship into existing projects:
// the gate only ever inspects a directory that does NOT exist yet, so no layout
// already on disk can be blocked — however duplicated it already is.
test("FAILS OPEN on a tree that already has both homes (predates the gate)", () => {
  const t = fakeTree({ dirs: ["art", "assets", "scenes"], files: ["project.godot"] });
  assert.equal(decide(write("assets/tile.png"), t).block, false);
  assert.equal(decide(write("art/tile.png"), t).block, false);
  assert.equal(decide(write("assets/deep/new/tile.png"), t).block, false);
});

test("is inert outside an engine project (harness dev repo, docs-only repo, web lane)", () => {
  const t = fakeTree({ dirs: ["art", "scenes"] }); // no project.godot / ProjectSettings
  assert.equal(decide(write("assets/tile.png"), t).block, false);
});

test("activates on a Unity project via ProjectSettings/", () => {
  const t = fakeTree({ dirs: ["Assets", "ProjectSettings"], files: ["ProjectSettings"] });
  assert.equal(decide(write("Art/logo.png"), t).block, true);
});

test("honours gameDir: gates inside it, ignores paths outside it", () => {
  const t = fakeTree({
    dirs: ["Game", "Game/art", "Game/scenes", "docs"],
    files: ["Game/project.godot"],
    gameDir: "Game",
  });
  assert.equal(decide(write("Game/assets/tile.png"), t).block, true);
  assert.equal(decide(write("docs/assets/diagram.png"), t).block, false);
});

// With gameDir "." the game tree and the project scaffolding share a parent, so the
// gate must know which top-level directories are not the game.
test("never gates harness/dev/vendored roots, even at gameDir '.'", () => {
  const t = fakeTree({
    dirs: ["art", "docs", "harness-dev", "_bmad", "node_modules"],
    files: ["project.godot"],
  });
  assert.equal(decide(write("harness-dev/reports/assets/x.png"), t).block, false);
  assert.equal(decide(write("docs/assets/diagram.png"), t).block, false);
  assert.equal(decide(write("_bmad/gds/assets/x.md"), t).block, false);
});

test("a harness/dev root is never counted as a RIVAL home", () => {
  // `docs/` must not make `doc/` look like a duplicate of a game directory.
  const t = fakeTree({ dirs: ["docs", "scenes"], files: ["project.godot"] });
  assert.equal(decide(write("doc/notes.tres"), t).block, false);
});

test("never gates harness internals under .playdreams/", () => {
  const t = fakeTree({ dirs: ["art"], files: ["project.godot"] });
  assert.equal(decide(write(".playdreams/code-templates/x/assets/a.png"), t).block, false);
  assert.equal(decide(write("Game/.playdreams/var/assets/a.json"), t).block, false);
});

test("ignores Edit (its directory is already the project's answer)", () => {
  assert.equal(decide(edit("assets/tile.png"), godotWithArt()).block, false);
});

test("ignores a write to an existing file", () => {
  const t = fakeTree({
    dirs: ["art", "assets"],
    files: ["project.godot", "assets/tile.png"],
  });
  assert.equal(decide(write("assets/tile.png"), t).block, false);
});

test("ignores a file at the game root (no directory invented)", () => {
  assert.equal(decide(write("project.godot"), godotWithArt()).block, false);
});

test('config {"tree":{"allow":[...]}} exempts a deliberate second home', () => {
  const t = fakeTree({
    dirs: ["art", "scenes", "scripts"],
    files: ["project.godot"],
    config: { tree: { allow: ["assets"] } },
  });
  assert.equal(decide(write("assets/tile.png"), t).block, false);
});

test('config {"tree":{"enabled":false}} turns the gate off', () => {
  const t = fakeTree({
    dirs: ["art", "scenes"],
    files: ["project.godot"],
    config: { tree: { enabled: false } },
  });
  assert.equal(decide(write("assets/tile.png"), t).block, false);
});

test("handles Windows backslash paths", () => {
  assert.equal(decide(write("assets\\tile.png"), godotWithArt()).block, true);
});

test("fails open when the config cannot be read", () => {
  const t = godotWithArt();
  t.loadConfig = () => {
    throw new Error("boom");
  };
  assert.equal(decide(write("assets/tile.png"), t).block, false);
});

// ── REGRESSION (2026-08-13 adversarial review, finding #2) ───────────────────
// Hook payloads deliver `tool_input.file_path` ABSOLUTE. The gate normalised slashes but never made
// the path project-relative, so with gameDir "Game" nothing ever started with "Game/" (→ null → no
// block) and with gameDir "." the drive and every leading directory of the absolute path became
// "directory segments" in the walk. The gate this shipped was inert in real use.

const PROJ = resolve(process.cwd(), "fixture-project");
const absWrite = (...parts) => write(join(PROJ, ...parts));

test("REGRESSION: an ABSOLUTE file_path under gameDir is resolved and gated", () => {
  const t = fakeTree({
    dirs: ["Game", "Game/art", "Game/scenes"],
    files: ["Game/project.godot"],
    gameDir: "Game",
    root: PROJ,
  });
  const d = decide(absWrite("Game", "assets", "tile.png"), t);
  assert.equal(d.block, true, "the absolute payload a hook actually delivers must be gated");
  assert.match(d.reason, /already files that kind of thing under art\//);
});

test("REGRESSION: an ABSOLUTE file_path at gameDir '.' walks the GAME tree, not the drive", () => {
  const t = fakeTree({ dirs: ["art", "scenes"], files: ["project.godot"], root: PROJ });
  assert.equal(decide(absWrite("assets", "tile.png"), t).block, true);
  // ...and the correctly-filed write still passes, so the fix did not just make everything block.
  assert.equal(decide(absWrite("art", "tile.png"), t).block, false);
});

test("an absolute path OUTSIDE the project fails open (nothing resolvable to compare)", () => {
  const t = fakeTree({
    dirs: ["Game", "Game/art"],
    files: ["Game/project.godot"],
    gameDir: "Game",
    root: PROJ,
  });
  assert.equal(decide(write(resolve(PROJ, "..", "elsewhere/assets/x.png")), t).block, false);
});

test("the absolute path still honours the escape hatches and the harness-internal skip", () => {
  const t = fakeTree({
    dirs: ["Game", "Game/art"],
    files: ["Game/project.godot"],
    gameDir: "Game",
    root: PROJ,
    config: { tree: { allow: ["assets"] } },
  });
  assert.equal(decide(absWrite("Game", "assets", "tile.png"), t).block, false);
  const t2 = fakeTree({
    dirs: ["Game", "Game/art"],
    files: ["Game/project.godot"],
    gameDir: "Game",
    root: PROJ,
  });
  assert.equal(decide(absWrite("Game", ".playdreams", "var", "assets", "a.json"), t2).block, false);
});

// The payload's own cwd is the runtime's project root; process.cwd() in a hook is whatever
// directory the triggering tool call happened to be in, so it is the last resort, not the first.
test("resolves against the payload's cwd when no root is injected", () => {
  const t = fakeTree({
    dirs: ["Game", "Game/art", "Game/scenes"],
    files: ["Game/project.godot"],
    gameDir: "Game",
    root: PROJ,
  });
  const payload = { ...absWrite("Game", "assets", "tile.png"), cwd: PROJ };
  const d = decide(payload, { exists: t.exists, readdir: t.readdir, loadConfig: t.loadConfig });
  assert.equal(d.block, true);
});

// ── REGRESSION (2026-08-13 second review, finding #1) ────────────────────────
// relToRoot short-circuited on `!isAbsolute(fp)` and returned the RELATIVE path unchanged, `../`
// segments intact — so its own contract ("returns null for anything that does not resolve INSIDE
// the project, which fails the write OPEN") only ever held for absolute paths. A legitimate write
// to a sibling project then walked out of the tree through join(gameRoot, "..") and could be
// BLOCKED on the unrelated project's directories.
test("REGRESSION: a RELATIVE path that escapes the project fails open, never blocks", () => {
  const sibling = () =>
    fakeTree({
      dirs: ["art", "..", "../other-game", "../other-game/art"],
      files: ["project.godot"],
    });
  assert.equal(
    decide(write("../other-game/assets/icon.png"), sibling()).block,
    false,
    "a write into a DIFFERENT project must never be gated by this project's layout",
  );
  assert.equal(decide(write("..\\other-game\\assets\\icon.png"), sibling()).block, false);
  // ...and an ordinary relative in-project path is still resolved and gated.
  assert.equal(decide(write("assets/tile.png"), godotWithArt()).block, true);
});

// ── REGRESSION (2026-08-13 second review, finding #2) ────────────────────────
// relToGame compared the path to gameDir with a case-SENSITIVE startsWith. On Windows/macOS
// `game\` and `Game\` are the same directory, so `game/assets/…` slipped past the gate and created
// the duplicate home the gate exists to prevent. On Linux they are genuinely different directories
// and must stay distinct — so the comparison is folded exactly where the filesystem folds it, and
// both semantics are asserted on every platform via the injectable flag.
test("REGRESSION: gameDir matches case-insensitively exactly where the filesystem does", () => {
  const nested = () =>
    fakeTree({
      dirs: ["Game", "Game/art", "Game/scenes"],
      files: ["Game/project.godot"],
      gameDir: "Game",
    });
  const p = write("game/assets/new.png");

  // Case-insensitive filesystem (Windows, macOS): `game/` IS `Game/` — the second art home is caught.
  const ci = decide(p, { ...nested(), caseInsensitive: true });
  assert.equal(ci.block, true, "on a case-folding filesystem this is a duplicate home");
  assert.match(ci.reason, /already files that kind of thing under art\//);

  // Case-sensitive filesystem (Linux): `game/` is a different directory — outside the game tree, fail open.
  assert.equal(decide(p, { ...nested(), caseInsensitive: false }).block, false);

  // The default follows the platform the harness is actually running on.
  const folds = process.platform === "win32" || process.platform === "darwin";
  assert.equal(decide(p, nested()).block, folds);

  // The path spelling the caller used is preserved for the filesystem checks (the fold is for
  // COMPARISON only): a correctly-filed write under the same odd casing still passes.
  assert.equal(
    decide(write("game/art/new.png"), { ...nested(), caseInsensitive: true }).block,
    false,
  );
});

test("fails open when the parent directory cannot be listed", () => {
  const t = godotWithArt();
  t.readdir = () => {
    throw new Error("EACCES");
  };
  assert.equal(decide(write("assets/tile.png"), t).block, false);
});
