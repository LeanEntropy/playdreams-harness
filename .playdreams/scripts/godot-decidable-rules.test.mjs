// @policy-exempt: unit test of the Godot rule scanner on fixtures
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  decide,
  declaredLocales,
  declaresRtlLocale,
  fillSizeFindings,
  jsonParseStringFindings,
  localePinFindings,
  parseProjectGodot,
  RTL_LANGS,
  RULES,
  reduceAnimationFindings,
  rtlTestFindings,
  scanProject,
  stringReverseFindings,
  stripComments,
  stripNonCode,
  tscnNodePathFindings,
} from "./godot-decidable-rules.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const write = (file_path, content) => ({ tool_name: "Write", tool_input: { file_path, content } });
const edit = (file_path, new_string) => ({
  tool_name: "Edit",
  tool_input: { file_path, new_string },
});
const code = (src) => stripNonCode(src);
const rules = (findings) => findings.map((f) => f.rule);

// ── the frozen corpus ─────────────────────────────────────────────────────────────────────
// example-game's state on the build that shipped the bug to Google Play: no [internationalization]
// section at all, autoloads that never touch the locale. R1 MUST fire on this.
const PRE_FIX = `config_version=5

[application]

config/name="Example Puzzle"
run/main_scene="res://scenes/main.tscn"
config/features=PackedStringArray("4.7", "GL Compatibility")

[autoload]

GameState="*res://autoload/game_state.gd"
AudioBus="*res://autoload/audio_bus.gd"

[display]

window/size/viewport_width=720
window/size/viewport_height=1280
`;

// The same project after the fix: a first autoload that pins the locale. R1 MUST pass.
const POST_FIX = PRE_FIX.replace(
  "GameState=",
  'AppLocale="*res://autoload/app_locale.gd"\nGameState=',
);

const APP_LOCALE_GD = `extends Node

const APP_LANGUAGE: StringName = &"en"

func _init() -> void:
\tTranslationServer.set_locale(String(APP_LANGUAGE))
`;

const scripts = {
  "res://autoload/game_state.gd": "extends Node\n\nvar score: int = 0\n",
  "res://autoload/audio_bus.gd": "extends Node\n",
  "res://autoload/app_locale.gd": APP_LOCALE_GD,
};
const readScript = (p) => {
  if (!(p in scripts)) throw new Error(`ENOENT ${p}`);
  return scripts[p];
};

// ── project.godot parsing ──
test("parseProjectGodot rejoins section + key into full setting paths and reads autoloads", () => {
  const { settings, autoloads } = parseProjectGodot(
    '[internationalization]\n\nrendering/root_node_layout_direction=1\nlocale/test="en"\n\n[autoload]\n\nA="*res://a.gd"\nB="res://b.gd"\n',
  );
  assert.equal(settings.get("internationalization/rendering/root_node_layout_direction"), "1");
  assert.equal(settings.get("internationalization/locale/test"), '"en"');
  assert.deepEqual(autoloads, [
    { name: "A", path: "res://a.gd", enabled: true },
    { name: "B", path: "res://b.gd", enabled: false },
  ]);
});

test("declaredLocales reads the language off translation resource names", () => {
  const { settings } = parseProjectGodot(
    '[internationalization]\n\nlocale/translations=PackedStringArray("res://i18n/game.he.translation", "res://i18n/game.en.po")\n',
  );
  assert.deepEqual(declaredLocales(settings).sort(), ["en", "he"]);
  assert.equal(declaresRtlLocale(settings), true);
  assert.deepEqual([...RTL_LANGS].sort(), ["ar", "dv", "fa", "ff", "he", "ku", "ur"]);
});

// ── R1: the production bug, fired then passed ──
test("R1 FIRES on the shipped pre-fix project.godot", () => {
  assert.deepEqual(rules(localePinFindings(PRE_FIX, { readScript })), ["rtl-locale-pin"]);
});

test("R1 PASSES once a locale-pinning autoload exists", () => {
  assert.deepEqual(localePinFindings(POST_FIX, { readScript }), []);
});

