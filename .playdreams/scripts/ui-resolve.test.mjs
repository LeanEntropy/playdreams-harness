import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  activeEngineMap,
  engineNodeTypes,
  PASSTHROUGH,
  resolveScreen,
  validateUiSpec,
} from "./ui-resolve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = JSON.parse(readFileSync(join(HERE, "..", "engine-maps", "godot.json"), "utf8"));

const TOKENS = {
  palette: { primary: "#C4623E", surface: "#FBFAF6", ink: "#1C1B19" },
  typography: { title: { size: 32, font: "display" }, body: { size: 18 } },
  styles: {
    panel: { fill: "surface", corner_radius: 12, border: { color: "ink", width: 1 } },
    button: {
      fill: "primary",
      corner_radius: 8,
      font_color: "surface",
      states: { hover: { fill: "ink" } },
    },
  },
};

const CONFIRM = {
  template: "confirm-dialog",
  type: "dialog",
  viewport: { width: 720, height: 1280 },
  slots: ["title", "body", "primary", "secondary"],
  elements: [
    {
      id: "panel",
      node: "panel",
      style: "panel",
      children: [
        { id: "title", node: "text", slot: "title", font: "title", color: "ink" },
        { id: "body", node: "richtext", slot: "body", optional: true },
        {
          id: "buttons",
          node: "hstack",
          separation: 12,
          children: [
            { id: "primary", node: "button", slot: "primary", style: "button" },
            { id: "secondary", node: "button", slot: "secondary", style: "button" },
          ],
        },
      ],
    },
  ],
};

const PAUSE = {
  screen: "pause_screen",
  extends: "confirm-dialog",
  slots: { title: { text: "Paused" }, primary: { text: "Resume" }, secondary: { text: "Quit" } },
};

const FONTS = { display: "res://fonts/display.ttf" };

function find(elements, id) {
  for (const e of elements) {
    if (e.id === id) return e;
    if (e.children) {
      const f = find(e.children, id);
      if (f) return f;
    }
  }
  return null;
}
function nodeTypesIn(elements, acc = []) {
  for (const e of elements) {
    acc.push(e.node_type);
    if (e.children) nodeTypesIn(e.children, acc);
  }
  return acc;
}

test("resolveScreen compiles semantic template+instance+tokens to a valid Godot ui-spec", () => {
  const { uiSpec, warnings } = resolveScreen({
    tokens: TOKENS,
    template: CONFIRM,
    instance: PAUSE,
    engineMap: ENGINE,
    fonts: FONTS,
  });
  // semantic -> Godot node types
  assert.equal(find(uiSpec.elements, "panel").node_type, "PanelContainer");
  assert.equal(find(uiSpec.elements, "primary").node_type, "Button");
  assert.equal(find(uiSpec.elements, "title").node_type, "Label");
  // root/overlay is NOT in elements (codex): no CanvasLayer leaks in
  assert.ok(!nodeTypesIn(uiSpec.elements).includes("CanvasLayer"));
  // screen type carried for godot-ui-generation root selection
  assert.equal(uiSpec.screen_type, "dialog");
  // slot fills applied
  assert.equal(find(uiSpec.elements, "title").text, "Paused");
  assert.equal(find(uiSpec.elements, "primary").text, "Resume");
  // token refs preserved as ui-spec keys
  assert.equal(find(uiSpec.elements, "title").font_key, "title");
  assert.equal(find(uiSpec.elements, "title").color_key, "ink");
  assert.equal(find(uiSpec.elements, "panel").style, "panel");
  // tokens compiled: palette pass-through, typography font RESOLVED to a path, styles -> StyleBoxFlat w/ hex
  assert.equal(uiSpec.palette.primary, "#C4623E");
  assert.equal(uiSpec.typography.title.font, "res://fonts/display.ttf");
  assert.equal(uiSpec.typography.title.size, 32);
  assert.equal(
    uiSpec.typography.body.font,
    null,
    "unconfigured role -> built-in font (null), never a broken path",
  );
  assert.equal(uiSpec.styles.panel.type, "StyleBoxFlat");
  assert.equal(uiSpec.styles.panel.bg_color, "#FBFAF6", "fill palette-name -> hex");
  assert.equal(uiSpec.styles.button.hover.bg_color, "#1C1B19", "stateful style compiled");
  // provenance
  assert.deepEqual(uiSpec.resolved_from, { template: "confirm-dialog", instance: "pause_screen" });
  // and it validates against the ACTIVE engine-map node set (not a hardcoded schema enum)
  assert.deepEqual(validateUiSpec(uiSpec, { nodeTypes: engineNodeTypes(ENGINE) }), []);
  assert.deepEqual(warnings, []);
});

