---
name: figma-ui-compose
description: Push a UI design to Figma as editable layers for director review, then pull the director's edits back via Framelink MCP. Use when a screen's design is ready for visual review, or the user asks to review or edit UI in Figma. Browser-free alternative — ui-mockup-edit.
globs: ["**/ui-spec*.json", "**/ui_specs/**"]
---
<!-- GENERATED from .playdreams/skills/figma-ui-compose/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Figma UI Compose

## NON-NEGOTIABLE — full layers, element by element (default work mode)

Unless the user directly tells you otherwise **in this request**, the push to Figma MUST reproduce the UI
as native, editable Figma layers — **one node per ui-spec element**: frames for panels/containers, Text
nodes for labels, vectors/shapes for icons, components for repeated elements, with real fills, strokes,
corner radii, typography, and auto-layout. **NEVER** push a screen as a single flattened PNG/screenshot
(no `upload_assets` of a rendered screen image, no "place the screenshot as an image fill"). A flat image
per screen defeats round-trip editing and is a FAILURE, not an export. Rasterize only when the user
explicitly asks for a flat image. (This rule is symmetric with the read-back below — full layers in,
full layers out.)

## When to Use
- After a UI concept is approved and ui-spec.json is generated
- Director wants to visually review/edit the design in Figma
- Director says "push this to Figma" or "let me see it in Figma"
- Director has finished editing in Figma and says "pull changes" or "I'm done editing"

**Not this skill — importing an EXISTING Unity prefab pack into Figma?** Reach for the deterministic
`jen-prefab-to-figma.mjs` tool instead (the token-cheap path): it parses the `.prefab` files, pre-composites
each background PNG, and emits `use_figma` scripts you forward VERBATIM + `upload_assets` byte uploads — the
model never reconstructs each prefab node-by-node through the MCP, and image bytes never touch it. This skill
is for pushing the harness's OWN `ui-spec.json`; the prefab importer brings an external Unity asset pack
(sprite art + UI) in as fully-layered, editable components. Sequence: `.playdreams/scripts/figma/prefab/README.md`.

## Prerequisites
1. Approved `ui-spec.json` for the target screen
2. Generated assets (backgrounds, icons) referenced in the spec
3. Figma account with personal access token in `.env` as `FIGMA_PAT`
4. MCP servers available:
   - **Framelink MCP** (free, for reading): `get_figma_data`, `download_figma_images`
   - **Figma Official MCP** (for writing): `generate_figma_design`

## MCP Configuration

### Framelink MCP (Reader — Free)
Off until `FIGMA_PAT` is set: the `framelink-figma` entry carries `requiresEnv`, so `.mcp.json`
only gets it once the key exists (launched through `mcp-env-launch.mjs --pkg figma-developer-mcp`,
never npx). No `mcp__framelink-figma__*` tools in the session means it is off. To enable it,
set `FIGMA_PAT` in `.env`, run `node .playdreams/scripts/mcp-build.mjs` and `node .playdreams/scripts/tool-currency.mjs install`, then restart Claude Code. An install you already have is used as-is.

### Figma REST API (Fallback)
If MCP is not configured, use the REST API directly:
- Base URL: `https://api.figma.com/v1/`
- Auth: `Authorization: Bearer {FIGMA_PAT}`
- Read file: `GET /v1/files/{file_key}`
- Export images: `GET /v1/images/{file_key}?ids={node_ids}&format=png&scale=2`

## Design-system mode (engine-agnostic templates) — PREFERRED when `docs/ui/` exists

When the project uses the engine-agnostic design system (a `docs/ui/` with tokens/templates/instances,
i.e. resolved ui-specs carry `resolved_from`), the ui-spec is REGENERATED OUTPUT — do **not** write
Figma edits back into it. Instead:

1. **Push (resolve first, then tag for identity).** `node .playdreams/scripts/ui-resolve.mjs --root .`
   (use `--engine <godot|unity>`; for unity add `--ui-system <ugui|uitoolkit>` — defaults come from
   `.playdreams/config.json`), then push the resolved flat ui-spec (Figma only needs the visual layout).
   **Best-effort round-trip identity:** when a write-capable Figma tool (`use_figma`) is available, tag
   every node with `setSharedPluginData("playdreams","elementId",<id>)` + `"owner"`
   (`template`/`instance`; token-derived styles → `template`), and the frame with
   `"screen"`(+template/instance). If only the REST/Framelink path is available, **skip tagging and
   match by sanitized layer name == element id** (round-trip 1 must not REQUIRE shared-plugin-data).

