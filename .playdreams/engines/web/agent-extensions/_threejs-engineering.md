<!-- on-demand: three.js implementation workflow + engineering deep-dive. Read before writing gameplay
code in a three.js (3D) prototype. The 3D sibling of _phaser-engineering.md. Paths below are relative
to agent-extensions/. -->
# three.js Game Engineering — usage notes

three.js is this lane's **3D** framework (Phaser 4 handles 2D). Distilled from the vendored fork
(`LeanEntropy/threejs-phaser-game-skills`, MIT — loop/renderer/disposal/pointer patterns and the
canvas-inspection QA gate) and from building the `threejs-vite` template. This file is the workflow +
the load-bearing gotchas; there is no official-vendor skill pack for three.js (unlike Phaser), so for
API depth beyond this, lean on `context7` MCP and the library's own docs/examples — don't re-derive
renderer internals from memory.

Tween easing curves (tween.js `Easing.*`): `../../../agent-extensions/_easing-functions.md` —
engine-agnostic catalog + per-engine mapping.

## Implementation workflow

1. Read `_web-template-contract.md` first — every scene you write keeps the contract's
   `__GAME_TEST__` hooks, determinism, tuning, and input rules intact. That file is the single
   definition of `__GAME_TEST__` (`renderGameToText`, `advanceTime`, `injectInput`, `setSeed`,
   `getErrors`, and the optional `checkInvariants`, `applyShot` and probe hooks); extend it there,
   never re-declare it per prototype. "Testing through `__GAME_TEST__`" below shows how to use it.
2. Scaffold from the `threejs-vite` template (`engines/web/templates/`), never from scratch — the
   sim/render split, seeded RNG, fixed clock, disposal, DPR cap, virtual stick, and the headless
   capture warmup are already solved. Don't hand-roll boilerplate the template already ships.
3. Structure: `game/sim.ts` (pure logic) + `game/Game.ts` (controller) + `render/scene.ts` (the view)
   + `systems/` (input, camera, stick) + `config/tuning.ts`. Keep each file under ~300 lines.
4. Implement in playable increments: input → sim state → mirror onto meshes → collision → juice →
   HUD. Verify each increment on a live dev server (`npm run dev`) before the next.
5. Before calling a feature done: `web-validate` (typecheck + lint), then the `web-smoke` runtime
   gate, then `web-capture` for anything visible.
6. **Copy, never import across prototypes.** To reuse a module from another prototype, copy the
   file in and own it. An import, alias or `file:` dependency that reaches into a sibling
   prototype breaks both builds the day either one changes.

## Renderer & canvas setup

- One `THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" })`.
  Set `outputColorSpace = SRGBColorSpace` and a tone mapping (`ACESFilmicToneMapping`, exposure ~1.05)
  so colours read correctly and highlights don't clip — cheap and a big quality win. Enable
  `shadowMap` (`PCFShadowMap`; `PCFSoftShadowMap` is deprecated since r186 and warns) if anything casts shadows.
- **Resize in render, not on a listener.** Each frame, compare the canvas's `clientWidth/clientHeight`
  (× DPR) to its backing `width/height` and only `setSize` + fix `camera.aspect` when they differ (see
  `core/renderer.ts`). This avoids a resize-event race and keeps the canvas crisp.
- **Cap DPR** at ~2 (`Math.min(devicePixelRatio, maxDpr)`). A 3× phone at native DPR renders 9× the
  pixels — the single biggest mobile fill-rate trap.
- Plain `WebGLRenderer`, **not** `WebGPURenderer` — see "WebGPU deferral" below.

## The sim-mirror architecture (same rule as the 2D lane)