test("an unfilled optional slot is dropped", () => {
  const { uiSpec } = resolveScreen({
    tokens: TOKENS,
    template: CONFIRM,
    instance: PAUSE,
    engineMap: ENGINE,
    fonts: FONTS,
  });
  assert.equal(
    find(uiSpec.elements, "body"),
    null,
    "optional 'body' slot was not filled -> dropped",
  );
});

test("a heavy override (>3 elements) warns needs-variant", () => {
  const heavy = {
    screen: "x",
    extends: "confirm-dialog",
    overrides: {
      panel: { min_size: [560, 360] },
      title: { text: "a" },
      body: { text: "b" },
      primary: { text: "c" },
      secondary: { text: "d" },
    },
  };
  const { warnings } = resolveScreen({
    tokens: TOKENS,
    template: CONFIRM,
    instance: heavy,
    engineMap: ENGINE,
    fonts: FONTS,
  });
  assert.ok(
    warnings.some((w) => /needs-variant/.test(w)),
    `expected needs-variant, got ${JSON.stringify(warnings)}`,
  );
});

test("a structural override (changes children) warns needs-variant", () => {
  const structural = {
    screen: "y",
    extends: "confirm-dialog",
    overrides: { buttons: { children: [{ id: "only", node: "button" }] } },
  };
  const { warnings } = resolveScreen({
    tokens: TOKENS,
    template: CONFIRM,
    instance: structural,
    engineMap: ENGINE,
    fonts: FONTS,
  });
  assert.ok(warnings.some((w) => /needs-variant|structural/.test(w)));
});

test("an unknown semantic node type is a hard error (caught, not silently mis-mapped)", () => {
  const bad = { template: "t", type: "menu", elements: [{ id: "x", node: "hologram" }] };
  assert.throws(
    () =>
      resolveScreen({
        tokens: TOKENS,
        template: bad,
        instance: { screen: "z", extends: "t" },
        engineMap: ENGINE,
        fonts: FONTS,
      }),
    /unknown semantic node|hologram/i,
  );
});

test("token shadow compiles to shadow_color/size/offset (palette names -> hex)", () => {
  const tokens = {
    palette: { ink: "#1C1B19" },
    typography: { body: { size: 18 } },
    styles: { pill: { fill: "ink", shadow: { color: "ink", size: 6, offset: [0, 4] } } },
  };
  const tmpl = {
    template: "t",
    type: "menu",
    elements: [{ id: "p", node: "panel", style: "pill" }],
  };
  const { uiSpec } = resolveScreen({
    tokens,
    template: tmpl,
    instance: { screen: "s", extends: "t" },
    engineMap: ENGINE,
  });
  assert.equal(uiSpec.styles.pill.shadow_color, "#1C1B19", "shadow color palette-name -> hex");
  assert.equal(uiSpec.styles.pill.shadow_size, 6);
  assert.deepEqual(uiSpec.styles.pill.shadow_offset, [0, 4]);
});

test("anchor + per-element font_size pass through to the ui-spec element", () => {
  const tokens = { palette: {}, typography: { button: { size: 40 } }, styles: {} };
  const tmpl = {
    template: "t",
    type: "fullscreen",
    elements: [
      {
        id: "play",
        node: "button",
        text: "Play",
        font: "button",
        font_size: 64,
        anchor: { preset: "top_left", offset_x: 210, offset_y: 1086 },
        min_size: [300, 92],
      },
    ],
  };
  const { uiSpec } = resolveScreen({
    tokens,
    template: tmpl,
    instance: { screen: "s", extends: "t" },
    engineMap: ENGINE,
  });
  const play = find(uiSpec.elements, "play");
  assert.deepEqual(play.anchor, { preset: "top_left", offset_x: 210, offset_y: 1086 });
  assert.equal(play.font_size, 64, "per-element font_size override carried through");
  assert.deepEqual(play.min_size, [300, 92]);
});

