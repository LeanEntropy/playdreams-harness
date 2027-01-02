<!-- on-demand: Jen's mobile game UI knowledge pack — units and density, touch targets, safe areas / cutouts / gesture zones, aspect ratios, orientation, tablets and foldables, reach, type, accessibility, localisation and UI performance, plus the pack index and the mobile-ui-check validator. Read before designing, reviewing or auditing any screen of a game whose targets include android or ios. -->
# Mobile Game UI (Jen) — foundations

The pack Jen reads when a screen will run on a phone or tablet. Three files, all on demand:

| File | What it holds |
|---|---|
| **this file** | Foundations: units, touch, safe areas, aspects, reach, type, accessibility, localisation, performance (§§0–11) |
| `_mobile-ui-patterns.md` | F2P screen patterns: lobby, HUD, results, shop/IAP, offers, popups, daily rewards, pass, events, badges, FTUE, settings, ads and store policy |
| `_mobile-ui-resources.md` | Verified resources: UI kits, icons, fonts, reference galleries, official guidelines, tools — URL + licence each |

**Implementation lives in the engine docs — this pack does not repeat it.** Godot:
`_godot-responsive-layout.md` (FILL / SPREAD / CARD, safe-area insets, orientation enum, DPI, the
adb cutout matrix). Unity: `_unity-ui.md` + `scenario-unity-mobile` (one safe-area panel,
`CanvasScaler`, Constant Physical Size for thumb controls). Web: `_phaser-engineering.md` § Scale
(`env(safe-area-inset-*)`); `emit-web.mjs` keeps full-bleed art (a `full_rect` image/fill/panel/box)
edge-to-edge and mounts everything else in a `.pd-safe` box inset by the insets — the containing
block of every anchored element, so every anchor mode respects the notch. The host page needs
`viewport-fit=cover` or the insets read 0. Pipeline:
`_ui-generation.md`; reference fidelity: `_ui-fidelity.md`.

**Tags.** **[RULE]** = a platform or standard requirement, source named. **[HEURISTIC]** = a
starting value; validate it per game. Sources were read on 2026-10-18; URLs are in
`_mobile-ui-resources.md` §E.

---

## 0. Measure first — `mobile-ui-check.mjs`

The decidable rules below are code. Run them before any verdict on a mobile screen (the full
procedure — measure, capture the aspects, judge the rest, report — is the `mobile-ui-audit` skill):

```bash
node .playdreams/scripts/mobile-ui-check.mjs spec docs/ui/specs/<screen>.json [--json]
node .playdreams/scripts/mobile-ui-check.mjs aspects <capture.png>... [--require 9x21,9x19.5,9x16,2x3,3x4]
node .playdreams/scripts/mobile-ui-check.mjs capture <capture.png>... [--json]
```

- **`spec`** reads a resolved ui-spec (Godot, Unity and web all emit from it). It converts design
  units to points on the **worst-case phone** (360 dp wide, 16:9 or 20:9 — whichever makes things
  smallest) and checks: touch target ≥ 44 pt (fail) / 48 dp (warn); targets overlapping (fail) or
  < 8 pt apart (warn); text ≥ 11 pt (fail) / 14 pt (warn); text-on-solid-fill contrast ≥ 4.5:1
  (3:1 at ≥ 24 pt); interactive or text elements outside the worst-case unsafe bands.
- **The project decides, not a flag.** Every mode first reads scope-state `targets` (run from the
  project root, or `--project <dir>`): no android/ios target prints `[-] not applicable`, exit 0,
  nothing measured; an absent or unreadable ledger, or targets never set, is unverifiable (exit 2) —
  never assumed mobile or not. For `spec`, the engine (config, then scope-state) says where to look
  for runtime safe-area code; found, the band check is skipped and the `safe area:` line names the
  source:
  - **web** — an emitted `ui/<screen>.html` holding emit-web's `.pd-safe` box (rooted by
    construction; the host page still needs `viewport-fit=cover`).
  - **Godot** — `DisplayServer.get_display_safe_area()` in the screen's `<screen>.tscn`, a script it
    attaches, or a scene/script that hosts that scene (the inset pattern of
    `_godot-responsive-layout.md`).
  - **Unity** — `SafeAreaFitter` (`scenario-unity-mobile`, matched by its `.cs.meta` GUID) on the
    UGUI `<Screen>.prefab` or a prefab/scene nesting it. UI Toolkit has no harness safe-area code to
    find, so it always gets the band check.
  Not found, the band check runs (the emitters place elements at raw canvas coordinates).
  `--safe-area-root` remains an override for inset code no file scan reaches (an autoload, a
  distant parent); it is never the normal path.