The sim is the source of truth; the 3D scene is a **read-only mirror** of it. `game/sim.ts` is pure,
engine-free logic advanced in fixed 60 Hz steps on a flat `[0,width] x [0,depth]` ground plane
(positions are `(x, z)`; `y`/up is a render concern). Each frame `render/scene.ts` copies sim positions
onto meshes — `mesh.position.set(x - halfW, y, z - halfD)` re-centres sim space on the world origin.
Juice (orb collect-pop, emissive pulse, camera shake, player flash) reads *drained sim events* and
never writes sim state, so runs stay deterministic and portable at promotion time. In `testMode` the
RAF loop renders but does NOT step the sim — only `advanceTime` does.

## Lighting & materials (cheap-but-good looks)

- **Two lights carry a whole prototype:** a `HemisphereLight(skyColor, groundColor, ~1.0)` for soft
  ambient fill (sky tint on top, ground bounce underneath — free, no shadows) plus one
  `DirectionalLight(~1.6)` as the key light, `castShadow = true`, with a tight ortho shadow frustum
  sized to the arena (`shadow.camera.{left,right,top,bottom}` = arena half-extent + margin, then
  `updateProjectionMatrix()`). Oversized shadow frustums = blurry, wasted shadow texels.
- **`MeshStandardMaterial` with `emissive` is the glow trick.** Pickups/UI accents set an `emissive`
  colour + `emissiveIntensity`; they read as "lit up" without any post-processing bloom. Pulse the
  intensity with a sine of elapsed time for a living feel.
- Keep materials few and shared where possible (walls share one material). `flatShading: true` on a
  low-poly `IcosahedronGeometry` gives a faceted hazard for free.
- Ground: a `PlaneGeometry` (`MeshStandardMaterial`, `receiveShadow`) + a `THREE.GridHelper` for grid
  lines — procedural, zero assets, and the grid sells the sense of scale/motion in 3D.

## Procedural geometry (contract: zero binary assets)

Build placeholders from primitives: `CapsuleGeometry` (player), `SphereGeometry` (orbs),
`BoxGeometry` (walls), `IcosahedronGeometry` (hazard), `GridHelper` (floor). This is the 3D analog of
Phaser's `Graphics.generateTexture`. Swap for loaded glTF later: put `.glb` under `public/assets/` and
`new GLTFLoader().loadAsync("/assets/model.glb")` in an async boot step (import from
`three/addons/loaders/GLTFLoader.js`).

## Camera follow

A third-person chase camera is a fixed offset from the target plus framerate-independent smoothing:
`camera.position.lerp(target + offset, 1 - exp(-dt / lag))`, then `camera.lookAt(target)`. Lower `lag`
= snappier. Add impact **shake** as a decaying, time-based (sine, not `Math.random`) positional
wobble applied after the lerp — view-only, so it never perturbs the deterministic sim (`systems/cameraRig.ts`).

## Disposal discipline (three.js does NOT GC the GPU)

Every `BufferGeometry`, `Material`, and `Texture` holds a live WebGL handle that leaks until you call
`.dispose()`. On restart/reseed, walk the disposable subtree and dispose geometry + materials (+ their
texture maps) before rebuilding — see `render/dispose.ts` (lifted from the fork). Symptom of getting
this wrong: the tab's memory climbs every round and eventually the context is lost. Renderer teardown
on unload: `renderer.dispose()`.

## Input — keyboard, pointer, touch

- Keyboard: track a `Set<string>` of held `event.code`s; read WASD/arrows into an `(x, z)` intent each
  frame. Edge-trigger one-shots (restart) on the keydown transition, not every repeat.
