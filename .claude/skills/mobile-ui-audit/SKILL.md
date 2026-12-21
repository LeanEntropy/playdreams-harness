---
name: mobile-ui-audit
description: Jen audits a game screen for phones and tablets — measured checks on its ui-spec (touch targets, spacing, text size, contrast, safe-area bands), capture coverage across aspect ratios, then a judged pass against the mobile UI patterns — and returns one findings list with fixes. Use when a screen of a game targeting android or ios is designed, changed or rejected for layout, before its Jen verdict, or on request ("check this on mobile", "does the HUD fit the notch", "audit the shop screen").
---
<!-- GENERATED from .playdreams/skills/mobile-ui-audit/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Mobile UI audit

One screen, one report. Measure what code can decide, judge only the rest. Engine-agnostic: Godot,
Unity and web all emit from the same resolved ui-spec, and every engine has a capture runner.

**Read first:** `_mobile-ui.md` (foundations, §0 explains the checker) and the screen's section of
`_mobile-ui-patterns.md`. The screen's existing sources: `node .playdreams/scripts/design-sources.mjs "<screen>"`.

## 1. Measure the spec

```bash
node .playdreams/scripts/mobile-ui-check.mjs spec docs/ui/specs/<screen>.json --json
```

- Run from the project root (or pass `--project <dir>`). The checker reads the project itself: the
  targets from scope-state, the engine from config, and whether the screen sits under runtime
  safe-area code (web: an emitted `ui/<screen>.html` with its `.pd-safe` box; Godot: a
  `get_display_safe_area()` call in the screen's scene, its scripts or a scene that hosts it; Unity:
  `SafeAreaFitter` on the prefab or a prefab/scene nesting it). The `safe area:` line says which —
  quote it in the report.
- `[-] not applicable` (exit 0): no android/ios target. Say so and stop — nothing was measured.
  `[?] project context unverifiable` (exit 2): no ledger, or targets never set — ask the user for
  the targets; do not assume.
- `safe area: band check applied` with a fail on an edge element: either move the element, or add
  the engine's inset code. `--safe-area-root` is an override only for inset code the scan cannot see
  (an autoload, a parent it does not reach) — name that code in the report if you use it.
- Every `fail` is a finding. `warn` lines are findings when the audience skews casual or older.
- Exit 2 (unverifiable) means the spec has no measurable sizes or colours — say so; it is not a pass.
- Board or hero art present: `node .playdreams/scripts/ui-zone-check.mjs zones --spec <spec> --props <props.json>`.

## 1b. UI done — measure

```bash
node .playdreams/scripts/ui-done-check.mjs docs/ui/specs/<screen>.json [--project <dir>] --json
```

Every platform, not only mobile. **radius:** at most 4 distinct non-pill corner radii across the
styles the screen uses (a pill, 2r ≥ the element's height, is a shape, not a step); radii 1 px apart
warn. **accent:** at most one accent hue family on buttons beyond the dominant fill. **states:** every
state the screen's pattern spec (`.playdreams/var/jen/ui-patterns/<screen>.json`) marks `required`
names element ids that exist in this spec. No pattern spec → exit 2 (unverifiable): write it
(`ui-concept-generation` Step 1.6); it is not a pass.

## 2. Capture the aspect matrix

Capture the screen at each required aspect with the engine's runner (Godot `run-capture.mjs
<scene> <label> --width W --height H` per the table in `_godot-responsive-layout.md`; Unity
`unity-capture` with the Game View set per aspect; web `run-web-capture.mjs` with the viewport), then:

```bash
node .playdreams/scripts/mobile-ui-check.mjs aspects <png>... [--require 9x21,9x19.5,9x16,2x3,3x4]
```

Portrait-only phone games may drop `2x3,3x4` **only** when the Android manifest declares
`android:appCategory="game"` (`_mobile-ui.md` §4); say which in the report.

Then measure text contrast **on the captures** (text over images, gradients, scenes):

```bash
node .playdreams/scripts/mobile-ui-check.mjs capture <png>... --json
```

It reads each PNG's `<name>.rects.json` sidecar (Godot and web runners write it; Unity does not yet).
Every `fail` is a finding; a `warn` names text that only reads because of its outline or shadow —
check that edge in §3. Any unmeasured text keeps the verdict unverifiable; `unmeasured[]` (and the
`[?]` lines) names each element and why — colour not on screen (shader, gradient or texture text),
`canvas xN` (web text drawn into a canvas), a truncated dump. Each goes to §3 item 5 for a judged
read; list them in the report as not measured.

## 3. Judge what code cannot

Open each capture (`jen-zoom.mjs --fit` for a small-screen read) and walk this list — one line each,
pass or the exact defect:

1. Primary action: one, lower-middle, the largest and highest-contrast element.
2. Safe area on the real captures: no text or control under a cutout, island or home bar.
3. Degradation at 9:16: spacing compressed, optional items hidden — nothing overlapped or clipped.
4. Tall (9:21) and tablet: extra space goes to scenery; buttons and cards keep size (capped widths).
5. Text over art has an outline, shadow or plate; nothing baked into art that needs translating.
6. States differ by more than colour (icon or label): claimed / locked / disabled / selected.
7. The longest expected translation fits (short labels ~2x English).
8. The screen-specific rules from `_mobile-ui-patterns.md` (e.g. close visible from the first frame,
   localised price string, odds link on randomised items, give-up visible on defeat offers).

## 3b. UI done — judge

One line each, pass or the exact defect:

1. The first read is the pattern spec's `hierarchy[0]`.
2. Each required state reads as itself: empty says what to do next; error offers retry or a way out;
   loading shows progress, not a frozen screen.
3. Entry and exit match `presentation`: a modal dims and returns, a sheet rises from the bottom edge
   and dismisses down, a page has a back.
4. The monetization hook never blocks the way out.
5. Nothing listed in `pattern_not_pixels.must_differ` survived from a source (open the source beside
   the capture).
6. The accent colour is reserved for the primary action.

## 4. Report

```
Mobile UI audit — <screen> (<engine>, <canvas>, <scale> pt/unit on <device>)
Targets: <list>   Safe area: <rooted — source | band check — why>
Measured: <exit> — <n> fail, <n> warn          Aspects: covered <list>, missing <list>
Capture contrast: <exit> — <n> fail, <n> warn, <n> unmeasured (<element: why>, ...)
UI done: <exit> — radii <list>, accents <n>, states <pass | missing … | unverifiable: no pattern spec>
Findings (most severe first):
  [X] <check> <element>: <measurement> -> fix: <change in canvas units>
  [!] ...
Judged: <one line per §3 item>
```

Give every fix in **canvas units** (convert with the `_mobile-ui.md` §1 table) so the spec edit is
direct. Jen owns UI scenes and theme: apply the fixes yourself, or name the owner in `nextSteps`
when a fix is code (runtime inset code, manifest flag, layout script). A screen with any `[X]`
cannot get an accepted Jen verdict — the Visual Scorecard's "fails mobile safe areas" is an
automatic failure.
