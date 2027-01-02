# Unity UI generation (the design-system emit rules)

The Unity analog of `_ui-generation.md`. How a resolved, engine-tailored ui-spec becomes a Unity screen,
for BOTH UI systems. The emitters (`emit-unity-ugui.mjs`, `emit-unity-uitoolkit.mjs`) are deterministic
and golden-tested; this doc is their reference + the model for hand-tuning. Which system is active comes
from `config.json.unityUiSystem` and is baked into the spec's `node_type` by `ui-resolve`.

## The behavior model (both systems)

Layout is generated; behavior is hand-owned and wired BY ELEMENT ID, so add/remove/reorder never breaks
it. Every generated node's NAME is the element id. The emitter writes a **controller** that exposes a
`public event Action <id>_<signal>` per interactive element and wires it:
- **UGUI:** `<Screen>Controller : MonoBehaviour` finds each by name (recursive `Find`) and adds a listener
  (`Button.onClick`, `Toggle/Slider.onValueChanged`, `TMP_InputField.onSubmit`).
- **UI Toolkit:** `<Screen>Controller : MonoBehaviour [RequireComponent(UIDocument)]` queries
  `root.Q<T>("<id>")` and wires `Button.clicked` / `RegisterValueChangedCallback`.
Game code subscribes to those events. Never edit generated files — edit the design system and re-emit.

## Semantic → Unity node (mirrors engine-maps/unity.json `uiSystems`)

| semantic | UGUI (`ugui`) | UI Toolkit (`uitoolkit`) |
|---|---|---|
| text / richtext | TextMeshProUGUI | Label |
| button | Button (+Image bg, +child TMP label) | Button |
| image | Image (sprite) | VisualElement (`background-image`) |
| vstack / hstack | Vertical/HorizontalLayoutGroup | VisualElement (`flex-direction` column/row) |
| grid | GridLayoutGroup | VisualElement (`flex-direction:row; flex-wrap:wrap`) |
| panel / box / fill / spacer | Image / RectTransform | VisualElement |
| scroll | ScrollRect | ScrollView |
| progress / slider | Slider | ProgressBar / Slider |
| toggle / checkbox | Toggle | Toggle |
| dropdown | TMP_Dropdown | DropdownField |
| input | TMP_InputField | TextField |

`sem_node` (set by ui-resolve) is preserved on each element because the UITK tag loses intent: `hstack`
and `panel` both become `VisualElement`, so the emitter reads `sem_node` to set `flex-direction:row` and
`image` to use `background-image` instead of `background-color`.

## Emit rules

**Layout.** `anchor{preset,offset_x,offset_y}` + `min_size` ⇒ absolute placement. UGUI: top-left anchored
RectTransform, `anchoredPosition=(x,-y)`, `sizeDelta=(w,h)`. UITK: `position:absolute; left/top; width/height`.
A child of a layout container instead flows: UGUI adds a `LayoutElement` (preferred size from `min_size`);
UITK relies on the parent's flex. A top-level non-anchored element stretches to fill.

**Colors.** Resolved specs carry hex. On a TEXT node, `color_key`/`style.font_color` is the FOREGROUND
(UGUI TMP `color`; UITK `color`); on a non-text node, `color_key`/`style.bg_color` is the fill (UGUI
`Image.color`; UITK `background-color`).

**Fonts.** `typography.<role>.font` is an engine font path (TMP_FontAsset for UGUI; a font asset for
UITK `-unity-font-definition`). Built-in-default policy: a null/absent font means the engine default font
— emit no font assignment, only the size. Per-element `font_size` overrides the role size.

**Limits (call these out; don't silently drop).** UGUI has no CSS-style rounded corners or drop shadows
without a sprite, so token `corner_radius`/`shadow` are dropped for UGUI (use a 9-slice sprite style).
UI Toolkit has no `box-shadow`, so token shadows are dropped for UITK; `corner_radius`→`border-radius`
and `border`→`border-*-width`/`border-color` map cleanly.

## Pipeline

`docs/ui/{tokens,templates,instances}` → `ui-resolve --engine unity [--ui-system …]` →
`docs/ui/specs/<screen>.json` → `emit-unity-ugui` | `emit-unity-uitoolkit` → build via the unity MCP →
`unity-validate` → `unity-playmode-smoke` → `unity-capture`. See the `unity-ui-generation` skill.