- Touch: a floating DOM virtual stick (`systems/virtualStick.ts`) — the 3D scene has no 2D layer to
  draw into, so the stick is a DOM overlay. Respond only to `pointerType === "touch"` so a desktop
  mouse click never steers/restarts. Handle `pointerup`/`pointercancel` so a dragged-off stick never
  sticks "held" (the #1 mobile input bug).
- Route keyboard, touch, and `__GAME_TEST__.injectInput` through the SAME semantic actions so a test
  and a real player hit identical code.

## Juice (the 3D feel layer, non-blocking)

Tween a scale-pop on pickup (scale up then hide the orb), spike a material's `emissiveIntensity`,
and shake the camera. How strong, how long, in what order, and flash limits:
`../../../agent-extensions/_game-feel.md`. Never flash a full-screen overlay: brighten the object, as the
starter's `arena.flashPlayer()` does. All of it reads drained sim
events; none of it touches sim state. This is the layer Jen plans in `vfx-plan.json`.
A looping background or shape animation (`recipe: motion-loop-catalog`) sets transforms and uniforms
from a 12 s loop clock: `../../../agent-extensions/_motion-loops.md`.

## Performance basics

- **Draw calls are the currency.** Each distinct mesh/material is (roughly) a draw call. For many
  identical objects (bullets, tiles, a crowd), reach for `THREE.InstancedMesh` (one draw call for
  thousands) rather than N meshes — the single biggest 3D scaling lever.
- Share geometries/materials; don't allocate per frame in the render loop (no `new THREE.Vector3()`
  inside `sync` — reuse scratch vectors).
- Cap DPR (above). Keep shadow-map size modest (1024) and the shadow frustum tight.
- Watch that disposal actually runs across restarts (memory should be flat round-to-round).

## Testing through `__GAME_TEST__`

A gameplay test (e.g. "the player can moor at the dock") drives the **contract**, never the
wall clock: load with `?testMode=1&seed=N`, wait for `window.__GAME_TEST__`, then
`injectInput(...)` + `advanceTime(ms)` and assert on `JSON.parse(renderGameToText())`. No
`waitForTimeout`, no sleeping until "it has probably happened": in `testMode` the sim only moves
when `advanceTime` moves it, so a fixed number of steps gives the same answer on every machine.

```ts
await page.goto(`${url}?testMode=1&seed=7`);
await page.waitForFunction(() => !!window.__GAME_TEST__);
const state = () => page.evaluate(() => JSON.parse(window.__GAME_TEST__!.renderGameToText()));
await page.evaluate(() => window.__GAME_TEST__!.injectInput("up"));
await page.evaluate(() => window.__GAME_TEST__!.advanceTime(4000)); // 240 fixed steps
expect((await state()).player.moored).toBe(true);
expect(await page.evaluate(() => window.__GAME_TEST__!.getErrors())).toEqual([]);
```

Put what the test needs to assert into `renderGameToText()` (a `moored` flag, a distance, a
mode), not into a pixel check. Use pixels only for what is genuinely visual.

**Optional probe hooks.** Checks that need a chosen state (a reachable view, a time of day, a
frozen LOD) use the contract's optional probe hooks: `setPose(pose)`, `samplePose(seed)`,
`setTime(hours | null)` and `setLodProbe(probe | null)`, with the camera set by `applyShot`.
Add only the ones a check needs. Implement them in `core/testApi.ts` by delegating to the game
(as `applyShot` does), keep them inert outside `testMode`/dev, and make each **reversible**
(`null` releases the time back to the clock and the LOD back to normal selection), so a probe
can never leak into the next test.

## Dev / tweak panel (dev builds only, optional)

A live control panel (lil-gui ships with three: `three/addons/libs/lil-gui.module.min.js`) is
the fastest way to tune light, fog, water, speeds and quality, and to jump between places. The
recipe that keeps it safe:

- **Build-time dev guard, not just a query flag.** A `?tweak=1` check alone still ships the panel
  and its cheats in the release bundle. Gate the dynamic import on a compile-time constant so
  Vite drops the chunk from `dist`:
  ```ts
  if (import.meta.env.DEV || import.meta.env.VITE_TWEAK === "1") {
    if (new URLSearchParams(location.search).has("tweak")) {
      const { installPanel } = await import("./dev/panel");
      installPanel(game);
    }
  }
  ```
  Check it after `npm run build`:
  `node .playdreams/scripts/web-release-guard.mjs <abs prototype>/dist [--marker "<cheat string>"]`
  (exit 1 lists every shipped file carrying lil-gui, the panel strings or a `tweak-*` chunk).
