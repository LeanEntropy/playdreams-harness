<!-- on-demand: Load when making a fixed-ratio Godot 2D game responsive across phone/tablet/desktop aspect ratios, or when a board / HUD bar / popup lays out wrong on resize or on a non-design aspect. Also load for safe-area/cutout/notch, orientation-enum, or device-density (DPI) issues on Android. -->
# Godot Responsive Layout

Recipe for making a **fixed-ratio** Godot 2D game — authored at one design size (e.g. `720x1280`)
— adapt to any window/screen aspect, from an ultrawide phone in portrait to a `3:4` tablet, without
re-authoring scenes. The crux: **different element types want different responses to the same resize.**
A board wants to grow and re-center; a HUD bar wants its buttons pushed to the physical screen edges;
a popup wants to stay a fixed-proportion card. One global scale on everything is wrong.

## Project stretch baseline

Set once in `project.godot` (these are the Godot 4.7 new-project defaults; a 4.6 project must set them):

```ini
[display]
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"
window/size/viewport_width=720
window/size/viewport_height=1280
```

**Every rule below assumes LTR, and Godot does not.** "Leading edge", the `left`/`right` inset keys in
the safe-area section, and the SPREAD rule's corner assignments are all LTR-relative — on an RTL locale
Godot mirrors every `Control`, so a layout verified here still breaks there. It mirrors even in an
English-only game with no translations, because the layout direction follows the **application** locale
and that is seeded from the **device** locale. Pin the locale and declare LTR on the layers with fixed
spatial semantics before trusting any of this: `coding-standards.md` § Right-to-left layout.

`canvas_items` + `expand` keeps your authored `720`-wide 2D coordinate space and *shows more* on the
long axis rather than letterboxing — so a wider window exposes more world on the sides, a taller one
more above/below. That extra space is what the three rules below distribute. **Read the real logical
size the way the gotcha section says — not from `get_viewport_rect()`.**

## The three rules (layout differs per element type)