test("R1 also passes on the three settings-based pins, and only those", () => {
  const withSetting = (block) => PRE_FIX + `\n[internationalization]\n\n${block}\n`;
  // root_node_layout_direction 1 = LTR, 2 = RTL — both pin a direction the device cannot flip.
  assert.deepEqual(
    rules(localePinFindings(withSetting("rendering/root_node_layout_direction=1"), { readScript })),
    ["rtl-pin-is-setting-not-seam"],
  );
  assert.deepEqual(
    rules(localePinFindings(withSetting("rendering/root_node_layout_direction=2"), { readScript })),
    ["rtl-pin-is-setting-not-seam"],
  );
  assert.deepEqual(
    rules(
      localePinFindings(withSetting("rendering/force_right_to_left_layout_direction=true"), {
        readScript,
      }),
    ),
    ["rtl-pin-is-setting-not-seam"],
  );
  // locale/test pins the LOCALE (and applies to exported builds), so it satisfies R1 outright.
  assert.deepEqual(localePinFindings(withSetting('locale/test="en"'), { readScript }), []);
  // 0 = from the app locale (the default) and 3 = from the system locale are NOT pins.
  assert.deepEqual(
    rules(localePinFindings(withSetting("rendering/root_node_layout_direction=0"), { readScript })),
    ["rtl-locale-pin"],
  );
  assert.deepEqual(
    rules(localePinFindings(withSetting("rendering/root_node_layout_direction=3"), { readScript })),
    ["rtl-locale-pin"],
  );
});

test("a DISABLED autoload is not a pin, and a commented-out call is not a pin", () => {
  const disabled = PRE_FIX.replace(
    "GameState=",
    'AppLocale="res://autoload/app_locale.gd"\nGameState=',
  );
  assert.deepEqual(rules(localePinFindings(disabled, { readScript })), ["rtl-locale-pin"]);
  const commented = (p) =>
    p === "res://autoload/app_locale.gd"
      ? 'extends Node\n# TranslationServer.set_locale("en")\n'
      : readScript(p);
  assert.deepEqual(rules(localePinFindings(POST_FIX, { readScript: commented })), [
    "rtl-locale-pin",
  ]);
});

test("a project that DECLARES an RTL locale is exempt — mirroring is the point there", () => {
  const localized =
    PRE_FIX +
    '\n[internationalization]\n\nlocale/translations=PackedStringArray("res://i18n/game.he.translation")\n';
  assert.deepEqual(localePinFindings(localized, { readScript }), []);
});

// ── R1/R2 fail-open paths ──
test("R1 fails open on every unresolvable input rather than warning", () => {
  // (a) an unreadable autoload script — absence of the pin is unprovable
  assert.deepEqual(
    localePinFindings(PRE_FIX, {
      readScript: () => {
        throw new Error("EACCES");
      },
    }),
    [],
  );
  // (b) a .tscn autoload — the pin could live in its attached script
  const sceneAutoload = PRE_FIX.replace(
    'GameState="*res://autoload/game_state.gd"',
    'GameState="*res://autoload/game_state.tscn"',
  );
  assert.deepEqual(localePinFindings(sceneAutoload, { readScript }), []);
  // (c) a readScript that returns a non-string
  assert.deepEqual(localePinFindings(PRE_FIX, { readScript: () => null }), []);
  // (d) empty / garbage project text has no autoloads at all -> no unresolved entries, so the
  //     rule DOES fire; the caller's job is to not hand it a non-Godot file (see scanProject).
  assert.deepEqual(rules(localePinFindings("", {})), ["rtl-locale-pin"]);
  // (e) R2 never fires while an autoload is unresolvable — it would be claiming "no seam" blind.
  const pinnedButBlind = PRE_FIX.replace(
    "[display]",
    "[internationalization]\n\nrendering/root_node_layout_direction=1\n\n[display]",
  );
  assert.deepEqual(
    localePinFindings(pinnedButBlind, {
      readScript: () => {
        throw new Error("EACCES");
      },
    }),
    [],
  );
});

// ── R4: an ANIMATED size ──
// R4 takes both tiers: it matches the CALL on fully-stripped source and reads the property NAME
// out of comments-stripped source at the same offset.
const fill = (path, src) => fillSizeFindings(path, stripNonCode(src), stripComments(src));

test("R4 fires on a size tween in any of its property spellings", () => {
  const src = `
func set_progress(t: float) -> void:
\tvar tw := create_tween()
\ttw.tween_property(_fill, "size:x", _track.size.x * t, 0.2)
\ttw.tween_property($Bar, "size", Vector2(10, 4), 0.1)
`;
  const f = fill("ui/loading.gd", src);
  assert.equal(f.length, 2);
  assert.equal(f[0].line, 4);
  assert.equal(f[1].line, 5);
  assert.deepEqual(fill("ui/loading.tscn", src), []); // not a .gd
});