- **`aspects`** reads capture PNG sizes and fails when a required aspect class has no capture.
- **`capture`** measures **text over images, gradients and scenes** on the real PNG. It reads the
  `<name>.rects.json` sidecar the capture runner writes beside it (every text element's rect in
  image px, text, font px, drawn colour). Per text rect: pixels near the text colour (±40 per
  channel, plus a 1 px fringe) are glyphs; the rest of the rect is background (a ring around the
  rect when under 20% is left). Contrast of the text colour vs **each** background pixel; the verdict
  is the **5th percentile** (min and median shown) against 4.5:1, or 3:1 at ≥ 24 pt on the worst-case
  phone. Below threshold = fail; with an outline or shadow = warn naming it (the edge is doing the
  work — judge it). The dumped colour absent from the rect (shader, gradient or texture text), no
  sidecar, a sidecar of another picture or no visible text = unverifiable, never a pass. Any
  unmeasured text element keeps the whole verdict unverifiable, and `unmeasured[]` names each one
  with its reason — including `canvas xN` (a web page with canvases, whose text is not dumped) and
  `dump-truncated`.
- Sidecar producers: **Godot** (`autoloads/capture_rects.gd` via the Screenshot autoload — Label,
  RichTextLabel, Button, LineEdit; theme/LabelSettings colour × modulate), **web**
  (`run-web-capture.mjs`, DOM text only — text drawn **into a canvas** (Phaser/three.js) is not in
  the DOM and stays unmeasured; the sidecar says `canvasText: "not-dumped"`). **Unity: not yet** —
  `unity-capture` writes no sidecar, so `capture` is unverifiable there.
- Exit 0 pass · 1 fail · 2 unverifiable (nothing measurable — never a pass) · 3 input absent.
- **What it cannot see:** inset code outside the scanned files (whether it covers every edge
  element is still judged on the captures), text baked into textures, bold weights, canvas-drawn
  web text, Unity text over images, and anything a script moves at runtime. Those stay in the visual
  verdict.

## 1. Units and density [RULE]

- A design-canvas unit is not a point. iOS **pt**, Android **dp** and CSS **px** at 1x are the same
  physical-ish unit; rules below are in pt.
- Under the stretch/scale modes the engines use (`canvas_items` + `expand`; `CanvasScaler` Scale
  With Screen Size), **pt per unit = min(device_w / canvas_w, device_h / canvas_h)**.
- Worst-case conversions (360-dp phone):

| Canvas | pt / unit | 44 pt target | 48 dp target | 11 pt text | 14 pt text |
|---|---|---|---|---|---|
| 720 × 1280 | 0.5 | 88 u | 96 u | 22 u | 28 u |
| 1080 × 1920 | 0.333 | 132 u | 144 u | 33 u | 42 u |
| 1170 × 2532 | 0.253 (height-bound on 16:9) | 174 u | 190 u | 44 u | 56 u |

- Two phones with one aspect differ ~3x in raw pixels. Never author pixel minimums; author in
  canvas units and convert. Physical size is what fingers feel: Hoober's 2017 study puts accurate
  targets at ~7 mm in the screen centre and ~12 mm in corners. For thumb controls that must be a
  fixed physical size, Unity has Constant Physical Size; Godot reads `DisplayServer.screen_get_dpi()`.

## 2. Touch targets [RULE]

- **iOS: 44 × 44 pt** (Apple, Designing for games; 28 pt is the listed absolute floor). **Android:
  48 × 48 dp, separated by 8 dp or more.** WCAG 2.2: 24 × 24 CSS px at AA (2.5.8), 44 × 44 at AAA
  (2.5.5). Apple adds ~12 pt padding around bezeled controls, ~24 pt around unbezeled ones.
- The **hit area may be bigger than the art**. A 32 pt icon gets a 48 pt hit box (Godot: a larger
  `custom_minimum_size` on the button around the icon; Unity: raycast padding on the Image; web:
  padding). The checker measures `min_size`, so give the element the hit size.
- Edges and corners need more than the centre (§1). A close (X) is a full 44 pt target, visible from
  the first frame — never shrunk or delayed to steer the player.
- Destructive or paid actions sit apart from Cancel; never two equal-weight buttons where a mis-tap
  costs money.

## 3. Safe areas, cutouts, gesture zones [RULE]

**Draw art full-bleed; keep interactive elements and text inside the safe area.** A HUD bar's
backdrop may extend into the status-bar inset; its content starts below it.

- **iOS insets (pt, read at runtime, never hard-coded):** portrait top 59 (iPhone 16 / 16 Plus), 62
  (16 Pro, 17, 17 Pro), 68 (iPhone Air); bottom 34 (home indicator). Landscape: sides 59–68, bottom
  20–29, top 0–20. The checker uses the worst case: portrait top 68 / bottom 48, landscape sides 68,
  top 20, bottom 29.
