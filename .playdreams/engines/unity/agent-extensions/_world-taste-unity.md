<!-- on-demand: Load when a world-taste direction must become Unity 6 URP settings — maps sun, fill, fog, exposure and post to the directional light, Lighting window and a Volume. -->
# World taste → Unity 6 (URP)

Maps one `world-taste` direction (`.playdreams/agent-extensions/world-taste/references/art-directions.md`)
onto Unity 6 URP. Jen pastes the rows a plan task needs; the implementer builds them. Directions are
written in three.js terms, so every number is a **start value**: the capture and its reference
photo move it, never taste alone. **Never VFX Graph** (breaks on WebGL2 and mobile —
`_unity-vfx-effects.md`).

## Scene setup

One Directional Light and one Global Volume per world scene. No extra lights to fix darkness
(slop list: one sun).

| Direction field | Unity 6 URP |
|---|---|
| **Sun** elevation `e`, azimuth `a` | Directional Light rotation `(e, a, 0)` (X tilts it down, Y turns it). Pick `a` so shadows fall the way the hero shot needs, then keep it for every camera |
| **Sun colour / intensity** | Light **Color** = the hex; **Intensity** ≈ intensity / 3 as a start (keep the sun-to-fill ratio, not the raw number). Shadow Type: Soft Shadows |
| **Sky** | Lighting window (Window > Rendering > Lighting) > Environment: **Skybox Material** with the `Skybox/Procedural` shader (Sun Size, Atmosphere Thickness, Sky Tint, Ground, Exposure) for most directions, a painted cubemap for REALISM ≤ 3; **Sun Source** = the directional light |
| **Fill** sky / ground / intensity | Environment Lighting **Source = Gradient**: Sky Color = fill sky, Equator = between sky and ground, Ground Color = fill ground; scale the colours by the fill intensity (Gradient has no multiplier). Or Source = Skybox with Intensity Multiplier = fill intensity |
| **Fog** colour / density | Lighting window > Other Settings: **Fog** on, Color = the hex, **Mode = Exponential Squared**, Density = the direction's density. Same curve as three.js `FogExp2`, so the number carries over when one unit is one metre |
| **Exposure** | Volume > **Tonemapping** Mode = ACES (Neutral for low-contrast looks); Volume > **Color Adjustments** Post Exposure (EV) = log2(direction exposure), e.g. 0.85 → -0.23. Lower it before touching bloom if whites clip |
| Bloom | Volume > **Bloom**: Threshold ≈ 1 (HDR on in the URP asset) so only real light sources bloom, low Intensity, modest Scatter |
| **Palette** | Material base colours; one or two saturated accents. Color Adjustments Saturation / Contrast only as a final small nudge |
| Post on | Camera > Rendering > **Post Processing** checked; Anti-aliasing SMAA (or FXAA on low-end) |
| Resolution / shadows | URP Asset: HDR on, MSAA 2x–4x, **Render Scale** 1.0 on desktop, Shadow Max Distance just past the play space, 4 cascades desktop / 2 mobile |

Post-processing stays at upstream's three: tonemapping, bloom on real lights, fog. No Vignette,
Film Grain, Chromatic Aberration, Depth of Field or Motion Blur overrides unless the user asks.
Screen-space custom effects go through a URP Renderer Feature (`_unity-vfx-effects.md`).

**Mobile targets:** the Mobile URP asset; DENSITY about 5, post limited to tonemap + fog, bloom only
if the frame budget allows, Render Scale capped below 1.0 when needed. `perf-gate` has the final
word.

## Building the rest

Terrain, water, foliage: Unity Terrain (or meshes) with distinct grass, tree and moss greens; GPU
instancing for scatter; wind that moves grass and trees out of sync. Shaders: Shader Graph
(`_unity-shader-guide.md`). Effects are code-driven, never Animator or VFX Graph. Anything that
moves: `motion.md` from the vendored folder.

## Verify

`unity-validate` (0 console errors), `unity-playmode-smoke`, then `unity-capture` of each named
camera (hero, wide, eye level, away from the sun). Jen judges each PNG against the slop list and
the camera's reference photo.