test("R4 stays out of everything that is NOT an animated size", () => {
  // Construction-time sizing is normal GDScript — 5 of 6 findings in the bundled templates were
  // exactly this shape (`bar.size = Vector2(CARD_W, 56.0)` on a decorative title Panel), which is
  // why the bare-assignment form is doctrine, not a rule.
  assert.deepEqual(
    fill(
      "ui/pause.gd",
      "func _b() -> void:\n\tvar bar := Panel.new()\n\tbar.size = Vector2(300.0, 56.0)\n",
    ),
    [],
  );
  // Other tweened properties, a comment, a string literal, and the post-fix offset_right form.
  assert.deepEqual(
    fill(
      "ui/loading.gd",
      `
func set_progress(t: float) -> void:
\t# was: tw.tween_property(_fill, "size:x", w, 0.2)
\tvar note := 'tw.tween_property(_fill, "size:x", w, 0.2)'
\ttw.tween_property(_card, "scale", Vector2.ONE, 0.2)
\ttw.tween_property(_fill, "offset_right", _track.size.x * t, 0.2)
`,
    ),
    [],
  );
});

test("R4 finds nothing in the bundled Godot starter templates (calibration)", () => {
  // The false-positive budget, pinned. If a future widening of R4 lights up stock shipped code,
  // this fails before anyone's project sees the noise.
  const templates = join(REPO_ROOT, "harness-dev", "code-templates");
  let dirs = [];
  try {
    dirs = readdirSync(templates, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return; // the dev-only template tree is absent in an installed project — nothing to calibrate
  }
  let scanned = 0;
  for (const d of dirs) {
    const root = join(templates, d.name);
    if (!existsSync(join(root, "project.godot"))) continue;
    for (const f of scanProject(root).findings) {
      scanned += 1;
      assert.notEqual(f.rule, "rtl-fill-size-write", `${d.name}: ${f.file}:${f.line}`);
      assert.notEqual(f.rule, "rtl-manual-string-reverse", `${d.name}: ${f.file}:${f.line}`);
    }
  }
  assert.ok(scanned > 0, "expected the templates to produce at least the locale-pin finding");
});

test("stripComments keeps string literals; stripNonCode blanks their contents", () => {
  const src = '# c\nvar a := "size:x"\n';
  assert.match(stripComments(src), /"size:x"/);
  assert.doesNotMatch(stripNonCode(src), /size:x/);
  // Both preserve line count and a `#` inside a string is never a comment.
  const hashy = 'var a := "# not a comment"\nvar b := 1\n';
  assert.equal(stripComments(hashy).split("\n").length, 3);
  assert.match(stripComments(hashy), /var b := 1/);
  assert.match(stripNonCode(hashy), /var b := 1/);
});

// ── R5: hand-rolled BiDi ──
test("R5 fires only when reverse() and a text property meet on the same statement", () => {
  const bad = code('func f() -> void:\n\t_label.text = "".join(chars.reverse())\n');
  assert.equal(stringReverseFindings("ui/label.gd", bad).length, 1);
  assert.equal(stringReverseFindings("ui/label.gd", bad)[0].line, 2);
  // A plain array reverse is normal GDScript and must stay silent.
  assert.deepEqual(
    stringReverseFindings("ui/label.gd", code("func f() -> void:\n\tqueue.reverse()\n")),
    [],
  );
  // Inside a comment or a string it is not code.
  assert.deepEqual(stringReverseFindings("ui/label.gd", code("# _label.text = s.reverse()\n")), []);
  assert.deepEqual(
    stringReverseFindings("ui/label.gd", code('var doc := "_label.text = s.reverse()"\n')),
    [],
  );
});

test("stripNonCode blanks # comments and docstrings while preserving line numbers", () => {
  const src = [
    'var a = "reverse()"',
    "# .text = x.reverse()",
    '"""',
    ".text = y.reverse()",
    '"""',
    "var b = 1",
  ].join("\n");
  const out = stripNonCode(src);
  assert.equal(out.split("\n").length, 6);
  assert.deepEqual(stringReverseFindings("a.gd", out), []);
});

// ── R7: the invariant is locked ──
test("R7 fires only when a test tree exists and none of it calls is_layout_rtl", () => {
  const tree = {
    tests: [{ name: "unit", isDirectory: () => true, isFile: () => false }],
    "tests/unit": [
      { name: "test_board.gd", isDirectory: () => false, isFile: () => true },
      { name: "test_rtl_layout.gd", isDirectory: () => false, isFile: () => true },
    ],
  };
  const norm = (p) => String(p).replaceAll("\\", "/").replace(/\/$/, "");
  const mk = (files) => ({
    readdirSync: (d) => {
      const k = norm(d).replace(/^.*?(tests(?:\/unit)?)$/, "$1");
      if (!(k in tree)) throw new Error("ENOENT");
      return tree[k];
    },
    readFileSync: (p) => {
      const f = norm(p).split("/").pop();
      if (!(f in files)) throw new Error("ENOENT");
      return files[f];
    },
  });
  assert.deepEqual(
    rules(
      rtlTestFindings("proj", {
        fsLike: mk({
          "test_board.gd": "func test_a(): pass",
          "test_rtl_layout.gd": "func test_b(): pass",
        }),
      }),
    ),
    ["rtl-regression-test"],
  );
  assert.deepEqual(
    rtlTestFindings("proj", {
      fsLike: mk({
        "test_board.gd": "func test_a(): pass",
        "test_rtl_layout.gd": "func test_b(): assert_false(get_tree().root.is_layout_rtl())",
      }),
    }),
    [],
  );
  // No tests tree at all -> silent, and an unreadable test file -> silent.
  assert.deepEqual(
    rtlTestFindings("proj", {
      fsLike: {
        readdirSync: () => {
          throw new Error("ENOENT");
        },
        readFileSync: () => "",
      },
    }),
    [],
  );
  assert.deepEqual(
    rtlTestFindings("proj", {
      fsLike: {
        ...mk({}),
        readFileSync: () => {
          throw new Error("EACCES");
        },
      },
    }),
    [],
  );
});

// ── the write-time adapter ──
test("decide warns on a pre-fix project.godot Write and is silent on the post-fix one", () => {
  const fsLike = {
    readFileSync: (p) => {
      const rel = `res://${String(p).replaceAll("\\", "/").split("/").slice(-2).join("/")}`;
      return readScript(rel);
    },
  };
  const pre = decide(write("/game/project.godot", PRE_FIX), { fsLike });
  assert.equal(pre.block, false);
  assert.equal(pre.warn, true);
  assert.match(pre.reason, /WARN \(rtl-locale-pin\)/);
  assert.equal(decide(write("/game/project.godot", POST_FIX), { fsLike }).warn, undefined);
});

test("decide NEVER blocks, and is a no-op on an Edit fragment or an unrelated file", () => {
  const d = decide(
    write(
      "/game/ui/loading.gd",
      'func f():\n\ttw.tween_property(_fill, "size:x", 3.0, 0.2)\n\t_l.text = s.reverse()\n',
    ),
  );
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /rtl-fill-size-write/);
  assert.match(d.reason, /rtl-manual-string-reverse/);
  // An Edit against project.godot carries a fragment — unanswerable, so silent.
  assert.deepEqual(decide(edit("/g/project.godot", "config_version=5")), { block: false });
  assert.deepEqual(decide({}), { block: false });
  assert.deepEqual(decide(write("docs/GDD.md", "# hi")), { block: false });
  assert.deepEqual(decide(write("/g/scenes/hud.tscn", '[node name="H" type="Control"]')), {
    block: false,
  });
});