- **Android:** apps targeting SDK 35 are edge-to-edge on Android 15+; targeting SDK 36 removes the
  opt-out. Inset critical UI by the display-cutout insets. **No tap or drag targets under system
  gesture insets**: the bottom edge (home, recents) can never be opted out; back is an inward swipe
  from the left or right edge — a game may claim edge regions with exclusion rects only during
  gameplay, or use immersive mode. Bar heights are not documented as fixed — read the insets.
- **Landscape:** the cutout can be on either side (the player rotates the device), so inset both
  sides symmetrically.
- **Swipe-driven games:** start-of-swipe zones stay off the left/right edges and the bottom edge, or
  the OS eats the gesture.
- Recompute on every inset change: rotation, fold/unfold, multi-window.

## 4. Aspect ratios, orientation, tablets, foldables

- [RULE] Apple: a game must look good and behave well at various aspect ratios, e.g. **16:10,
  19.5:9 and 4:3**; use dynamic layouts and relative constraints, not fixed layouts; in-game menus
  should work in both orientations.
- [HEURISTIC] Phones span **16:9 to ~21:9** (20:9 is common on Android, 19.5:9 on iPhone); iPads
  are 4:3 (Pro ~1.43); Android tablets ~16:10; foldable inner screens are near-square (~1.15–1.2).
- [RULE] Android window size classes by width: compact < 600 dp, medium 600–839, expanded ≥ 840.
- [RULE] **Android 16:** for apps targeting SDK 36, orientation, resizability and aspect-ratio
  restrictions are ignored on displays ≥ sw600dp — **except games that declare
  `android:appCategory="game"`**. The game exemption stays at SDK 37; only the temporary opt-out
  property goes. A portrait-locked game without it is stretched to fill the tablet window. Checked:
  Tier 0 (`verify-manifest.mjs`) fails a release AAB without it at targetSdk ≥ 36, Godot and Unity;
  the default is on (Godot `package/app_category=2`, Unity App Category = Game). Design a tablet
  layout either way.
- **Behaviour per class [HEURISTIC]:**

| Class | Do |
|---|---|
| 9:16 (short phone) | Compress vertical gaps first; drop decorative and optional promos |
| 9:19.5–9:20 | The default layout: full content and side rails |
| 9:21 and taller | Spend extra height on scenery and spacing; never stretch buttons |
| 2:3 · 3:4 tablet, fold | Cap panel and button widths, keep the play column centred, move rails inward or to sides |

- Degrade in this order: **compress spacing → reflow → hide optional content.** Buttons keep their
  size and text stays readable; the board grows (FILL), bars spread (SPREAD), popups stay cards (CARD).
- **Portrait** for one-handed casual, puzzle, idle and merge; **landscape** for two-thumb action, with
  controls in the lower corners. Lock orientation per game; on tablets see the Android 16 rule.
- Prove it with captures: the Godot capture matrix (`_godot-responsive-layout.md`) and
  `mobile-ui-check.mjs aspects`.

## 5. Reach and placement

- Hoober (2013, 780 people): 49% hold one-handed, 36% cradle, 15% use two hands; of one-handed users
  67% use the right thumb. 2017: 75% of touches are by a thumb.
- **The popular "thumb zone" heat-map is disowned by its own author:** people hit the centre faster
  and more accurately than the corners. Do not design to a green/red reach diagram.
- [HEURISTIC] Primary CTA in the lower-middle band, centred (Play, Continue, Claim). Frequent actions
  in the lower half; rare or destructive ones (settings, quit) in the top corners. Nothing critical
  in the bottom unsafe band.
- [HEURISTIC] Tablets are held two-handed by the sides: in landscape, controls in the lower side
  thirds; in portrait, cap content width so the centre stays reachable.
- Landscape control layouts may offer a left-handed mirror in settings.

## 6. Typography

- [RULE] iOS: default text **17 pt**, minimum **11 pt**. Dynamic Type "Large" sizes: Large Title 34,
  Title 1 28, Title 2 22, Title 3 20, Body 17, Callout 16, Subhead 15, Footnote 13, Caption 11.
- [HEURISTIC] Game floors on a phone: body ≥ 14 pt, button labels ≥ 17 pt, currency and timer digits
  ≥ 14 pt. Casual audiences skew older — start at the large end and offer a UI/text-scale setting.
- Text over art needs an outline, shadow or plate. No thin weights. Tabular (fixed-width) digits for
  counters and timers so they do not jitter.
- Fonts: a rounded bold display face plus a legible body face, with glyph coverage for every target
  locale (Noto fallbacks, §8). Approved families go in `art-direction.json` `typography.approved`;
  `art-direction-validate.mjs --theme` enforces them.
