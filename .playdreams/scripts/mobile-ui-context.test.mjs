// mobile-ui-check derives "is this a mobile game?" and "is this screen under safe-area code?" from
// the project files — no flag to remember. Fixtures are tiny real-shaped projects per engine.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { emitWebUi } from "./emit-web.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { main } from "./mobile-ui-check.mjs";
import { mobileContext, safeAreaRoot } from "./mobile-ui-context.mjs";

const put = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof text === "string" ? text : JSON.stringify(text));
  return p;
};
const STATE = ".playdreams/var/state/scope-state.json";
function project(engine, targets, { gameDir } = {}) {
  const root = makeTempDir(`mui-ctx-${engine}-`);
  put(root, ".playdreams/config.json", { engine, ...(gameDir ? { gameDir } : {}) });
  if (targets !== undefined)
    put(root, STATE, { engine: { engine }, ...(targets ? { targets } : {}) });
  return root;
}
// A settings button inside the top unsafe band of a 720x1280 canvas.
const SPEC = {
  screen: "Hud",
  viewport: { width: 720, height: 1280 },
  typography: { body: { size: 32 } },
  elements: [
    {
      id: "settings",
      node_type: "Button",
      sem_node: "button",
      text: "Settings",
      font_key: "body",
      anchor: { preset: "top_left", offset_x: 560, offset_y: 20 },
      min_size: [140, 100],
    },
  ],
};
const quiet = () => {};
const runSpec = (root, extra = []) => {
  const spec = put(root, "docs/ui/specs/hud.json", SPEC);
  const out = [];
  const code = main(["spec", spec, "--project", root, ...extra], (l) => out.push(l));
  return { code, out: out.join("\n") };
};

// ── is it a mobile game? ─────────────────────────────────────────────────────────────────────
test("mobile context: android/ios -> mobile; web only -> not applicable; engine from config", () => {
  const m = mobileContext(project("godot", ["android", "web"]));
  assert.equal(m.status, "mobile");
  assert.equal(m.engine, "godot");
  assert.equal(mobileContext(project("web", ["web"])).status, "not-applicable");
  assert.equal(mobileContext(project("unity", [])).status, "not-applicable");
});

test("mobile context: absent ledger, unreadable ledger, targets never set -> UNVERIFIABLE", () => {
  assert.equal(mobileContext(project("godot", undefined)).status, "unverifiable");
  const corrupt = project("godot", undefined);
  put(corrupt, STATE, "{ not json");
  assert.match(mobileContext(corrupt).why, /unreadable/);
  const unset = mobileContext(project("godot", null));
  assert.equal(unset.status, "unverifiable");
  assert.match(unset.why, /never chosen/);
  assert.equal(mobileContext(project("godot", ["switch"])).status, "unverifiable");
});

test("CLI: not applicable exits 0 and measures nothing; unknown context exits 2", () => {
  const web = runSpec(project("web", ["web"]));
  assert.equal(web.code, 0);
  assert.match(web.out, /^\[-\] not applicable: targets web .* nothing measured$/);
  const unknown = runSpec(project("godot", undefined));
  assert.equal(unknown.code, 2);
  assert.match(unknown.out, /^\[\?\] project context unverifiable: no scope ledger/);
  const aspects = main(["aspects", "x.png", "--project", project("web", ["web"])], quiet);
  assert.equal(aspects, 0, "aspects/capture are gated the same way");
});

// ── web: emit-web output is safe-area protected by construction ─────────────────────────────
test("web: an emit-web fragment with .pd-safe roots the screen; no fragment runs the band check", () => {
  const root = project("web", ["ios", "web"]);
  const bare = runSpec(root);
  assert.equal(bare.code, 1, "no emitted fragment -> raw coordinates -> the band check fails it");
  assert.match(bare.out, /band check applied — no emit-web fragment hud\.html/);
  put(root, "ui/hud.html", emitWebUi(SPEC).html);
  const r = runSpec(root);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /safe area: rooted — emit-web fragment ui\/hud\.html/);
});

