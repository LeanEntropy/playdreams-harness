import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { materialityVerdict } from "../scripts/materiality.mjs";
import { decide, owedNames, writeClass } from "./materiality-gate.mjs";

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "pretool-dispatch.mjs");

const SCREENS = [
  "| # | Screen / popup | Kind | Status |",
  "|---|---|---|---|",
  "| S1 | **Home** | full screen | `[observed]` |",
  "| P1 | **More Lives!** | modal card | `[observed]` |",
].join("\n");
const GDD =
  "The gameplay HUD.\n\n| Piece | Shape |\n|---|---|\n| crate | box |\n| jar | cylinder |\n";

// Two trees: one that VIOLATES the rule completely (the G38 state) and one that satisfies it.
function project({ compliant = false, gameDir = "Game" } = {}) {
  const root = makeTempDir("matgate-");
  const put = (rel, body) => {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put(".playdreams/config.json", JSON.stringify({ engine: "godot", gameDir }));
  put("docs/screens-flowchart.md", SCREENS);
  put("docs/GDD.md", GDD);
  put(`${gameDir}/project.godot`, "config_version=5\n");
  if (compliant) {
    for (const rel of [
      "screens/home.tscn",
      "popups/more_lives.tscn",
      "ui/hud.tscn",
      "objects/crate.tscn",
      "objects/jar.tscn",
    ])
      put(`${gameDir}/${rel}`, "[gd_scene]\n");
    for (const rel of ["art/textures/crate.png", "art/textures/jar.png"])
      put(`${gameDir}/${rel}`, "png");
    put(`${gameDir}/levels/levels.json`, "[]");
  }
  return root;
}

const write = (file_path, content = "") => ({
  tool_name: "Write",
  tool_input: { file_path, content },
});

// ── arm 1: completion ───────────────────────────────────────────────────────
test("FIRES: a completion record may not be written while the rule is violated", () => {
  const d = decide(write("results/reference-route.json", "{}"), { root: project() });
  assert.equal(d.block, true);
  assert.match(d.reason, /^BLOCKED \(materiality\): refusing to write a completion record/);
  assert.match(d.reason, /\[X\] screen:/);
  assert.match(d.reason, /S1 Home/);
  assert.match(d.reason, /may not reach a FINISHED state/);
});

test("PASSES: the same completion record on a compliant tree", () => {
  assert.deepEqual(
    decide(write("results/reference-route.json", "{}"), { root: project({ compliant: true }) }),
    { block: false },
  );
});

// THE G36 PROPERTY, ASSERTED DIRECTLY. tree-convention-gate.mjs did
// `if (!isEngineProject) return {block:false}` and was therefore inert for this project's whole
// life. This gate must do the OPPOSITE: absent structure is the violation, not the exemption.
test("FAILS CLOSED: no engine project — the completion write is BLOCKED, never exempted", () => {
  const root = makeTempDir("matgate-bare-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game" }),
  );
  const d = decide(write("results/reference-route.json", "{}"), { root });
  assert.equal(d.block, true, "an unstructured project must not be able to record itself as done");
  assert.match(d.reason, /engineProject/);
});

