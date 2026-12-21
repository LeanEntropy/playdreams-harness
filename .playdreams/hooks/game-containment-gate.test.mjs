// The containment gate: the portability violations block, every legitimate layout passes,
// and everything unresolvable fails OPEN. A false block gets reverted, so the allow cases
// deliberately outnumber the deny ones.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide } from "./game-containment-gate.mjs";

function project({ files = {}, config = null, state = null } = {}) {
  const dir = makeTempDir("containment-");
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  mkdirSync(join(dir, ".playdreams", "var", "state"), { recursive: true });
  if (config) writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify(config));
  if (state)
    writeFileSync(
      join(dir, ".playdreams", "var", "state", "scope-state.json"),
      JSON.stringify(state),
    );
  return dir;
}

function write(dir, rel, content = "") {
  return decide(
    { tool_name: "Write", tool_input: { file_path: join(dir, rel), content } },
    { root: dir },
  );
}

function withProject(opts, fn) {
  const dir = project(opts);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GODOT_SUBDIR = { engine: "godot", gameDir: "Game", gameDirMode: "subdir" };
const WEB_SUBDIR = { engine: "web", gameDir: "orbit", gameDirMode: "subdir" };
const WEB_WORKSPACE = { engine: "web", gameDir: ".", gameDirMode: "prototypes-workspace" };
const PHASER_PKG = JSON.stringify({ name: "g", dependencies: { phaser: "^4.0.0" } });

const GODOT_ROOT = { engine: "godot", gameDir: ".", gameDirMode: "repo-root" };

// ── A LINKED WORKTREE IS THE SAME REPO ────────────────────────────────────────

test("a harness file under a worktree prefix classifies as a harness file, not a game file", () => {
  // REGRESSION: with gameDir ".", every Write into `.worktrees/<name>/.playdreams/…` was blocked as
  // "a harness file INSIDE the game directory" — so agents learned to bypass the gate with Bash.
  withProject({ config: GODOT_ROOT }, (dir) => {
    assert.equal(write(dir, ".playdreams/var/state/x.json", "{}").block, false, "control");
    assert.equal(write(dir, ".worktrees/wip/.playdreams/var/state/x.json", "{}").block, false);
    assert.equal(write(dir, ".worktrees/wip/.playdreams/scripts/x.mjs", "//").block, false);
  });
});

test("a GAME file under a worktree prefix is still judged as a game file", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    const d = write(
      dir,
      ".worktrees/wip/Game/scripts/p.gd",
      'var t = preload("../../art/hero.png")',
    );
    assert.equal(d.block, true, "an escaping reference inside a worktree checkout still blocks");
  });
});

// ── DIRECTION OUT: nothing the game needs may live outside it ─────────────────

test("BLOCKS a Godot scene referencing art above the game root", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    const d = write(
      dir,
      "Game/scenes/main.tscn",
      '[ext_resource type="Texture2D" path="../../shared-art/hero.png" id="1"]',
    );
    assert.equal(d.block, true);
    assert.match(d.reason, /BLOCKED \(game containment\)/);
    assert.match(d.reason, /SELF-CONTAINED/);
    assert.match(d.reason, /shared-art\/hero\.png/);
    assert.match(d.reason, /above the game root/);
  });
});

test("BLOCKS an absolute path in a preload — it names this machine only", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    const d = write(dir, "Game/scripts/p.gd", 'var t = preload("C:/art/hero.png")');
    assert.equal(d.block, true);
    assert.match(d.reason, /absolute path/);
  });
});

test("BLOCKS a web import climbing out of the game dir", () => {
  withProject({ config: WEB_SUBDIR }, (dir) => {
    const d = write(dir, "orbit/src/main.ts", 'import cfg from "../../tooling/cfg";');
    assert.equal(d.block, true);
    assert.match(d.reason, /tooling\/cfg/);
  });
});