2. **Pull-back → readings → mockup-parse → ui-diff-apply (provenance-routed).** Read the Figma edits
   ("Read Back" below) into **readings**, normalize with **`mockup-parse.mjs`** (the SAME normalizer the
   HTML path uses — the two surfaces can't drift), then apply with **`ui-diff-apply.mjs`**:
   - a token-derived value (palette color, shared style) → `tokens.json` (propagates to EVERY screen —
     the "apply to other screens?" confirm);
   - a one-screen text/size/color change → that screen's `instance.json` `overrides`;
   - a **structural** change (a node ADDED / REMOVED / REORDERED, matched by tag or id/name) → the
     `template.json`, emitted as an explicit `op: add|remove|reorder` reading (see Read Back Step 3). A
     newly-added INTERACTIVE element comes back in ui-diff-apply's **needs-handler** list — wire its
     signal in the screen's behavior script (Godot `.gd` / Unity controller).

   ```
   node .playdreams/scripts/mockup-parse.mjs --readings readings.json > diffs.json
   node .playdreams/scripts/ui-diff-apply.mjs --diff diffs.json
   ```
   Then **re-resolve + regenerate for the active engine** via the engine's UI-generation skill:
   `godot-ui-generation` (Godot → `emit-godot.mjs`) or `unity-ui-generation` (Unity →
   `emit-unity-ugui.mjs` / `emit-unity-uitoolkit.mjs`), then runtime-gate + capture.

Legacy mode (no `docs/ui/`): edit the ui-spec files directly, as in Step 5 below.

## Workflow: Push to Figma

### Step 1: Read ui-spec.json
Load the approved spec. Extract:
- Screen name, viewport dimensions
- Full element tree with positions, sizes, colors
- Style definitions (StyleBoxFlat properties)
- Typography (fonts, sizes)
- Palette colors

### Step 2: Map ui-spec Elements to Figma Concepts

| ui-spec node_type | Figma Element |
|---|---|
| Control, Panel, PanelContainer | Frame with fill |
| Label, RichTextLabel | Text |
| Button | Frame with text child + fill + corner radius |
| TextureRect | Image (if asset exists) or Rectangle placeholder |
| VBoxContainer | Frame with auto-layout vertical |
| HBoxContainer | Frame with auto-layout horizontal |
| ColorRect | Rectangle with solid fill |
| NinePatchRect | Rectangle with image fill |
| HSlider, VSlider | Frame composition (track + handle) |
| ProgressBar | Frame composition (background + fill) |
| ScrollContainer | Frame with clip content |
| TabContainer | Frame with tab bar + content area |

### Step 3: Push to Figma
Use the Official MCP `generate_figma_design` tool:
- Create a top-level frame at viewport dimensions (e.g., 720x1280)
- Name it "{screen_name} — PlayDreams UI"
- Create child elements matching the ui-spec element tree
- Apply fills, strokes, corner radii from styles
- Set text content and typography
- Organize layers into groups: "Background", "Content", "Buttons", "Overlays"
- Name every layer with the element id from ui-spec.json
- **Tag for round-trip identity (best-effort, design-system mode):** when `use_figma` is available set
  `setSharedPluginData("playdreams","elementId",<id>)` + `"owner"` on each node (and `"screen"` on the
  frame) so read-back survives renames/moves. Without it, layer-name == id is the fallback identity.

**Plugin-API gotchas (`use_figma`):**
- **Glyph icons: one variant set, a variant per glyph.** Don't build one masked icon and swap its
  fill/mask per use — swaps break on instances and the director can't pick a glyph from the panel.
- **Image-fill instances: `rescale()`, not `resize()`.** `resize()` stretches the frame and leaves the
  image fill cropped or distorted; `rescale()` scales the whole node, fill included.
- **New variables go into EVERY mode.** When adding a variable to a collection with several modes
  (light/dark, platform), set a value for each mode — a mode left unset silently falls back and the
  screen looks wrong only in that mode.

### Step 4: Report to Director
"Design pushed to Figma: {figma_url}

The file has {element_count} layers. You can:
- Move, resize, or recolor any element
- Add new elements (I'll detect them)
- Delete elements (I'll note the removal)
- Change text content

Tell me when you're done editing and I'll pull the changes."

## Workflow: Read Back from Figma

### Step 1: Get Design Data
When the director says they're done:
```
Use Framelink MCP get_figma_data with the Figma file URL
```

### Step 2: Parse Figma Response
Extract from the data:
- Node tree with absolute positions (`absoluteBoundingBox`)
- Fill colors (`fills[].color` — RGBA 0-1 range, convert to hex)
- Stroke colors and weights
- Corner radii
- Text content and styles (fontFamily, fontSize, fontWeight)
- Auto-layout properties (layoutMode, itemSpacing, padding)
- Layer names (should match element IDs)

### Step 3: Diff Against Original ui-spec.json
Detect:

**Position changes:**
- Compare absoluteBoundingBox against original anchor/offset values
- Flag any element that moved more than 2px

**Color changes:**
- Compare fill colors against palette values
- Flag new colors not in original palette

**Size changes:**
- Compare width/height against original min_size
- Flag resized buttons, panels, containers

**Text changes:**
- Compare `characters` against original text values

**Structural changes** (design-system mode — matched by the `elementId`/`owner` shared-plugin-data tags,
or by sanitized layer name when untagged, so renames/moves don't read as add+delete). Emit each as an
EXPLICIT `op` reading (mockup-parse → ui-diff-apply); never auto-apply inferred structure:
- A node with NO matching spec id (new layer) → an **add** reading:
  `{ owner:"template", op:"add", template, parent:<parent id|null>, index, element:{ id:<sanitized name>,
  node:<semantic kind from the Figma node type>, text/style/font/anchor/min_size... } }`.
- A spec element with NO matching node → a **remove** reading: `{ owner:"template", op:"remove", template, element:<id> }`.
- Children reordered under a parent → a **reorder** reading: `{ owner:"template", op:"reorder", template, parent, order:[ids] }`.
- Owner defaults to `template` (shared); a single-screen-only add is `instance` and ui-diff-apply returns
  **needs-variant** (fork a template variant) — surface that, don't force it. Map the Figma node type →
  semantic `node` (Frame→panel/box, Text→text, button-like→button, Image→image, auto-layout V/H→vstack/hstack);
  when ambiguous, confirm before emitting an `add`.

### Step 4: Present Changes
Format detected changes as a clear summary:

"I detected these changes from your Figma edits:

**Moved:**
- title: moved up 40px (offset_y: 200 → 160)

**Colors:**
- accent changed from #e94560 → #ff6b6b

**Sizes:**
- btn_play widened from 300 → 340px

**Text:**
- title: 'DARK REALMS' → 'REALM OF SHADOWS'

Apply these changes? Also apply color changes to other screens?"

### Step 5: Update ui-spec.json
Apply confirmed changes. If palette change affects all screens, update all ui-spec.json files.

## Color Conversion

```python
def figma_color_to_hex(color):
    """Figma RGBA (0-1) to hex."""
    r = int(color.get('r', 0) * 255)
    g = int(color.get('g', 0) * 255)
    b = int(color.get('b', 0) * 255)
    a = color.get('a', 1.0)
    if a >= 0.99:
        return f"#{r:02x}{g:02x}{b:02x}"
    return f"#{r:02x}{g:02x}{b:02x}{int(a * 255):02x}"
```

## Naming Convention for Figma Layers
- Layer names = element IDs from ui-spec.json (snake_case)
- Group names = semantic regions: "background", "content", "buttons", "header", "footer"
- Prefix with screen_id for multi-screen files: "main_menu/btn_play"

## Error Handling
- Framelink MCP not configured → fall back to REST API via curl
- Figma file not accessible → report error, suggest checking PAT
- Layer names don't match element IDs → use position-based matching as fallback
- Rate limit (429) → wait and retry with exponential backoff

## Security
- Never embed the Figma PAT in generated code or log output
- Sanitize all Figma-sourced strings before using in .tscn/.gd generation
- Use `tools.ui_sanitize.sanitize_node_name()` for layer names
- Use `tools.ui_sanitize.sanitize_tscn_string()` for text content