test("FAILS CLOSED: an unknown engine blocks the completion write rather than passing it", () => {
  const root = makeTempDir("matgate-eng-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ engine: "unreal" }));
  const d = decide(write(".playdreams/var/state/feature-verify.json", "{}"), { root });
  assert.equal(d.block, true);
  assert.match(d.reason, /no artifact mapping exists/);
});

// ── arm 2: exactly one visual-asset root ────────────────────────────────────
test("FIRES: a write into a second visual-asset root, naming the rename", () => {
  const d = decide(write("Game/assets/ui/coin.png", "png"), { root: project({ compliant: true }) });
  assert.equal(d.block, true);
  assert.match(d.reason, /`assets\/` is a SECOND visual-asset root/);
  assert.match(d.reason, /Write it here instead: {2}Game\/art\/assets\/coin\.png/);
});

test("PASSES: `art/textures/` is the prescribed subdirectory layout", () => {
  assert.deepEqual(
    decide(write("Game/art/textures/coin.png", "png"), { root: project({ compliant: true }) }),
    { block: false },
  );
});

// ── arm 3: worsening ────────────────────────────────────────────────────────
const RUNTIME_SCREEN = "func _build_home() -> void:\n\tvar p := Panel.new()\n\tadd_child(p)\n";

test("FIRES: new runtime-built visuals for a screen the design names and the build has no scene for", () => {
  const d = decide(write("Game/scripts/home_screen.gd", RUNTIME_SCREEN), { root: project() });
  assert.equal(d.block, true);
  assert.match(d.reason, /constructs visuals at runtime/);
  assert.match(d.reason, /screen: Home/);
  assert.match(d.reason, /producers are never gated/);
});

test("PASSES: the same write once the scene exists — the gate releases when the rule is met", () => {
  assert.deepEqual(
    decide(write("Game/scripts/home_screen.gd", RUNTIME_SCREEN), {
      root: project({ compliant: true }),
    }),
    { block: false },
  );
});

test("PASSES: a BAKE PRODUCER is exempt — generate at author time is the sanctioned way out", () => {
  const producer = `${RUNTIME_SCREEN}\tResourceSaver.save(scene, "res://screens/home.tscn")\n`;
  assert.deepEqual(decide(write("Game/scripts/home_screen.gd", producer), { root: project() }), {
    block: false,
  });
  assert.deepEqual(
    decide(write("Game/tools/bake_screens.gd", RUNTIME_SCREEN), { root: project() }),
    { block: false },
  );
});

test("PASSES: early scaffolding — code that builds no visuals, and code naming nothing the design owes", () => {
  const root = project();
  assert.deepEqual(
    decide(
      write(
        "Game/scripts/save_game.gd",
        "func save() -> void:\n\tvar f := FileAccess.open(p, 2)\n",
      ),
      { root },
    ),
    { block: false },
  );
  assert.deepEqual(
    decide(write("Game/scripts/audio.gd", "var s := AudioStreamPlayer.new()\n"), { root }),
    { block: false },
  );
});

test("PASSES: writing the missing scene itself is never gated", () => {
  assert.deepEqual(decide(write("Game/screens/home.tscn", "[gd_scene]\n"), { root: project() }), {
    block: false,
  });
});

test("the harness, tests and design documents are never gated", () => {
  const root = project();
  for (const p of [
    ".playdreams/scripts/x.mjs",
    "Game/tests/unit/test_x.gd",
    "docs/GDD.md",
    "README.md",
  ])
    assert.deepEqual(decide(write(p, RUNTIME_SCREEN), { root }), { block: false }, p);
});

// ── classification and the owed set ─────────────────────────────────────────
test("writeClass separates the three gated classes from everything else", () => {
  assert.equal(writeClass("results/reference-route.json", "Game"), "completion");
  assert.equal(writeClass(".playdreams/var/state/release-verify.json", "Game"), "completion");
  assert.equal(writeClass("Game/sprites/x.png", "Game"), "asset-root");
  assert.equal(writeClass("Game/scripts/a.gd", "Game"), "runtime-visual");
  assert.equal(writeClass("Game/art/x.png", "Game"), null);
  assert.equal(writeClass("scripts/a.gd", "Game"), null, "outside the engine project");
  assert.equal(writeClass("", "Game"), null);
});

test("owedNames comes from the verdict's own violations, never from a list here", () => {
  const owed = owedNames(materialityVerdict({ root: project() }));
  assert.deepEqual(owed.map((o) => o.name).sort(), ["Home", "More Lives!", "crate", "jar"]);
  assert.deepEqual(owedNames(materialityVerdict({ root: project({ compliant: true }) })), []);
});

// ── the deny contract, through the real dispatcher ──────────────────────────
test("the dispatcher denies with the PreToolUse JSON payload alone on stdout, exit 0", () => {
  const root = project();
  const r = spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    cwd: root,
    input: JSON.stringify(write("results/reference-route.json", "{}")),
    encoding: "utf8",
  });
  assert.equal(
    r.status,
    0,
    "never exit 2 — Claude Code ignores stdout on exit 2 and other runtimes fail OPEN",
  );
  const payload = JSON.parse(r.stdout);
  assert.equal(payload.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(payload.hookSpecificOutput.permissionDecision, "deny");
  assert.match(payload.hookSpecificOutput.permissionDecisionReason, /BLOCKED \(materiality\)/);
});