test("BLOCKS a package.json file: dependency pointing outside", () => {
  withProject({ config: WEB_SUBDIR }, (dir) => {
    const d = write(
      dir,
      "orbit/package.json",
      JSON.stringify({ dependencies: { shared: "file:../../packages/shared" } }),
    );
    assert.equal(d.block, true);
  });
});

test("BLOCKS a tsconfig extending a file above the game root", () => {
  withProject({ config: WEB_SUBDIR }, (dir) => {
    assert.equal(
      write(dir, "orbit/tsconfig.json", JSON.stringify({ extends: "../../tsconfig.base.json" }))
        .block,
      true,
    );
  });
});

test("BLOCKS an escape inside a PROTOTYPE — each prototype is its own game root", () => {
  withProject({ config: WEB_WORKSPACE }, (dir) => {
    const d = write(dir, "prototypes/orbit/src/main.ts", 'import a from "../../shared/a";');
    assert.equal(d.block, true);
    assert.match(d.reason, /prototypes\/orbit\//);
  });
});

test("BLOCKS on Edit too — an escape can be introduced by editing", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    const d = decide(
      {
        tool_name: "Edit",
        tool_input: {
          file_path: join(dir, "Game/scripts/p.gd"),
          old_string: "x",
          new_string: 'preload("../../outside/x.png")',
        },
      },
      { root: dir },
    );
    assert.equal(d.block, true);
  });
});

// ── DIRECTION IN: no harness file inside the game ─────────────────────────────

test("BLOCKS a harness file written INSIDE the game directory", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    for (const f of [
      "Game/.playdreams/config.json",
      "Game/CLAUDE.md",
      "Game/.claude/settings.json",
    ]) {
      const d = write(dir, f, "x");
      assert.equal(d.block, true, f);
      assert.match(d.reason, /harness file/);
      assert.match(d.reason, /both ways/);
    }
  });
});

test("BLOCKS a marker that would root the game at a harness-bearing repo root", () => {
  // The originally reported defect, restated as portability: a game rooted at "."
  // contains .playdreams/ and can never be lifted out on its own.
  withProject({ config: { engine: "godot" } }, (dir) => {
    const d = write(dir, "project.godot", "config_version=5\n");
    assert.equal(d.block, true);
    assert.match(d.reason, /contains the harness/);
    assert.match(d.reason, /game-dir\.mjs --set Game/);
    assert.match(d.reason, /web — any name is fine/);
  });
});

// ── THE LEGITIMATE LAYOUTS: none of these may ever block ──────────────────────

test("ALLOWS a self-contained game — engine-internal references travel with the tree", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    assert.equal(write(dir, "Game/project.godot", "config_version=5\n").block, false);
    assert.equal(
      write(dir, "Game/scenes/main.tscn", '[ext_resource path="res://art/hero.png" id="1"]').block,
      false,
    );
    assert.equal(write(dir, "Game/scripts/p.gd", 'preload("res://scenes/m.tscn")').block, false);
    assert.equal(write(dir, "Game/scripts/p.gd", 'var f = "user://save.dat"').block, false);
  });
});

test("ALLOWS a ../ that resolves back INSIDE the game tree", () => {
  withProject({ config: WEB_SUBDIR }, (dir) => {
    assert.equal(write(dir, "orbit/src/scenes/Boot.ts", 'import c from "../config";').block, false);
    assert.equal(
      write(dir, "orbit/src/a/b/c.ts", 'import x from "../../shared/x";').block,
      false,
      "climbs two, lands in orbit/src/shared — still inside",
    );
  });
});

test("ALLOWS bare npm specifiers and URLs", () => {
  withProject({ config: WEB_SUBDIR }, (dir) => {
    assert.equal(
      write(dir, "orbit/src/main.ts", 'import Phaser from "phaser";\nimport { a } from "@scope/p";')
        .block,
      false,
    );
    assert.equal(
      write(dir, "orbit/index.html", '<script src="https://cdn/x.js"></script>').block,
      false,
    );
  });
});