test("decide fails open when a detector throws", () => {
  const d = decide(write("/game/project.godot", PRE_FIX), {
    fsLike: {
      readFileSync: () => {
        throw new Error("boom");
      },
    },
  });
  // Unreadable autoloads -> unprovable -> no finding, and certainly no block.
  assert.deepEqual(d, { block: false });
});

// ── scanProject ──
test("scanProject skips a non-Godot tree instead of reporting anything", () => {
  const r = scanProject("proj", {
    fsLike: {
      readFileSync: () => {
        throw new Error("ENOENT");
      },
      readdirSync: () => {
        throw new Error("ENOENT");
      },
    },
  });
  assert.equal(r.ok, true);
  assert.match(r.skipped, /no project\.godot/);
  assert.deepEqual(r.findings, []);
});

test("scanProject skips a project.godot with no config_version (a stub, not a bootable project)", () => {
  const r = scanProject("proj", {
    fsLike: {
      readFileSync: (p) => {
        if (String(p).endsWith("project.godot")) return '[gd_resource type="ProjectSettings"]\n';
        throw new Error("ENOENT");
      },
      readdirSync: () => {
        throw new Error("ENOENT");
      },
    },
  });
  assert.equal(r.ok, true);
  assert.match(r.skipped, /no config_version/);
});

