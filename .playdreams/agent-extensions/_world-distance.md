# Distance, atmosphere and LOD troubleshooting for 3D worlds (any engine)

Optional troubleshooting for `world-taste`, opened when a capture shows one of the symptoms below.
Each entry is a **mechanism to inspect**, not a universal rule; the numbers are one project's
example values (three.js, a mid-range laptop GPU), never defaults. Re-check engine-specific advice
against the engine version in use.

| Symptom in a capture | Mechanism to inspect first |
|---|---|
| Distant forest white, dotted or "stippled" | screen-door dither on fades beyond the near band; far crowns lit or fogged differently from the terrain behind them |
| A khaki or grey fog wall with a hard or sawtooth top | fog colour not matching the sky in that view direction; a fog curve that saturates too early |
| Trees "suddenly change look" while moving | LOD or impostor **swaps** instead of layered transitions; fades keyed to time or screen size instead of camera distance |
| Tree cards that spin as the camera orbits | camera-facing billboards used at mid distance |
| Bare, dark, flat slopes at mid distance | the ground texture beyond the grass/scatter ring not reading as the same material |
| Calm water that reads as a mirror | ripple and broken highlights removed with the wind; normals not faded with distance |
| Streaky or noisy distant water | full-strength normal detail at distance (aliasing) |

## Mechanisms

- **One shared atmosphere.** Every material, the water **and the sky** take the same fog/haze
  term, and its colour is the sky colour in that view direction. Test: a distant tree must never
  be brighter than the ridge behind it.
- **Fog curve.** Height fog with an exponential (not squared) falloff keeps mid-distance detail.
  An exp² curve saturates fast: in three.js `FogExp2` with density 0.011 is ~99 % fog at 200 m.
- **Fades keyed to camera distance** and finished quickly (one project: under 0.5 s), so a
  transition is never seen mid-way at rest.
- **No screen-door dither in the far band.** Beyond the near band (one project: 60 m) use
  alpha-to-coverage crossfades (needs MSAA) or a layered transition instead.
- **Layer, don't swap:** near LOD meshes -> impostors -> an always-present low "blanket" for the
  far forest, so nothing appears or disappears at a threshold. Distant cards are lit like the
  meshes they stand for (not unlit/basic materials) and never rotate with the camera.
- **Ground and scatter rings.** Scatter (grass, small plants) placed by a world-anchored hash so
  nothing swims as the camera moves; blade colour taken from the terrain colour at the root;
  density reduced by shrinking and thinning, never by an alpha pop; beyond the ring the ground
  texture itself must read as grass. Budget it (one project: ~3 ms GPU on a mid-range card).
- **Water:** calm is not a mirror. Keep small ripples and broken glitter at low wind; fade normals
  with distance; match the horizon colour to the fog.
- **Shader warm-up.** A material variant first seen in play compiles on the spot (a hitch). Prewarm
  every variant (shadow, reflection, impostor) before play or measurement.
- **Far plane and depth precision.** A world of kilometres needs a reversed or logarithmic depth
  buffer, or a separate far pass, before it needs a shorter view distance.

## Slop-list additions (judge captures with these too)

A white stippled forest; a khaki fog wall with a sawtooth top; spinning tree cards; bare dark-green
slopes; plants strung evenly at one oversized scale; streaky distant water normals; a "calm"
mirror lake.

## Checking

Judge the fix on **seeded random views**, not on the bookmark that showed the problem
(`_postcard-sampler.md`: its stipple and flat-tile flags catch the first and fourth symptoms
without a model). Engine notes: three.js r187 specifics (reversed depth, `compileAsync`,
`BatchedMesh` culling, alpha-to-coverage) are in
`engines/web/agent-extensions/_threejs-engineering.md`.