test("ALLOWS a ../ in a COMMENT — only real reference syntax is a candidate", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    const gd = "extends Node\n# art used to live in ../../shared/art/\nfunc _ready(): pass\n";
    assert.equal(write(dir, "Game/scripts/p.gd", gd).block, false);
  });
});

test("ALLOWS a web prototype under prototypes/<id>/ — ANY name is fine for web", () => {
  withProject({ config: WEB_WORKSPACE }, (dir) => {
    assert.equal(write(dir, "prototypes/orbit/package.json", PHASER_PKG).block, false);
    assert.equal(write(dir, "prototypes/orbit/src/main.ts", 'import "phaser";').block, false);
    // And no advisory either: web has no preferred directory name.
    assert.equal(write(dir, "prototypes/orbit/package.json", PHASER_PKG).warn, undefined);
  });
});

test("ALLOWS harness files at the REPO ROOT — that is where they belong", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    assert.equal(write(dir, "CLAUDE.md", "x").block, false);
    assert.equal(write(dir, "docs/GDD.md", "# GDD").block, false);
    assert.equal(write(dir, ".playdreams/var/state/x.json", "{}").block, false);
  });
});

test("ALLOWS an established repo-root project — grandfathered, never blocked", () => {
  // Onboarding installs the harness INTO an existing game, so the marker predates it.
  // Such a project cannot satisfy portability, but breaking it would be worse; the
  // doctor reports it with a remedy instead.
  withProject(
    { config: { engine: "godot" }, files: { "project.godot": "config_version=5\n" } },
    (dir) => {
      assert.equal(write(dir, "project.godot", "x").block, false);
      assert.equal(write(dir, "scripts/p.gd", 'preload("res://x.tscn")').block, false);
    },
  );
});

test("ALLOWS a recorded repo-root project's writes, including harness-adjacent paths", () => {
  withProject({ config: { engine: "godot", gameDir: ".", gameDirMode: "repo-root" } }, (dir) => {
    assert.equal(write(dir, "project.godot", "config_version=5\n").block, false);
    assert.equal(write(dir, "scripts/p.gd", 'preload("res://x.tscn")').block, false);
  });
});

test("repo-root mode ALLOWS the harness's own root files — the repo IS the game", () => {
  // REGRESSION: an onboarded repo-root game had every Write to CLAUDE.md / .mcp.json /
  // AGENTS.md blocked as "a harness file inside the game", though the docs promise
  // repo-root games are never blocked and those files can only live at the root.
  withProject({ config: GODOT_ROOT }, (dir) => {
    for (const f of ["CLAUDE.md", ".mcp.json", "AGENTS.md", "docs/CLAUDE.md", "scripts/AGENTS.md"])
      assert.equal(write(dir, f, "x").block, false, f);
    assert.equal(write(dir, ".claude/settings.json", "{}").block, false);
  });
});

test("repo-root mode still BLOCKS harness state nested below the root, and escapes", () => {
  withProject({ config: GODOT_ROOT }, (dir) => {
    for (const f of ["scenes/.playdreams/config.json", "scripts/_bmad/x.md", "art/harness-dev/x"]) {
      const d = write(dir, f, "x");
      assert.equal(d.block, true, f);
      assert.match(d.reason, /harness file/);
    }
    const esc = write(dir, "scripts/p.gd", 'var t = preload("../../outside/hero.png")');
    assert.equal(esc.block, true, "an escaping reference still blocks in repo-root mode");
  });
});

test("subdir mode is unchanged: harness root files nested in the game still block", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    for (const f of ["Game/.mcp.json", "Game/AGENTS.md", "Game/docs/CLAUDE.md"])
      assert.equal(write(dir, f, "x").block, true, f);
  });
});

// ── the NAME preference is an ADVISORY, never a block ─────────────────────────