- **Don't steal game input.** Stop `pointerdown`/`wheel` propagation on the panel root, and stop
  `keydown` only while a panel input has focus, so WASD still drives the game.
- **Force, then release.** A forced state (a time-of-day preset, a weather, a quality tier) must
  have an explicit "release to game" that hands control back to the game's own clock or logic.
- **Reset and export.** "Reset folder", "Reset all" and **"Copy changed values as JSON"**: diff
  `gui.save()` against the snapshot taken at install and copy only the changes, so a tuning
  session ends as a reviewable patch to `tuning.ts`, not as a screenshot of sliders.
- **Folders** (suggested; use what the game has): time and light, fog and sky, weather, water,
  locations (jump, teleport, copy pose), vehicle and character, gameplay cheats, render and perf
  (live fps, ms, draw calls, triangles, textures).
- **Prove that a forced state reaches the frame.** Add one test that forces a panel state (e.g.
  night) and asserts the change in `renderGameToText()` or a sampled pixel. A panel whose
  controls write values the render loop then overwrites looks fine and does nothing.

## The QA gate checklist

What `web-smoke` / `web-validate` / manual verification check before a feature counts as done. Zero
tolerance on the first three — pass/fail, not judgment calls:

- **Console-clean** — no console/page errors during boot, play, restart. `__GAME_TEST__.getErrors()`
  is the source of truth for the runtime gate.
- **Canvas non-blank** — the capture is a real lit scene, not the clear colour. See the headless
  warmup note below — this is the one that bites 3D specifically.
- **Gameplay progression** — `renderGameToText()`'s `frame`/`score` actually advance across
  `advanceTime()`; a static readout means the sim isn't running.
- **Desktop + mobile viewports** — both `desktop-chromium` and `mobile-chromium` pass; mobile is not
  optional.
- **Determinism** — same seed + input sequence → byte-identical `renderGameToText()` across two runs.
- **GPU memory flat across restarts** — proves disposal is wired.

## Headless capture: the compositor warmup (READ THIS)

The harness capture gate (`run-web-capture.mjs`) takes a Playwright **PAGE** screenshot of a freshly
launched headless-Chromium page. A **cold WebGL canvas is captured BLANK**: the headless compositor
does not include a just-created WebGL layer in a page-surface screenshot until it has been presenting
frames for **~1 second** (measured: <500 ms → blank, ≥1000 ms → the real scene). This is NOT fixed by
`preserveDrawingBuffer: true` (tested — it does not help the page-surface path) and NOT by a
readback/`toDataURL`/`gl.finish` inside the same tick; only **wall-clock warmup with the RAF loop
running** fixes it. Phaser dodges this by accident — its heavy boot delays its own `__GAME_TEST__`
hook past the warmup window. The `threejs-vite` template does it on purpose: **in `testMode` it
withholds `window.__GAME_TEST__` for ~1500 ms of rendering, then installs it**, so the gate (which
screenshots as soon as the hook appears) waits out the warmup. If you write a new 3D template or
strip `main.ts`, keep that warmup or the capture gate goes blank. (Real play is never delayed — the
warmup is `testMode`-only.) For your OWN in-page checks you can also screenshot the canvas ELEMENT
(`locator("#game-canvas").screenshot()`) or read `renderer.domElement.toDataURL()`, both of which
force a rasterization and work without the wait.

## WebGPU deferral (and the opt-in path)

Use the stable `WebGLRenderer` by default. three's `WebGPURenderer` (+ TSL, the node-based shader
language built for it) was production-capable as of this lane's research (2026-07: `three/webgpu`
import, automatic WebGL2 fallback, WebGPU in all major browsers incl. Safari 26) — but the renderer
and TSL ecosystem move fast and the QA/screenshot tooling here is validated against WebGL only.
Treat WebGPU as a deliberate, separately-evaluated upgrade — never default a prototype into it.