test("built-in-default font policy: an all-unconfigured spec still validates (font null is OK)", () => {
  const tokens = { palette: {}, typography: { body: { size: 18 } }, styles: {} };
  const tmpl = {
    template: "t",
    type: "menu",
    viewport: { width: 720, height: 1280 },
    elements: [{ id: "x", node: "text", text: "hi", font: "body" }],
  };
  const { uiSpec } = resolveScreen({
    tokens,
    template: tmpl,
    instance: { screen: "s", extends: "t" },
    engineMap: ENGINE,
  });
  assert.equal(uiSpec.typography.body.font, null);
  assert.deepEqual(
    validateUiSpec(uiSpec, { nodeTypes: engineNodeTypes(ENGINE) }),
    [],
    "null font must not fail validation",
  );
});

test("no-root-leak guard: a root node_type in elements fails validation", () => {
  const spec = {
    screen: "x",
    viewport: { width: 1, height: 1 },
    elements: [{ id: "leak", node_type: "CanvasLayer" }],
  };
  const errors = validateUiSpec(spec, { nodeTypes: engineNodeTypes(ENGINE) });
  assert.ok(
    errors.some((e) => /CanvasLayer/.test(e)),
    `CanvasLayer must be rejected as an element, got ${JSON.stringify(errors)}`,
  );
});

test("activeEngineMap: unity is one map with both UI systems, selected per project", () => {
  const ugui = activeEngineMap("unity", { unityUiSystem: "ugui" });
  const uitk = activeEngineMap("unity", { unityUiSystem: "uitoolkit" });
  assert.equal(ugui.engine, "unity");
  assert.equal(ugui.nodes.text, "TextMeshProUGUI");
  assert.equal(uitk.nodes.text, "Label");
  // default falls back to defaultUiSystem (uitoolkit, per the _unity-ui.md matrix)
  assert.equal(activeEngineMap("unity").uiSystem, "uitoolkit");
  // engineNodeTypes draws from `nodes` VALUES only — root types (Canvas/UIDocument) are NOT valid elements
  const uguiTypes = engineNodeTypes(ugui);
  assert.ok(uguiTypes.has("TextMeshProUGUI") && uguiTypes.has("Button"));
  assert.ok(!uguiTypes.has("Canvas"), "Canvas (root) must not be an element node type");
  assert.ok(
    !engineNodeTypes(uitk).has("UIDocument"),
    "UIDocument (root) must not be an element node type",
  );
});

test("schema/passthrough parity: every PASSTHROUGH prop is allowed by the template sem_element schema", () => {
  const schema = JSON.parse(
    readFileSync(join(HERE, "..", "ui-schemas", "ui-template-schema.json"), "utf8"),
  );
  const allowed = new Set(Object.keys(schema.definitions.sem_element.properties));
  const missing = PASSTHROUGH.filter((p) => !allowed.has(p));
  assert.deepEqual(
    missing,
    [],
    `PASSTHROUGH props missing from ui-template-schema sem_element: ${missing.join(", ")}`,
  );
});

test("resolve targets Unity UGUI: semantic nodes map to UGUI types and validate", () => {
  const ugui = activeEngineMap("unity", { unityUiSystem: "ugui" });
  const tokens = { palette: { ink: "#1C1B19" }, typography: { body: { size: 18 } }, styles: {} };
  const tmpl = {
    template: "t",
    type: "menu",
    viewport: { width: 720, height: 1280 },
    elements: [
      {
        id: "panel",
        node: "panel",
        children: [{ id: "label", node: "text", text: "Hi", font: "body" }],
      },
    ],
  };
  const { uiSpec } = resolveScreen({
    tokens,
    template: tmpl,
    instance: { screen: "s", extends: "t" },
    engineMap: ugui,
  });
  assert.equal(find(uiSpec.elements, "panel").node_type, "Image");
  assert.equal(find(uiSpec.elements, "label").node_type, "TextMeshProUGUI");
  assert.deepEqual(validateUiSpec(uiSpec, { nodeTypes: engineNodeTypes(ugui) }), []);
});
