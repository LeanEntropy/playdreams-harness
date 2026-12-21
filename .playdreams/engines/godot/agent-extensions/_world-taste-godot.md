<!-- on-demand: Load when a world-taste direction must become Godot 4.6+ settings — maps sun, fill, fog, exposure and post to WorldEnvironment and DirectionalLight3D. -->
# World taste → Godot (4.6+)

Maps one `world-taste` direction (`.playdreams/agent-extensions/world-taste/references/art-directions.md`)
onto Godot nodes. Jen pastes the rows a plan task needs; the implementer builds them. Directions are
written in three.js terms, so every number is a **start value**: the capture and its reference
photo move it, never taste alone. Verify any property you are unsure of against the project's
Godot version docs (Context7); per-version deltas: `coding-standards.md`.

## Scene setup

One `WorldEnvironment` (with an `Environment` resource) and one `DirectionalLight3D` per world scene.
No second directional light, no `OmniLight3D` "fill" to fix darkness (slop list: one sun).

| Direction field | Godot |
|---|---|
| **Sun** elevation `e`, azimuth `a` | `DirectionalLight3D.rotation_degrees = Vector3(-e, a, 0)` (the light shines along its -Z). Pick `a` so shadows fall the way the hero shot needs, then keep it for every camera |
| **Sun colour / intensity** | `light_color = Color("<hex>")`; `light_energy` ≈ intensity / 3 as a start (three.js uses physical intensities; keep the ratio between sun and fill, not the raw number) |
| Shadows | `shadow_enabled = true`; `directional_shadow_mode` = PSSM 4 splits on desktop, 2 splits on mobile; `directional_shadow_max_distance` just past the far edge of the play space |
| **Sky** | `Environment.background_mode = BG_SKY`, `sky = Sky` with a `ProceduralSkyMaterial` (stylised, REALISM ≤ 6: `sky_top_color`, `sky_horizon_color`, `ground_horizon_color`, `ground_bottom_color`, `sun_angle_max`) or a `PhysicalSkyMaterial` (REALISM ≥ 7: `rayleigh_coefficient`, `mie_coefficient`, `turbidity`, `ground_color`). Both draw the sun disc from the `DirectionalLight3D` |
| **Fill** sky / ground / intensity | `ambient_light_source = AMBIENT_SOURCE_SKY` with the procedural sky's top colour = fill sky and ground bottom colour = fill ground; `ambient_light_energy` = fill intensity; or `AMBIENT_SOURCE_COLOR` + `ambient_light_color` for flat toon |
| **Fog** colour / density | `fog_enabled = true`, `fog_light_color = Color("<hex>")`, `fog_mode = FOG_MODE_EXPONENTIAL`, `fog_density` from the direction. Godot's curve is not three.js `FogExp2`: tune until far hills fade to the fog colour at the distance the reference shows. `fog_sun_scatter` for a sun-tinted haze; `fog_aerial_perspective` (0.3–0.7) blends distant geometry into the sky; `fog_sky_affect` < 1 keeps the sky readable. Need an exact horizon distance? `FOG_MODE_DEPTH` with `fog_depth_begin` / `fog_depth_end` |
| Layered fog (valleys) | `fog_height` + `fog_height_density`; `volumetric_fog_enabled` only on Forward+ desktop |
| **Exposure** | `tonemap_mode = TONE_MAPPER_ACES` (or `TONE_MAPPER_AGX`, 4.4+, for softer highlights); `tonemap_exposure` = the direction's exposure (same meaning as three.js `toneMappingExposure`). Lower exposure before touching glow if whites clip |
| Bloom | `glow_enabled = true`, `glow_hdr_threshold` ≈ 1.0 so only real light sources bloom, low `glow_intensity`; never on a whole lit surface |
| **Palette** | Material albedo colours; at most one or two saturated accents. `adjustment_*` only for a final small nudge, never to fix a direction |
| Resolution / AA | `rendering/scaling_3d/scale` = 1.0 on desktop; `rendering/anti_aliasing/quality/msaa_3d` 2x–4x, or `screen_space_aa` FXAA on low-end |

Post-processing stays at upstream's three: tonemapping, glow on real lights, fog. No SSR, DOF,
grain, vignette or chromatic aberration unless the user asks.

## Renderer limits

| Renderer | Typical use | Drop |
|---|---|---|
| Forward+ | Desktop | Nothing |
| Mobile | Android / iOS | Volumetric fog, SSAO, SSR, SDFGI; keep glow cheap |
| GL Compatibility | Web export, low-end mobile | Volumetric fog, SDFGI, SSIL; see `_godot-shader-specialist.md` |

**Mobile targets:** DENSITY about 5, post limited to tonemap + fog, glow only if the frame budget
allows, `rendering/scaling_3d/scale` capped below 1.0 when needed. `perf-gate` has the final word.

## Building the rest

Terrain, water, grass and trees: reuse first (`godot_search_recipes`, the engineering MCP;
`_godot-shader-specialist.md` for any `.gdshader`; `godotshaders-sky-atmosphere` for sky shaders).
Grass and scatter use `MultiMeshInstance3D` with per-instance colour variation (three distinct greens,
not one). Wind moves grass and trees out of sync. Anything that moves: `motion.md` from the vendored
folder.

## Verify

`boot-smoke`, then `capture-screenshot` of each named camera (hero, wide, eye level, away from the
sun). Jen judges each PNG against the slop list and the camera's reference photo.
