# Unity 6 performance patterns (mobile-first)

The Unity analog of `_godot-performance-patterns.md`. Read before optimizing; profile before both
(`_unity-mcp-workflow.md` — run the game in play mode via the MCP and read the Profiler, never guess
a suspect). Perf honesty rules from the dispatch wrapper apply: evidence, not named suspects; never
"pass" a budget by lowering a design constant. Deeper: `unity-skills/scenario-unity-performance` and
`unity-skills/scenario-unity-mobile` (vendored; the rules here win where they differ).

## Allocation & GC (the #1 mobile hitch source)

- **Zero allocations in per-frame code.** `Update`/`LateUpdate`/`FixedUpdate` must not `new`,
  concatenate strings, box value types, or LINQ. The GC (incremental or not) still causes spikes.
- Cache component lookups in `Awake`/`Start` — never `GetComponent` per frame; never
  `Camera.main` per frame (it's a tag search pre-2020; still a lookup after).
- Reuse collections: preallocate `List<T>`/arrays, `Clear()` instead of re-`new`; use the
  non-allocating physics APIs (`Physics.RaycastNonAlloc`, `OverlapSphereNonAlloc`) with cached
  buffers.
- Strings: `StringBuilder` for composition; cache formatted UI strings and only re-format on value
  change (a score label re-formatted every frame is a classic hidden allocator).
- Avoid closures/lambdas in hot paths (they allocate); beware `foreach` over interfaces (boxing).
- Coroutines: cache `WaitForSeconds` instances; each `new WaitForSeconds` allocates.

## Object pooling

- Pool every repeatedly spawned entity (bullets, popups, particles, floaters):
  `UnityEngine.Pool.ObjectPool<T>` is built in — use it before writing a custom pool.
- `Instantiate`/`Destroy` in gameplay is a design smell; pre-warm pools at load/scene start.
- Pooled objects reset state in `OnGet`/`OnRelease` — a stale-state bug from pooling is worse than
  the hitch it fixed; add a reset method and test it.

## Rendering / draw calls

- **SRP Batcher on (URP default)** — keep materials shader-compatible with it; verify in the Frame
  Debugger.
- Atlas sprites (Sprite Atlas asset) so 2D batches don't break per-texture; keep UI and gameplay
  sprites in separate atlases (different rebuild cadence).
- Minimize realtime lights/shadows on mobile; bake what doesn't move. One realtime shadowed light
  is a budget item, not a default.
- Overdraw kills mobile GPUs: full-screen transparent panels, stacked backgrounds, and large soft
  particles are the usual suspects (Overdraw view / RenderDoc).
- Static-flag non-moving geometry (static batching); GPU instancing for repeated meshes.

## UI (UGUI and UI Toolkit)

- **UGUI:** a Canvas rebuilds as a unit — split static HUD and frequently-changing elements into
  separate canvases. Never animate a property that dirties a whole canvas per frame. Disable
  `Raycast Target` on every non-interactive graphic. Avoid `LayoutGroup`s in hot paths (each dirty
  triggers a full layout pass); position explicitly where possible.
- **UI Toolkit:** when the decision matrix (`_unity-ui.md`) picks it, avoid per-frame style writes
  (each dirties layout); batch class toggles; use USS transitions over per-frame C# animation of
  style properties.

## Physics

- Fixed timestep is a budget: keep `Fixed Timestep` at 0.02 (50Hz) or lower frequency for casual
  games; never let physics run faster than needed.
- Layer collision matrix: disable every pair that can't interact (the default all-vs-all matrix is
  pure waste).
- No mesh colliders on moving bodies (mobile); use primitives/compound colliders.
- `Rigidbody` sleeping is free perf — don't keep bodies awake with per-frame forces.

## Load time & memory

- Addressables (or at minimum `Resources`-free architecture) for anything big; `Resources/` loads
  everything into the build and defeats stripping.
- Texture import: mobile-appropriate max sizes + ASTC compression; audio: `Compressed In Memory`
  or streaming for music, `Decompress On Load` only for short SFX.
- Scene loads: additive + async (`SceneManager.LoadSceneAsync`) with a loading screen; never block
  the main thread.

## Profiling workflow (via the Unity MCP)

1. Reproduce in play mode (`unity-mcp-workflow`: enter play mode, drive the scenario).
2. Profiler: CPU (script vs render vs physics), Memory (GC alloc column — sort by it), Frame
   Debugger for batching breaks.
3. Fix the top item only; re-profile; record before/after numbers in the story/dev notes (the
   review dispatch rejects perf claims without evidence).

Budgets and the advisory perf gate land with B2 (see `engines/PARITY.md`) — until then, treat
60fps mid-tier mobile / zero per-frame GC alloc as the working default.