// ── godot: get_display_safe_area() in the screen's scene/scripts or a host ───────────────────
const tscn = (script) =>
  `[gd_scene format=3]\n${script ? `[ext_resource type="Script" path="res://${script}" id="1"]\n` : ""}[node name="Hud" type="CanvasLayer"]\n`;
const SAFE_GD = "extends Node\nfunc _ready():\n\tvar s := DisplayServer.get_display_safe_area()\n";

test("godot: the screen's own script calls get_display_safe_area() -> rooted", () => {
  const root = project("godot", ["android"], { gameDir: "Game" });
  put(root, "Game/scenes/ui/hud.tscn", tscn("scripts/ui/hud.gd"));
  put(root, "Game/scripts/ui/hud.gd", "extends CanvasLayer\n");
  assert.equal(runSpec(root).code, 1, "no inset code -> band check fails the top button");
  put(root, "Game/scripts/ui/hud.gd", SAFE_GD);
  const r = runSpec(root);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /rooted — scripts\/ui\/hud\.gd calls get_display_safe_area\(\)/);
});

test("godot: a host scene whose script applies the insets roots it; override flag still works", () => {
  const root = project("godot", ["android"], { gameDir: "Game" });
  put(root, "Game/scenes/ui/hud.tscn", tscn(null));
  put(
    root,
    "Game/scenes/main.tscn",
    `${tscn("scripts/main.gd")}[ext_resource type="PackedScene" path="res://scenes/ui/hud.tscn" id="2"]\n`,
  );
  put(root, "Game/scripts/main.gd", SAFE_GD);
  const sa = safeAreaRoot(SPEC, { root, engine: "godot" });
  assert.equal(sa.rooted, true);
  assert.match(sa.source, /scripts\/main\.gd .* hosts res:\/\/scenes\/ui\/hud\.tscn/);
  const lone = project("godot", ["android"]);
  put(lone, "scenes/ui/hud.tscn", tscn(null));
  assert.equal(safeAreaRoot(SPEC, { root: lone, engine: "godot" }).rooted, false);
  assert.equal(runSpec(lone, ["--safe-area-root"]).code, 0, "the explicit override remains");
});

// ── unity: SafeAreaFitter on the UGUI prefab (or a nesting prefab/scene) ─────────────────────
const FITTER = "0123456789abcdef0123456789abcdef";
const SCREEN = "fedcba9876543210fedcba9876543210";
test("unity: SafeAreaFitter on the prefab or a nesting scene roots it; UI Toolkit is not decidable", () => {
  const root = project("unity", ["ios"]);
  put(root, "Assets/Kit/SafeAreaFitter.cs.meta", `fileFormatVersion: 2\nguid: ${FITTER}\n`);
  put(root, "Assets/UI/PlayDreams/Hud.prefab", "--- !u!1 &1\nGameObject:\n  m_Name: Hud\n");
  put(root, "Assets/UI/PlayDreams/Hud.prefab.meta", `fileFormatVersion: 2\nguid: ${SCREEN}\n`);
  assert.equal(safeAreaRoot(SPEC, { root, engine: "unity" }).rooted, false);
  put(
    root,
    "Assets/Scenes/Main.unity",
    `m_SourcePrefab: {fileID: 100100000, guid: ${SCREEN}, type: 3}\nm_Script: {fileID: 11500000, guid: ${FITTER}, type: 3}\n`,
  );
  assert.match(
    safeAreaRoot(SPEC, { root, engine: "unity" }).source,
    /Main\.unity nests Hud\.prefab/,
  );
  const uitk = project("unity", ["android"]);
  put(uitk, "Assets/UI/PlayDreams/hud.uxml", "<ui:UXML/>");
  assert.match(safeAreaRoot(SPEC, { root: uitk, engine: "unity" }).why, /UI Toolkit/);
});
