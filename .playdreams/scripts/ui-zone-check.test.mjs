import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { checkHud, checkZones, main, mockupHud, reservedFromSpec } from "./ui-zone-check.mjs";

const VP = { width: 720, height: 1280 };
const titleSpec = () => ({
  screen: "title",
  viewport: VP,
  elements: [
    { id: "bg", node_type: "TextureRect", anchor_preset: "full_rect" },
    {
      id: "play",
      node_type: "Button",
      text: "Play",
      anchor: { preset: "top_left", offset_x: 210, offset_y: 1086 },
      min_size: [300, 92],
    },
    {
      id: "panel",
      node_type: "PanelContainer",
      anchor: { preset: "top_left", offset_x: 60, offset_y: 200 },
      min_size: [600, 120],
      children: [{ id: "title_label", node_type: "Label", text: "Game" }],
    },
  ],
});

// ── I331 safe zones ────────────────────────────────────────────────────────────────────────
test("reserved rects come from the spec's placed UI, never its full-rect backdrop", () => {
  assert.deepEqual(
    reservedFromSpec(titleSpec()).map((r) => [r.id, r.rect]),
    [
      ["play", { x: 210, y: 1086, w: 300, h: 92 }],
      ["panel", { x: 60, y: 200, w: 600, h: 120 }],
    ],
  );
});

test("a hero prop overlapping the Play button fails and names both", () => {
  const r = checkZones({
    viewport: VP,
    props: [{ id: "dragon", rect: { x: 300, y: 900, w: 300, h: 220 } }],
    reserved: reservedFromSpec(titleSpec()),
  });
  assert.equal(r.status, "fail");
  assert.deepEqual(
    r.overlaps.map((o) => [o.prop, o.reserved]),
    [["dragon", "play"]],
  );
  assert.ok(r.overlaps[0].area > 0);
});

test("a hero prop clear of every reserved rect passes; touching edges is not overlap", () => {
  const r = checkZones({
    viewport: VP,
    props: [{ id: "dragon", rect: { x: 60, y: 320, w: 600, h: 766 } }],
    reserved: reservedFromSpec(titleSpec()),
  });
  assert.equal(r.status, "pass", JSON.stringify(r));
});

test("no props, or no reserved rects, is unverifiable", () => {
  assert.equal(
    checkZones({ props: [], reserved: reservedFromSpec(titleSpec()) }).status,
    "unverifiable",
  );
  assert.equal(
    checkZones({ props: [{ id: "p", rect: { x: 0, y: 0, w: 1, h: 1 } }], reserved: [] }).status,
    "unverifiable",
  );
});

test("a malformed supplied rect (negative / non-finite size, non-finite origin) is unverifiable", () => {
  const ok = { id: "dragon", rect: { x: 60, y: 320, w: 600, h: 766 } };
  for (const bad of [
    { x: 0, y: 0, w: -50, h: 10 },
    { x: 0, y: 0, w: 10, h: Number.POSITIVE_INFINITY },
    { x: Number.NaN, y: 0, w: 10, h: 10 },
    { x: 0, y: 0, w: "10", h: 10 },
  ]) {
    const asProp = checkZones({
      props: [ok, { id: "bad", rect: bad }],
      reserved: reservedFromSpec(titleSpec()),
    });
    assert.equal(asProp.status, "unverifiable", JSON.stringify(bad));
    assert.match(asProp.why, /bad/);
    const asReserved = checkZones({
      props: [ok],
      reserved: [...reservedFromSpec(titleSpec()), { id: "bad", rect: bad }],
    });
    assert.equal(asReserved.status, "unverifiable", JSON.stringify(bad));
  }
});

test("a malformed DERIVED reserved rect is never silently dropped (false pass)", () => {
  const spec = titleSpec();
  spec.elements[1].anchor.offset_x = "210"; // a string offset — the rect cannot be placed
  spec.elements.push({
    id: "badge",
    node_type: "Button",
    anchor: { preset: "top_left", offset_x: 0, offset_y: 0 },
    min_size: [-40, 40],
  });
  const r = checkZones({
    props: [{ id: "dragon", rect: { x: 60, y: 320, w: 600, h: 766 } }],
    reserved: reservedFromSpec(spec),
  });
  assert.equal(r.status, "unverifiable", JSON.stringify(r));
  assert.match(r.why, /play/);
  assert.match(r.why, /badge/);
});