test("scanProject reports R1 on the pre-fix corpus and is clean on the post-fix one", () => {
  const mk = (projectText) => ({
    readFileSync: (p) => {
      const s = String(p).replaceAll("\\", "/");
      if (s.endsWith("project.godot")) return projectText;
      if (s.endsWith("config.json")) throw new Error("ENOENT");
      if (s.endsWith("scope-state.json")) throw new Error("ENOENT");
      const rel = `res://${s.split("/").slice(-2).join("/")}`;
      return readScript(rel);
    },
    readdirSync: () => {
      throw new Error("ENOENT"); // no .gd tree to walk, no tests tree -> both fail open
    },
  });
  const pre = scanProject("proj", { fsLike: mk(PRE_FIX) });
  assert.equal(pre.ok, false);
  assert.deepEqual(rules(pre.findings), ["rtl-locale-pin"]);
  const post = scanProject("proj", { fsLike: mk(POST_FIX) });
  assert.equal(post.ok, true);
  assert.deepEqual(post.findings, []);
});

test("every rule id has a message and every message names its rule", () => {
  for (const [id, fn] of Object.entries(RULES)) {
    const msg = fn([{ rule: id, value: "1", count: 2, line: 1, text: "x" }]);
    // WARN asserts something is wrong; UNDETERMINED says the check could not decide. Both must lead
    // with the severity and the rule id, because that first line is what a reader acts on — and the
    // two must stay distinguishable, since a rule that cannot tell must never read as an accusation.
    assert.match(
      msg,
      new RegExp(`^(?:WARN|UNDETERMINED) \\(${id}\\):`),
      `${id} message must lead with its severity and rule id: ${msg}`,
    );
  }
});

// ── the pin forms a REAL project uses ─────────────────────────────────────────────────────
// Fixtures modelled on a shipped fix for this exact production bug (a Hebrew device mirrored an
// English-only game), not on invented shapes. That project pinned the APP LOCALE in a first
// autoload — deliberately the localization seam rather than the layout-direction setting — and
// separately pinned its GAMEPLAY layers to LTR per-node so play can never mirror even once a real
// RTL language ships. Both halves have to be read correctly: the first IS the fix, and the second
// must NOT be mistaken for one, because a per-node opt-out pins nothing app-wide.

// PRE_FIX / POST_FIX / readScript above are the same real project before and after its autoload
// pin; these cases reuse them rather than restate them.
const unpinned = PRE_FIX;

// The gameplay opt-out that shipped ALONGSIDE that pin. A Control-by-Control declaration, which is
// exactly right for a tray with fixed spatial semantics — and is NOT an app-level pin.
const LTR_PIN_GD = `class_name LtrPin
extends RefCounted


static func pin_node(node: Node) -> void:
	var control := node as Control
	if control != null:
		control.layout_direction = Control.LAYOUT_DIRECTION_LTR
`;

const scanOf = (files) => () => Object.entries(files).map(([file, text]) => ({ file, text }));
const noAutoloadScript = () => "extends Node\n";

test("real fix: the seam is found even when the pin is the LAST autoload, not the first", () => {
  // POST_FIX registers AppLocale first. Nothing may depend on that ordering: the detector's job is
  // "is there a pin", and a project is free to declare its autoloads in any order.
  const project = PRE_FIX.replace(
    'AudioBus="*res://autoload/audio_bus.gd"',
    'AudioBus="*res://autoload/audio_bus.gd"\nAppLocale="*res://autoload/app_locale.gd"',
  );
  assert.deepEqual(localePinFindings(project, { readScript }), []);
});