test("a non-preferred Godot directory name WARNS, and never blocks", () => {
  withProject({ config: { engine: "godot", gameDir: "MyGame", gameDirMode: "subdir" } }, (dir) => {
    const d = write(dir, "MyGame/project.godot", "config_version=5\n");
    assert.equal(d.block, false, "the name is a preference, not the rule");
    assert.equal(d.warn, true);
    assert.match(d.reason, /preferred under "Game\/"/);
    assert.match(d.reason, /a preference, not a requirement/);
  });
});

test("the preferred name produces no advisory at all", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    assert.equal(write(dir, "Game/project.godot", "config_version=5\n").warn, undefined);
  });
});

// ── FAIL-OPEN PATHS ───────────────────────────────────────────────────────────

test("fails open: non-write tools, empty and malformed payloads", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    for (const tool of ["Read", "Bash", "Task", "Glob"])
      assert.equal(
        decide(
          { tool_name: tool, tool_input: { file_path: join(dir, "Game/x.gd") } },
          { root: dir },
        ).block,
        false,
        tool,
      );
    assert.equal(decide({ tool_name: "Write", tool_input: {} }, { root: dir }).block, false);
    assert.equal(decide({}, { root: dir }).block, false);
    assert.equal(decide(null, { root: dir }).block, false);
  });
});

test("fails open: unknown engine, no config, unsupported engine", () => {
  withProject({}, (dir) => {
    assert.equal(
      write(dir, "Game/scenes/m.tscn", '[ext_resource path="../../x.png"]').block,
      false,
    );
  });
  withProject({ config: { engine: "unreal", gameDir: "Game", gameDirMode: "subdir" } }, (dir) => {
    assert.equal(
      write(dir, "Game/scenes/m.tscn", '[ext_resource path="../../x.png"]').block,
      false,
    );
  });
});

test("fails open: the harness's own shipped templates are never gated", () => {
  withProject({ config: WEB_SUBDIR }, (dir) => {
    assert.equal(
      write(dir, ".playdreams/engines/web/templates/phaser-vite/src/main.ts", 'import "../../x";')
        .block,
      false,
    );
    assert.equal(write(dir, "node_modules/p/index.js", 'require("../../x")').block, false);
    assert.equal(write(dir, "harness-dev/notes/x.ts", 'import "../../y";').block, false);
  });
});

test("fails open: a path outside the project entirely", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    assert.equal(
      write(dir, "../elsewhere/scenes/m.tscn", '[ext_resource path="../../x.png"]').block,
      false,
    );
  });
});

test("fails open: the {gameContainment:{enabled:false}} escape hatch", () => {
  withProject({ config: { ...GODOT_SUBDIR, gameContainment: { enabled: false } } }, (dir) => {
    assert.equal(
      write(dir, "Game/scenes/m.tscn", '[ext_resource path="../../x.png"]').block,
      false,
    );
    assert.equal(write(dir, "Game/CLAUDE.md", "x").block, false);
  });
});

test("fails open: an unreadable config and a throwing fs", () => {
  withProject({ config: GODOT_SUBDIR }, (dir) => {
    const payload = {
      tool_name: "Write",
      tool_input: { file_path: join(dir, "project.godot"), content: "config_version=5" },
    };
    assert.equal(
      decide(payload, {
        root: dir,
        loadConfig: () => {
          throw new Error("boom");
        },
      }).block,
      false,
    );
    assert.equal(
      decide(
        { tool_name: "Write", tool_input: { file_path: join(dir, "project.godot"), content: "x" } },
        {
          root: dir,
          loadConfig: () => ({ engine: "godot" }),
          readdir: () => {
            throw new Error("boom");
          },
        },
      ).block,
      false,
    );
  });
});

test("fails open: a workspace-level file in a prototypes workspace belongs to no game", () => {
  withProject({ config: WEB_WORKSPACE }, (dir) => {
    assert.equal(write(dir, "package.json", JSON.stringify({ name: "workspace" })).block, false);
    assert.equal(write(dir, "prototypes/README.md", "x").block, false);
  });
});