test("CLI: a malformed rect exits 2 (unverifiable), never 0", () => {
  const dir = makeTempDir("uizone-bad-");
  const specPath = join(dir, "spec.json");
  const propsPath = join(dir, "props.json");
  writeFileSync(specPath, JSON.stringify(titleSpec()));
  writeFileSync(
    propsPath,
    JSON.stringify({ props: [{ id: "dragon", rect: { x: 0, y: 0, w: -1, h: 5 } }] }),
  );
  assert.equal(
    main(["zones", "--spec", specPath, "--props", propsPath], () => {}),
    2,
  );
});

// ── I237 HUD fidelity ──────────────────────────────────────────────────────────────────────
const TSCN = `[gd_scene format=3]

[node name="GameScreen" type="Control"]

[node name="HUD" type="CanvasLayer" parent="."]

[node name="TopBar" type="HBoxContainer" parent="HUD"]

[node name="ScoreLabel" type="Label" parent="HUD/TopBar"]

[node name="MovesLabel" type="Label" parent="HUD/TopBar"]

[node name="PauseButton" type="Button" parent="HUD"]

[node name="Board" type="Control" parent="."]
`;
const mockup = () => ({
  screen: "game",
  viewport: VP,
  elements: [
    {
      id: "hud",
      node_type: "Control",
      anchor_preset: "full_rect",
      children: [
        {
          id: "top_bar",
          node_type: "HBoxContainer",
          children: [
            { id: "score_label", node_type: "Label" },
            { id: "moves_label", node_type: "Label" },
          ],
        },
        { id: "pause_button", node_type: "Button" },
        { id: "settings_button", node_type: "Button" },
      ],
    },
    { id: "board", node_type: "Control" },
  ],
});

function project() {
  const root = makeTempDir("ui-hud-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("scenes/game_screen.tscn", TSCN);
  return { root, put };
}

test("the mockup's HUD is the subtree under its hud element, leaves only", () => {
  assert.deepEqual(mockupHud(mockup()), [
    "moves_label",
    "pause_button",
    "score_label",
    "settings_button",
  ]);
});

test("the HUD diff names an invented settings button", () => {
  const { root } = project();
  const r = checkHud({ root, spec: mockup(), screen: "game" });
  assert.equal(r.status, "fail");
  assert.deepEqual(r.invented, ["settings_button"]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.scenes, ["scenes/game_screen.tscn"]);
});

test("an exact HUD match passes; a dropped shipped element is reported missing", () => {
  const { root } = project();
  const spec = mockup();
  spec.elements[0].children.pop();
  assert.equal(checkHud({ root, spec, screen: "game" }).status, "pass");
  spec.elements[0].children.pop();
  const r = checkHud({ root, spec, screen: "game" });
  assert.equal(r.status, "fail");
  assert.deepEqual(r.missing, ["HUD/PauseButton"]);
});

test("no shipped HUD to compare against is unverifiable, never a pass", () => {
  const root = makeTempDir("ui-hud-none-");
  assert.equal(checkHud({ root, spec: mockup(), screen: "game" }).status, "unverifiable");
});

test("CLI: zones exits 1 on overlap; hud exits 1 naming settings_button", () => {
  const { root, put } = project();
  put("spec.json", JSON.stringify(titleSpec()));
  put(
    "props.json",
    JSON.stringify({
      viewport: VP,
      props: [{ id: "dragon", rect: { x: 300, y: 900, w: 300, h: 220 } }],
    }),
  );
  put("mockup.json", JSON.stringify(mockup()));
  const out = [];
  const log = (s) => out.push(s);
  assert.equal(
    main(["zones", "--spec", join(root, "spec.json"), "--props", join(root, "props.json")], log),
    1,
  );
  assert.match(out.join("\n"), /dragon.*play/);
  assert.equal(main(["hud", "--spec", join(root, "mockup.json"), "--root", root], log), 1);
  assert.match(out.join("\n"), /settings_button/);
  assert.equal(
    main(["zones", "--spec", join(root, "nope.json"), "--props", join(root, "props.json")], log),
    3,
  );
});