test("NOT weakened: a per-node LTR opt-out is not an app-level pin", () => {
  // LtrPin stops GAMEPLAY mirroring. It says nothing about the menus, which is the half that
  // actually mirrored in production — so this project is still unpinned and must still be told so.
  const found = localePinFindings(unpinned, {
    readScript: noAutoloadScript,
    scanScripts: scanOf({ "scripts/ui/ltr_pin.gd": LTR_PIN_GD }),
  });
  assert.deepEqual(rules(found), ["rtl-locale-pin"]);
});

test("NOT weakened: a genuinely unpinned project still gets the violation", () => {
  const found = localePinFindings(unpinned, {
    readScript: noAutoloadScript,
    scanScripts: scanOf({ "scenes/main.gd": "extends Node2D\n" }),
  });
  assert.deepEqual(rules(found), ["rtl-locale-pin"]);
});

test("new form: an autoload pinning the ROOT window's direction is a pin, not a violation", () => {
  // An autoload runs before the first scene, so this DOES take effect. It is the direction-not-seam
  // trade-off reached through code instead of the project setting — same rule, not a false alarm.
  const found = localePinFindings(PRE_FIX, {
    readScript: (p) =>
      p.endsWith("game_state.gd")
        ? "extends Node\n\n\nfunc _ready() -> void:\n\tget_tree().root.layout_direction = Window.LAYOUT_DIRECTION_LTR\n"
        : readScript(p),
  });
  assert.deepEqual(rules(found), ["rtl-pin-is-setting-not-seam"]);
  assert.match(found[0].value, /root layout_direction/);
});

test("undetermined: a pin in ordinary game code reports, and does not accuse", () => {
  const found = localePinFindings(unpinned, {
    readScript: noAutoloadScript,
    scanScripts: scanOf({
      "scenes/main.gd":
        'extends Node2D\n\n\nfunc _ready() -> void:\n\tTranslationServer.set_locale("en")\n',
    }),
  });
  assert.deepEqual(rules(found), ["rtl-locale-pin-unproven"]);
  assert.equal(found[0].sites[0].file, "scenes/main.gd");
  assert.equal(found[0].sites[0].line, 5);
  const msg = RULES["rtl-locale-pin-unproven"](found);
  assert.ok(msg.startsWith("UNDETERMINED"), "must not assert a violation it cannot prove");
  assert.match(msg, /scenes\/main\.gd:5/);
  assert.match(msg, /ORDERING/);
});

test("undetermined: a root-direction pin in game code is reported the same way", () => {
  const found = localePinFindings(unpinned, {
    readScript: noAutoloadScript,
    scanScripts: scanOf({
      "scenes/boot.gd":
        "extends Node\n\n\nfunc _ready() -> void:\n\tget_window().set_layout_direction(1)\n",
    }),
  });
  assert.deepEqual(rules(found), ["rtl-locale-pin-unproven"]);
});

test("undetermined: a pin only inside a comment or a string is not a pin", () => {
  const found = localePinFindings(unpinned, {
    readScript: noAutoloadScript,
    scanScripts: scanOf({
      "scenes/main.gd":
        'extends Node\n# TranslationServer.set_locale("en") would fix this\nvar h := "TranslationServer.set_locale(x)"\n',
    }),
  });
  assert.deepEqual(rules(found), ["rtl-locale-pin"]);
});

test("no scanScripts supplied: behaviour is exactly as before, never a guess", () => {
  assert.deepEqual(rules(localePinFindings(unpinned, { readScript: noAutoloadScript })), [
    "rtl-locale-pin",
  ]);
});

test("a throwing scanScripts degrades to the old answer rather than crashing the scan", () => {
  const found = localePinFindings(unpinned, {
    readScript: noAutoloadScript,
    scanScripts: () => {
      throw new Error("EACCES");
    },
  });
  assert.deepEqual(rules(found), ["rtl-locale-pin"]);
});