If a prototype genuinely needs it (compute, TSL materials, instancing at scales WebGL chokes on):
import from `three/webgpu`, `await renderer.init()` before the first frame (it is async — the RAF
loop must not start earlier), keep the automatic WebGL2 fallback on, and RE-VERIFY the capture gate
(the compositor-warmup fix in `main.ts` was validated against WebGL surfaces; confirm non-blank
captures before trusting `web-capture`). Knowledge layer: the `dgreenheck/webgpu-claude-skill`
repo (MIT, r183+) is the reference skill for WebGPU/TSL — vendor a pinned snapshot the way
`phaser-skills/` was, don't route to it live. Verify all of the above against the current three
release notes when opting in — this note is from 2026-07.

## Larger worlds: r187 notes (verified against three r187 / 0.187.0, 2026-12)

Versioned advice: re-check each line against the release notes when the three version changes.

- **`reversedDepthBuffer: true`** (a `WebGLRenderer` option) fixes far-distance z-fighting and
  allows a far plane of kilometres, but it needs `EXT_clip_control`. Without the extension three
  logs a warning and silently falls back to the normal depth buffer, so check
  `renderer.capabilities.reversedDepthBuffer` and keep a fallback (a shorter far plane or a
  separate far pass).
- **Prewarm with `renderer.compileAsync(scene, camera)`** while every material variant is present,
  including the shadow, reflection and impostor variants, and call `renderer.initTexture(t)` for
  each texture. A variant first seen mid-play compiles on the spot: a hitch of tens to hundreds of
  ms in `getProgramInfoLog`.
- **`BatchedMesh`** culls per object (`perObjectFrustumCulled`, on by default), which a single
  `InstancedMesh` does not. Prefer it for many distinct static meshes sharing a material.
- **Alpha-to-coverage needs MSAA.** `material.alphaToCoverage` does nothing without a multisampled
  target (`antialias: true`, or `samples` on a render target); without it, foliage fades fall back
  to hard alpha tests.
- **Generate canvas textures at load, never mid-play.** Procedural placeholder textures belong
  in the boot step (and `initTexture`). A texture created and uploaded during play is a hitch.

## Known three.js gotchas (discovered building `threejs-vite`, 2026-07-03)

- **Cold headless PAGE screenshots are blank** — the compositor-warmup issue above. The single most
  important 3D-specific gotcha; the whole capture gate depends on the `main.ts` warmup.
- **Minification is fine.** Unlike Phaser 4 (which blanks when minified), three.js survives Vite 8's
  default Oxc minifier — verified via the dist-mode `web-smoke` gate. No `minify: false` needed; the
  minified `dist` bundle is ~545 kB (~139 kB gzipped).
- **three.js requires WebGL2.** `WebGL1Renderer` was removed (r163+); you cannot force a WebGL1
  context. (The `WebGL1 vs WebGL2` distinction is not the cause of the capture issue — both behave the
  same for the page screenshot; the warmup is.)
- **Nothing on the GPU is garbage-collected** — dispose geometries/materials/textures on restart or
  leak VRAM (see disposal above).
- **Don't name a scene the source of truth.** The sim owns state; if a mesh position and the sim ever
  disagree, the mesh is the bug — re-sync from the sim, never read gameplay back off a mesh.
- **`readPixels`/`toDataURL` return the correct frame even when the page screenshot is blank** — handy
  when debugging "is it a render bug or a capture bug?" (it's almost always a capture/warmup bug).

## If no reference covers it

`context7` MCP for three.js API docs → search the prototype for similar existing code → build from
first principles, then run `web-validate` (typecheck/lint catch most mistakes even without a
topic-specific reference).
