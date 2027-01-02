---
name: web-capture
description: Capture a screenshot of a web (Phaser/three.js) prototype via run-web-capture.mjs, on request; guards blank/low-variance frames; returns the absolute PNG path. Use when the user asks to see a visible change, or when you want to look at one. The Godot analog is `capture-screenshot`, the Unity analog is `unity-capture`.
---

# Web capture

The web analog of `capture-screenshot` / `unity-capture`. Drives a real browser against the
prototype, captures a PNG and checks it is not blank. Runs on request only.

## When to use

- When the user asks to see a **visible** change in a web prototype (a new scene, sprite/particle
  effect, HUD element, layout change), or when you want to look at one.
- NOT for pure logic — that's `web-validate` + `web-smoke`.
- Only when `config.json` engine is **web**. For Godot use `capture-screenshot`, for Unity use
  `unity-capture`.

## Preconditions

1. **Engine is web** (`.playdreams/config.json` → `engine: "web"`).
2. **`web-smoke` already passed** for this prototype — never screenshot a prototype that doesn't
   run cleanly.
3. **An explicit prototype directory and label.** No implicit "current prototype" or default label.

## Run it

```bash
node .playdreams/scripts/run-web-capture.mjs --dir <abs> --label <label>
node .playdreams/scripts/run-web-capture.mjs --dir <abs> --shot <id>      # named shot
```

This script is implemented by a separate workstream — the CLI contract below is what to rely on;
do not assume flags or output shape beyond what's documented here, and do not attempt to implement
or patch the script from this skill.

**CLI contract:**
- `--dir <abs>` — **required.** Absolute path to the prototype's app root.
- `--label <label>` — **required** unless `--shot` is given. kebab-case label for the shot (e.g.
  `enemy-spawn-wave`, `hud-combo-meter`) — used in the output filename and any capture record.
- `--shot <id>` — capture a **named shot** from the prototype's `shots.json`. The shot owns the
  viewport, DPR, sim time and camera, so the same id yields the same framing every run. Writes a
  `<png>.json` sidecar recording exactly what was applied.
- Prints (at minimum) an absolute `pngPath` on success (always the last stdout line).
- Prints `[web-capture] adapter: <renderer>` — the GPU adapter the page actually rendered with,
  marked `[SOFTWARE]` for SwiftShader/llvmpipe and other software rasterisers. Headless runs are
  normally software: the PNG is a **look**, not a perf number and not a GPU-fidelity reference
  (shader precision, MSAA and extensions can differ from a real GPU). The adapter is also in the
  capture record and the `--shot` sidecar.
- Every capture also writes `<name>.rects.json` beside the PNG: DOM text elements' rects in image px
  (× DPR), font px and colour, for `mobile-ui-check.mjs capture` (text-over-image contrast). Text
  drawn inside a `<canvas>` is invisible to it (`canvasText: "not-dumped"`). Never fails the capture.

**A one-off `--label` is a look; a `--shot` is a comparable.** Use `--label` for an ad-hoc
"show me this feature" capture. Use `--shot` whenever the image will be compared against anything —
a later run, a baseline, another prototype. An unnamed capture has no fixed camera, viewport or sim
time, so two of them differing tells you nothing. **A baseline built from `--label` is not a
baseline.**

Registry: `shots.json` at the prototype root, managed by `.playdreams/scripts/web-shots.mjs`.
Validation is strict and fails closed **before booting** — an unknown key is an error, and a shot
declaring a camera against a template with no `__GAME_TEST__.applyShot` exits 1 rather than
silently capturing the default view.

**What it does:** boots the prototype (dev server or a built preview, per the script's own
default), drives it to the state you need to verify — via `__GAME_TEST__.injectInput()` /
`advanceTime()` for a dynamic state, or just the natural boot state for a static one — captures a
screenshot, then runs the shared blank/low-variance check (`pixel-verdict.mjs`, the same one the
Godot `run-capture.mjs` runner uses) before returning success.

## Output contract (bounded)

- The runner writes only to `.playdreams/var/screenshots/web/` and keeps the newest **N**
  captures there (with their sidecars). N is the one screenshot-retention setting: default 200;
  `PLAYDREAMS_SCREENSHOT_RETENTION=<n>` in `.env` (wins), else Art Studio **Settings >
  Screenshots** (`screenshots.retention`); a whole number from 10 up, or `0` / `off` to keep
  everything. A bad value warns and keeps 200.
- A project script that produces many images (sweeps, perf runs, view samplers) follows the same
  contract: write under a `captures/` folder (gitignored, so it stays out of git), keep a compact
  per-run summary (JSON, a contact sheet) plus a few representative failure images, prune older
  runs, and never commit them.
- The Art Studio Gallery lists every capture under its **Screenshots** chip: this runner's folder
  and any `screenshots/` or `captures/` folder, gitignored or not. Screenshots never appear under
  All, In Game or any other chip, so they cannot flood the Gallery, and they are never hidden.

## Review the screenshot

**Always use the returned path** — there is no `screenshots/latest.png` convention in this lane
either. If `pngPath` is present, read it with the Read tool and look at it. Verify the shot actually
contains the state it claims to prove (the empty-first-frame trap applies here exactly as it does
in Godot: a capture taken before the scene populated can look like a clean pass with none of the
intended content).

Judge it yourself and show the user the `pngPath`. There is no verdict round and no art gate on the
web track.

## Output

- **PASS** — screenshot captured and not blank (non-blank, sufficient variance). Include the
  absolute `pngPath`.
- **FAIL (blank frame)** — the frame was blank/near-uniform. First check whether the state was
  actually reached (a stale scene, an unresolved async load, a capture fired before `create()`
  populated the scene) before re-running.
- **UNAVAILABLE** — the dev server/build failed to start, or the browser failed to launch. Report
  as infrastructure, not a feature failure.

## Gotchas

- **Never substitute a different state for the one that was approved/requested.** The captured
  state must be the exact state under review, not a nearby stand-in — same rule as the cross-engine
  visual-fidelity discipline.
- **Determinism helps repeatability here too** — driving to a specific state via `injectInput` +
  `advanceTime` (seeded RNG) means a re-capture reproduces the same frame, unlike relying on
  real-time timing to "happen to" land on the right moment.
- A PASS only proves the frame isn't blank/degenerate — it says nothing about whether it looks good.
- **Read the adapter line before comparing.** Two captures are comparable only from the same
  adapter class; never put a `[SOFTWARE]` capture next to a real-GPU one as a regression.
- **Many views, one verdict?** Judging a 3D world from a few named shots flatters it; the postcard
  sampler (`.playdreams/engines/web/agent-extensions/_postcard-sampler-web.md`) samples seeded
  reachable views and scores them blind. Perf numbers: `_realgpu-perf.md` in the same folder.