- Use SDF/MSDF text (TextMeshPro; Godot font import MSDF) so text stays crisp at every scale.

## 7. Colour and accessibility

- [RULE] WCAG contrast: **4.5:1** normal text, **3:1** large text (18 pt, or 14 pt bold), **3:1**
  for UI components and meaningful graphics (1.4.11). Apple quotes the same bands. Text over art is
  measured on the capture (`mobile-ui-check.mjs capture`, §0), not only on the spec's solid fills.
- [RULE] ~1 in 12 men (8%) and ~1 in 200 women have a colour-vision deficiency. **Never use colour
  alone**: add shape, icon or text. Apple calls out red–green and blue–orange pairs. Claimed /
  claimable / locked / expired states each get an icon and a label, not just a tint.
- [RULE] No content flashing more than three times per second (WCAG 2.3.1).
- [HEURISTIC] Settings carry: text/UI scale, reduce motion (cuts screen shake, parallax and flashing
  VFX), haptics on/off, colour-blind-safe palette for gameplay-critical colours, subtitles for VO.
- Simulate before the verdict: Chrome DevTools "Emulate vision deficiencies" on web builds; Coblis
  for a capture (internal checks only, see resources).
- Never bake words into art: the exact text goes over it (`text-overlay` skill) so it can be
  translated, scaled and contrast-checked.

## 8. Localisation

- [RULE of thumb, IBM via W3C] Expansion from English grows as strings shrink: ≤ 10 chars **200–300%**
  of the original length, 11–20 chars 180–200%, 21–30 160–180%, 31–50 140–160%, > 70 ~130%.
  Button labels are the short strings — the ones that break.
- Design buttons and tabs for ~2x short labels: allow 2 lines or auto-shrink to the 11 pt floor,
  then test the longest locale (German, French, Russian) at 9:16.
- **CJK does not simply shrink:** fewer characters, but wider glyphs and taller lines.
- RTL: Godot mirrors every `Control` under an RTL device locale (`coding-standards.md` § Right-to-left).
- Prices are the store's localised string (Play requires in-app prices to match its billing UI) —
  never a hard-coded "$0.99". Dates, timers and numbers through the locale formatter.

## 9. UI performance

- **Atlas** UI sprites per screen or feature (Unity Sprite Atlas, Godot `AtlasTexture` / import,
  a texture packer on web) so a screen draws in a few batches.
- **9-slice** every panel, button and bar (Godot `NinePatchRect` patch margins; Unity sprite borders +
  Image type Sliced; CSS `border-image`): one small texture serves any size and aspect.
- **Unity:** split canvases — static UI on its own canvas, frequently changing UI on another; turn off
  Raycast Target on non-interactive graphics; hide with the Canvas component, not by destroying.
- Avoid stacks of full-screen translucent layers (overdraw); one scrim per modal. ASTC for UI
  textures on mobile (4x4 for UI and faces — `scenario-unity-mobile`).
- Animate transforms (scale, position, alpha), not properties that rebuild layout every frame.

## 10. Screen structure (engine-neutral)

```
ScreenRoot
├── FullscreenBackground          full-bleed, behind cutouts
├── SafeAreaRoot                  every interactive element and text lives under this
│   ├── Header (Profile · CurrencyBar · Settings)
│   ├── MainContent               board / world / progression art
│   ├── LeftRail · RightRail      overlays on MainContent, never shrink it
│   ├── PrimaryAction
│   └── BottomNavigation
└── OverlayRoot (Scrim · ModalContainer · Toasts)
```

Each element of a concept carries, in the concept brief (the ui-spec schema has no slot for them):
**priority** (critical / standard / optional), **overflow** (reflow / scroll / collapse / hide),
**visibility condition** (e.g. `daily_reward_available`) and **states** (normal, pressed, disabled,
loading; plus selected / locked / claimed where they apply). Optional items are what 9:16 hides.

## 11. Claims this pack corrected

- "Apple says 44 × 44 pt for games": true for iOS, and the games page also lists 28 pt as an
  absolute floor — 44 stays the rule.
- Size tokens such as "icon button 48–56, CTA height 56–72, text 14–18 units" hold **only in pt**.
  On a 720 × 1280 canvas one unit is 0.5 pt, so a "56" button is 28 pt — under the floor. Convert (§1).
- No official Android minimum text size was found; the 11 pt floor is Apple's, 14 pt is a heuristic.
- Thumb-zone heat maps: disowned by their author (§5).
- "Asian languages contract": wider glyphs and taller lines (§8).
- Lobby region percentages and rail conventions are portfolio heuristics, not industry standards
  (`_mobile-ui-patterns.md` §1).