test("the regression-test nag stays quiet while the pin itself is unproven", () => {
  // Two findings about one unresolved thing is noise; the unproven message already names the test
  // that would settle it.
  const files = {
    "project.godot": unpinned,
    "autoload/game_state.gd": "extends Node\n\nvar score: int = 0\n",
    "autoload/audio_bus.gd": "extends Node\n",
    "scenes/main.gd":
      'extends Node2D\n\n\nfunc _ready() -> void:\n\tTranslationServer.set_locale("en")\n',
    "tests/unit/test_thing.gd": "extends GutTest\n",
  };
  const dirs = {
    root: ["autoload", "scenes", "tests"],
    "root/autoload": ["game_state.gd", "audio_bus.gd"],
    "root/scenes": ["main.gd"],
    "root/tests": ["unit"],
    "root/tests/unit": ["test_thing.gd"],
  };
  const fsLike = {
    readFileSync: (p) => {
      const k = String(p)
        .replaceAll("\\", "/")
        .replace(/^root\//, "");
      if (!(k in files)) throw new Error(`ENOENT ${k}`);
      return files[k];
    },
    readdirSync: (p) => {
      const d = String(p).replaceAll("\\", "/");
      if (!(d in dirs)) throw new Error("ENOENT");
      return dirs[d].map((name) => ({ name, isDirectory: () => !name.includes(".") }));
    },
  };
  const r = scanProject("root", { fsLike });
  assert.deepEqual(rules(r.findings), ["rtl-locale-pin-unproven"]);
});

// ── engine-API family (godot-rule-detectors-api.mjs) ──────────────────────────────────────
test("reduce-animation-int-truthiness fires on `not`, silent on an explicit compare", () => {
  const pos =
    "func _ready() -> void:\n\tif not DisplayServer.accessibility_should_reduce_animation():\n\t\tplay()\n";
  const neg =
    "func _ready() -> void:\n\tif DisplayServer.accessibility_should_reduce_animation() != 1:\n\t\tplay()\n" +
    "\t# not DisplayServer.accessibility_should_reduce_animation()\n";
  assert.deepEqual(reduceAnimationFindings("a.gd", code(pos)), [{ line: 2 }]);
  assert.deepEqual(reduceAnimationFindings("a.gd", code(neg)), []);
  const d = decide(write("/g/a.gd", pos));
  assert.equal(d.block, false);
  assert.match(d.reason, /reduce-animation-int-truthiness/);
});

test("json-parse-string-tolerant-loader fires on a null-checked parse_string only", () => {
  const pos =
    "func load_cfg(text: String) -> Dictionary:\n\tvar data = JSON.parse_string(text)\n" +
    "\tif data == null:\n\t\treturn {}\n\treturn data\n";
  const posInline = "func ok(t: String) -> bool:\n\treturn JSON.parse_string(t) != null\n";
  const neg =
    "func load_cfg(text: String) -> Dictionary:\n\tvar data: Dictionary = JSON.parse_string(text)\n" +
    "\treturn data\n\n\nfunc tolerant(text: String) -> Variant:\n\tvar json := JSON.new()\n" +
    "\tif json.parse(text) != OK:\n\t\treturn null\n\treturn json.data\n";
  assert.deepEqual(jsonParseStringFindings("a.gd", code(pos)), [{ line: 2 }]);
  assert.deepEqual(jsonParseStringFindings("a.gd", code(posInline)), [{ line: 2 }]);
  assert.deepEqual(jsonParseStringFindings("a.gd", code(neg)), []);
  assert.match(decide(write("/g/a.gd", pos)).reason, /json-parse-string-tolerant-loader/);
});

test("tscn-node-export-without-node_paths fires on a Node export missing from node_paths", () => {
  const script = "extends Control\n@export var target: Button\n@export var path_only: NodePath\n";
  const readScript = (p) => {
    if (p === "res://popup.gd") return script;
    throw new Error("ENOENT");
  };
  const head =
    '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://popup.gd" id="1_a"]\n\n';
  const pos = `${head}[node name="Popup" type="Control"]\nscript = ExtResource("1_a")\ntarget = NodePath("Ok")\n`;
  const neg =
    `${head}[node name="Popup" type="Control" node_paths=PackedStringArray("target")]\n` +
    'script = ExtResource("1_a")\ntarget = NodePath("Ok")\npath_only = NodePath("Ok")\n';
  const f = tscnNodePathFindings("s.tscn", pos, { readScript });
  assert.deepEqual(f, [{ line: 7, prop: "target", type: "Button" }]);
  assert.deepEqual(tscnNodePathFindings("s.tscn", neg, { readScript }), []);
  const unreadable = () => {
    throw new Error("EACCES");
  };
  assert.deepEqual(tscnNodePathFindings("s.tscn", pos, { readScript: unreadable }), []);
  assert.match(RULES["tscn-node-export-without-node_paths"](f), /node_paths=PackedStringArray/);
});
