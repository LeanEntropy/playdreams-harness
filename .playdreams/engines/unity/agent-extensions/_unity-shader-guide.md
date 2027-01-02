# Unity 6 shader guide (URP)

The Unity analog of `_godot-shader-specialist.md`. Harness projects target **URP** (Unity 6
default); nothing here applies to the built-in pipeline. Deeper: `unity-skills/scenario-unity-shaders`
and `unity-skills/scenario-unity-rendering-lighting` (vendored). Effects stay code-driven
(`_unity-vfx-effects.md`); `scenario-unity-vfx` is deliberately not vendored.

## Which tool for which job

- **Shader Graph** — the default for material/surface effects (dissolve, flash, outline, scroll,
  distortion). Visual, URP-correct by construction, SRP-Batcher-compatible. Author once, expose
  properties, drive them from C# via `MaterialPropertyBlock`.
- **Hand-written HLSL (`.shader`)** — only when Shader Graph can't express it (custom lighting
  models, multi-pass tricks, heavy procedural math you must optimize by hand). URP HLSL includes
  come from `Packages/com.unity.render-pipelines.universal/ShaderLibrary/`.
- **Full-screen effects** — URP **Renderer Features** (Unity 6: the Full Screen Pass Renderer
  Feature + a Shader Graph full-screen shader) — not OnRenderImage/Graphics.Blit (built-in-only).
- **VFX Graph is out of scope** for harness games (mobile support caveats — `_unity-vfx-effects.md`
  routes particle work to the standard Particle System).

## Driving shaders from gameplay (the juice hookup)

- `MaterialPropertyBlock` per renderer for per-instance values (flash amount, dissolve t) — NEVER
  `renderer.material.SetFloat` in gameplay (it clones the material per renderer = a batching break
  + a leak).
- Cache property IDs once: `static readonly int FlashId = Shader.PropertyToID("_Flash");`.
- Tween shader properties with the same easing vocabulary as everything else
  (`_easing-functions.md`); a shader flash on hit is a `t: 1 -> 0` over ~120ms with ease-out.

## Mobile budget rules

- Prefer per-vertex work over per-fragment where visually acceptable; fragment cost dominates on
  mobile (fill-rate).
- No full-screen transparent quads for tints — use the camera's post volume or a UI vignette
  sprite; overdraw is the killer.
- One texture sample where one will do; pack masks into channels (R = flash mask, G = dissolve
  noise, ...) instead of separate textures.
- Test on the actual min-spec device class; the editor GPU hides everything.

## Common recipes (map to `vfx-plan.json` entries)

| Effect | Approach |
|---|---|
| Hit flash | Shader Graph: lerp albedo → flash color by `_Flash`; drive via MaterialPropertyBlock tween |
| Dissolve (spawn/death) | noise texture + `_DissolveT` cutoff, edge glow band = `smoothstep` rim on the cutoff |
| Outline (selection) | 2D: SDF/expanded-sprite outline in Shader Graph; 3D: inverted-hull second material slot |
| Scrolling texture (conveyor, water) | UV offset by `_Time` in graph; keep speed a property |
| Screen shake tint / damage vignette | full-screen renderer feature with intensity property, driven by the same code tween as the shake |
| Ghost/afterimage | pooled sprite copies with a fading MaterialPropertyBlock alpha, not a shader trail |

## Verification

Shader work is VISUAL work — it goes through the same closed loop: `unity-validate` (0 console
errors; shader compile errors surface in the console) → `unity-playmode-smoke` → `unity-capture`
→ Jen verdict. A shader that only misbehaves on device is caught at the export gate's device pass —
note suspected device-specific risks in the story's dev notes.