| Element type | Rule | Behaviour on a bigger / differently-shaped viewport |
|---|---|---|
| **Board / play-area** | **FILL** | Center in the LIVE viewport on **both** axes; scale-to-fit (bigger cells/tiles when there's room); cap at a **max** scale (no min-floor, or it can overflow). |
| **HUD top/bottom bar** | **SPREAD** | Distribute the bar's elements to the **physical screen edges** (fill the bar). NOT a centered fixed-width block that leaves the corners empty. |
| **Popup / overlay panel** | **CARD** | Keep authored proportions + padding; **uniform** scale capped at 1.0; center it. Never stretch, never full-bleed. A full-rect dim/scrim *behind* the card is fine. This is the **opposite** of the board. |

## Critical gotcha — read the REAL logical viewport size

Under `stretch/mode=canvas_items` + `stretch/aspect=expand`, **`get_viewport_rect()` and
`get_visible_rect()` report the BASE design size (`720x1280`), NOT the live window.** The extra
`expand` space is applied as a canvas transform; it does **not** widen the reported viewport rect.
Two failures follow if you trust it:

- Layout is computed against a fixed `720x1280`, so the board never uses the real extra width/height
  and never re-centers to the true screen center.
- The `root.size_changed` handler sees an *unchanged* size, so a threshold check never fires and the
  layout **never recalculates on resize at all.**

This corrects a common wrong assumption ("with `canvas_items`+`expand` the viewport size follows the
window"). It does not. Derive the logical size from the **window** instead:

```gdscript
const DESIGN_W: float = 720.0
const DESIGN_H: float = 1280.0

func _logical_viewport() -> Vector2:
    var win := Vector2(get_window().size)                 # real window pixels
    var sc: float = min(win.x / DESIGN_W, win.y / DESIGN_H)  # the expand scale factor
    return win / sc                                        # logical size (>= design on the long axis)
```

`win.x / sc` is the logical width, `win.y / sc` the logical height. At the exact design ratio this
returns `720x1280`; wider windows return `>720` width, taller windows return `>1280` height — which is
exactly the space the three rules distribute.

> **Cross-reference:** the bundled recipe `pd-godot-engineering` → `responsive-ui-scaling` reads
> layout from `get_viewport_rect().size` and its notes imply that size follows the window. Under
> `canvas_items`+`expand` that is **wrong** (see above) — use `get_window().size` derivation there too.
> The recipe JSON has been annotated with this caveat.

## Rule 1 — board FILL

Center on both axes in the live viewport, scale cells to fit, cap growth. Consumers reposition their
children off the `layout_changed` signal (do not recompute per-frame).

```gdscript
extends Node2D

const DESIGN_W: float = 720.0
const DESIGN_H: float = 1280.0

signal layout_changed

@export var cols: int = 8
@export var rows: int = 8
@export var margin: float = 24.0
@export var band_top: float = 120.0     # reserve the top HUD band
@export var band_bottom: float = 200.0  # reserve the bottom HUD band
@export var max_cell: float = 96.0      # cap growth; NO min-floor -> never overflow a small screen

var cell_size: float = 64.0
var board_origin: Vector2 = Vector2.ZERO

func _ready() -> void:
    await get_tree().process_frame                       # window size is final after one frame
    get_tree().root.size_changed.connect(_relayout)
    _relayout()

func _relayout() -> void:
    var vp := _logical_viewport()
    var avail_w: float = vp.x - margin * 2.0
    var avail_h: float = vp.y - band_top - band_bottom
    cell_size = min(avail_w / float(cols), avail_h / float(rows))
    cell_size = min(cell_size, max_cell)                 # cap only
    var board := Vector2(cell_size * cols, cell_size * rows)
    board_origin = Vector2(
        (vp.x - board.x) * 0.5,                          # center X in the LIVE viewport
        band_top + (avail_h - board.y) * 0.5)            # center within the play band
    layout_changed.emit()

func _logical_viewport() -> Vector2:
    var win := Vector2(get_window().size)
    var sc: float = min(win.x / DESIGN_W, win.y / DESIGN_H)
    return win / sc
```

## Rule 2 — HUD bar SPREAD

Snapshot each child's authored center-x **once** at `_ready()`, then on `size_changed` re-project that
center into the live logical width. Skip full-width-anchored nodes — the stretch system already handles
those. Attach to the bar's `CanvasLayer` (or the bar root).

```gdscript
extends CanvasLayer

const DESIGN_W: float = 720.0

var _base_center_x: Dictionary = {}   # node -> authored center-x (snapshot once)

func _ready() -> void:
    for child in get_children():
        if child is Control:
            var c := child as Control
            if is_equal_approx(c.anchor_left, 0.0) and is_equal_approx(c.anchor_right, 1.0):
                continue                                 # full-width anchored -> let stretch handle it
            _base_center_x[c] = c.position.x + c.size.x * 0.5
        elif child is Node2D:
            _base_center_x[child] = (child as Node2D).position.x
    get_tree().root.size_changed.connect(_spread)
    await get_tree().process_frame
    _spread()

func _spread() -> void:
    var vw: float = _logical_viewport_width()
    for node in _base_center_x:
        var target: float = _base_center_x[node] * vw / DESIGN_W   # re-project authored center
        if node is Control:
            (node as Control).position.x = target - (node as Control).size.x * 0.5
        elif node is Node2D:
            (node as Node2D).position.x = target

func _logical_viewport_width() -> float:
    var win := Vector2(get_window().size)
    var sc: float = min(win.x / DESIGN_W, win.y / 1280.0)
    return win.x / sc
```

A child authored near the left edge (small center-x) stays near the left; one authored near the right
(center-x near `720`) is pushed out to the real right edge — so the bar fills the physical width instead
of clustering in a `720`-wide block in the middle.

## Rule 3 — popup CARD

The opposite of the board: preserve the authored card, never stretch it. Popup root is `PRESET_FULL_RECT`
holding a full-rect `Scrim` (ColorRect dim) + a `Card` Control at its **authored** size. Only the card's
uniform scale + position change.

```gdscript
extends Control
## Root: PRESET_FULL_RECT. %Scrim = full-rect dim (anchors 0..1). %Card = authored-size Control.

const DESIGN_W: float = 720.0
const DESIGN_H: float = 1280.0

@onready var _card: Control = %Card

func _ready() -> void:
    get_tree().root.size_changed.connect(_fit)
    await get_tree().process_frame
    _fit()

func _fit() -> void:
    var vp := _logical_viewport()
    var pad: float = 48.0
    # uniform scale so the whole card + padding fits; capped at 1.0 so it never enlarges past authored
    var s: float = min((vp.x - pad * 2.0) / _card.size.x, (vp.y - pad * 2.0) / _card.size.y)
    s = min(s, 1.0)
    _card.scale = Vector2(s, s)                    # pivot at top-left (0,0)
    _card.position = (vp - _card.size * s) * 0.5   # center the scaled box

func _logical_viewport() -> Vector2:
    var win := Vector2(get_window().size)
    var f: float = min(win.x / DESIGN_W, win.y / DESIGN_H)
    return win / f
```

Never give the card full-rect anchors or a per-axis stretch — that's the board's rule and it warps the
card on off-design aspects. The scrim is the only full-bleed element.

## Capturing the full responsive matrix on a dev box

A dev desktop can't render true tablet pixel counts — the OS window-manager clamps a large portrait
window (e.g. `1290x2796`) to the display. But letterbox/anchor geometry under `canvas_items`+`expand`
is **scale-invariant**: an aspect-exact *small* window reproduces the layout faithfully at any ratio.
So render each supported aspect at a shared small height and let `run-capture.mjs` size the window —
the layout is pixel-for-pixel the same shape a full-res device would show.

Fix the height at `880` and vary width per aspect (spans the popular range, ~`21:9` tall → `3:4` wide):

| Aspect (w:h) | Device class | Window (`--width` x `--height`) |
|---|---|---|
| 9:21 (~21:9 tall) | ultrawide phone, portrait | `377 x 880` |
| 9:19.5 | modern phone | `406 x 880` |
| 9:16 | classic phone | `495 x 880` |
| 2:3 | small tablet | `587 x 880` |
| 3:4 | tablet (widest supported) | `660 x 880` |

```bash
node .playdreams/scripts/run-capture.mjs <scene> aspect_9x16 --width 495 --height 880
node .playdreams/scripts/run-capture.mjs <scene> aspect_3x4  --width 660 --height 880
# ...one per row; report each returned absolute pngPath for the Jen verdict.
```

Because the game keys its layout off `get_window().size`, each aspect-exact window drives the real
responsive code — the capture *is* the layout that ships. The widest supported ratio (`3:4`) doubles as
the web play-area shape (see the web export note). Cross-reference the **`capture-screenshot`** skill for
the full capture-and-verdict loop; always use the returned path, never a fixed `screenshots/latest.png`.

## Safe area, cutouts & real-device diversity (mobile)

Aspect-ratio scaling (above) gets the geometry right on an idealized rectangle. Real phones aren't
rectangles for UI purposes — camera cutouts, punch-holes, rounded corners, and gesture-nav bars eat into
the top/bottom/edges, and different devices report **wildly** different pixel counts at the same aspect.
Skipping this is exactly how a shipped game rendered its HUD **behind a phone's camera cutout** — the
layout was verified only at the design canvas, never at a real device ratio + cutout.

### 1. Display cutouts / safe area — mandatory

Inset every **top/bottom/edge-anchored** element — HUD bars, back/settings buttons, the bottom nav — by
`DisplayServer.get_display_safe_area()`. **Gotcha: this returns a display-space `Rect2i` in device
pixels (Android-specific), NOT the project's stretched logical coordinates** — the same trap as
`get_viewport_rect()` above, one level lower. Diff it against the full window rect, then divide by the
**same expand-scale factor** `_logical_viewport()` uses, to land the insets in logical units:

```gdscript
const DESIGN_W: float = 720.0
const DESIGN_H: float = 1280.0

## Logical-space insets {left, top, right, bottom}. Only Android and iOS report real ones: desktop
## returns the usable part of the SCREEN (not the window), and headless returns an empty rect.
func _safe_area_insets() -> Dictionary:
    var win  := Vector2(get_window().size)               # real window pixels
    var safe := DisplayServer.get_display_safe_area()    # Rect2i, device pixels
    if not OS.has_feature("mobile") or not safe.has_area() or win.x <= 0.0 or win.y <= 0.0:
        return {"left": 0.0, "top": 0.0, "right": 0.0, "bottom": 0.0}
    var sc: float = min(win.x / DESIGN_W, win.y / DESIGN_H) # same scale factor as _logical_viewport()
    return {
        "left":   maxf(0.0, safe.position.x / sc),
        "top":    maxf(0.0, safe.position.y / sc),
        "right":  maxf(0.0, (win.x - safe.end.x) / sc),
        "bottom": maxf(0.0, (win.y - safe.end.y) / sc),
    }
```

**An empty rect means "no insets".** Without that check a headless Godot 4.8 test (64x64 window) gets a
bottom inset of 1280 and the whole layout moves off the screen.

Apply on top of Rule 2's SPREAD, e.g. from the HUD's `_spread()`:

```gdscript
func _apply_safe_area(top_bar: Control, bottom_bar: Control) -> void:
    var inset := _safe_area_insets()
    top_bar.position.y = max(top_bar.position.y, inset.top)
    bottom_bar.position.y -= inset.bottom     # pull off the bottom edge / gesture-nav bar
```

The **difference between the full window rect and the safe-area rect is your inset** — never apply
`safe.position`/`safe.size` directly to a Control's position/margin; that is still device pixels and
will be wrong (usually tiny) at any non-1:1 stretch scale.

### 2. Anchor screen-level transients to the screen, not gameplay containers

Full-screen HUD text, combo/juice popups, toast notifications — anything meant to cover the **screen** —
must be a child of a top-level `CanvasLayer` sibling to the board, never a child of the board/gameplay
Node2D. A combo-text node parented under the board inherits the board's local transform and clip rect —
it "stops at the bottom of the board" instead of covering the screen. Recompute its layout from the
**live** `_logical_viewport()` on every relayout signal, same as Rules 1-3 — never cache the design-time
`DESIGN_H`/`DESIGN_W` as if it were the final on-screen size; under `expand` it isn't.

### 3. Orientation is an INT enum in Godot 4

`display/window/handheld/orientation` in `project.godot` is an **integer enum**
(`DisplayServer.ScreenOrientation`: `0=LANDSCAPE, 1=PORTRAIT, 2=REVERSE_LANDSCAPE, 3=REVERSE_PORTRAIT,
4=SENSOR_LANDSCAPE, 5=SENSOR_PORTRAIT, 6=SENSOR`), not the Godot-3 string (`"portrait"`). A migrated
Godot-3 project keeps the string value in `project.godot`; Godot 4's Android exporter **silently casts
it to `0` (Landscape)** — the apk ships landscape while the project setting still *reads* "portrait" and
nothing errors. `export-android.mjs` already flags this (`checkOrientation()`, a WARNING at export
time) — the correct fix is authoring the integer value in the first place. Set it at runtime with
`DisplayServer.screen_set_orientation(DisplayServer.SCREEN_PORTRAIT)` if it ever needs to flip in code.

### 4. Density/DPI — same aspect ratio, different pixels

Two phones can share a `9:20` aspect and still differ **~3x in raw pixels**: a `1080x2400 @ 440dpi`
flagship vs a `720x1280 @ mdpi (~160dpi)` budget phone. Never hardcode pixel sizes (font size, stroke
width, touch-target minimums) — derive everything from the **logical viewport** (Rules 1-3 already do
this), and where a true device-independent physical size matters (min touch target ~48dp), consult
`DisplayServer.screen_get_dpi()` (real device DPI on Android; `screen_get_scale()` is mainly meaningful
off-Android). Always **clamp** the derived scale — reuse this doc's existing `max_cell` / `s = min(s, 1.0)`
patterns; an unclamped scale factor blows up on a high-DPI tablet and starves a low-DPI budget phone.

### 5. Test device diversity locally — no farm required

A real-GPU emulator plus `adb` reaches most of this without a device farm — **never a software-GL
emulator** (it both false-fails and false-passes at this class of bug). Drive it directly:

```bash
adb shell wm size 1080x2400        # pixel count
adb shell wm density 440           # dpi
adb shell cmd overlay enable-exclusive com.android.internal.display.cutout.emulation.tall   # or .double / .wide / .corner
# ...screenshot (run-capture.mjs / adb exec-out screencap -p), then reset:
adb shell wm size reset
adb shell wm density reset
adb shell cmd overlay disable-exclusive com.android.internal.display.cutout.emulation.tall
```

| Class | `wm size` | `wm density` | Watch for |
|---|---|---|---|
| Tall phone (punch-hole/cutout) | `1080x2400` | `440` | top bar clipped by the cutout inset |
| Mid phone | `1080x2280` | `420` | baseline — should already pass |
| Base/low-DPI phone | `720x1280` | `320` | Rule-1 board overflow; clamp not tripping |
| Tablet | `1600x2560` | `320` | Rule-3 popup CARD cap (`s <= 1.0`) not overflowing |

Run the full **tall-phone / mid-phone / tablet / base** matrix, screenshotting each — same reason the
aspect-ratio matrix above exists: a layout that passes at the design ratio can still fail on a real
device's pixel count or cutout. Full real-GPU / farm / device-diversity treatment lives in
`.playdreams/engines/godot/agent-extensions/_android-release-verification.md` §5 — this section covers
only the responsive-layout half (safe area + insets); don't duplicate the launch/render/farm material
here.

## Related resources

- **Coding standards:** `.playdreams/engines/godot/agent-extensions/coding-standards.md` → §Backgrounds
  (full-rect `TextureRect` cover), §Anti-Patterns (author responsive from the start).
- **Web export shape:** `.playdreams/agent-extensions/_web-runtime-smoke.md` → constraining the HTML5
  canvas to a portrait box so a landscape browser doesn't render the board tiny.
- **Android release verification:** `.playdreams/engines/godot/agent-extensions/_android-release-verification.md`
  §5 — real-GPU emulator/device matrix, cutout emulation, farm runbooks (the safe-area section above
  covers only the layout math).
- **Bundled recipe:** `pd-godot-engineering` → `search_recipes` / `get_system_recipe`
  `responsive-ui-scaling` (annotated with the `canvas_items`+`expand` viewport caveat above; its
  `adaptation_guide` safe-area note is promoted into full doctrine above).
- **Capture loop:** `capture-screenshot` skill · `.playdreams/scripts/run-capture.mjs` (`--width`/`--height`).
- **Official Godot docs:** `context7` MCP → `/websites/godotengine_en_4_6` (query "multiple resolutions",
  "stretch mode", "safe area"); verify against the project's version lib (`/websites/godotengine_en_4_7` on 4.7; Godot 4.6+).
