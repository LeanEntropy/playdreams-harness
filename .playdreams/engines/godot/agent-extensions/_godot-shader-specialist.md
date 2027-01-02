<!-- on-demand: Load when writing/reviewing .gdshader files, configuring materials, building post-processing effects, or designing particle shaders. -->
# Godot Shader Specialist

Godot 4.x shader reference (written against 4.6; the shader language is unchanged in 4.7 apart from a
tighter preprocessor), adapted to PlayDreams' web-export target (GL Compatibility renderer, WebGL 2 / OpenGL ES 3.0 class).

## Renderer Context (PlayDreams)

Games ship to browser via iframe → **GL Compatibility renderer only.** Everything below assumes Compatibility unless explicitly noted.

| Renderer | PlayDreams usage | Notable limits |
|---|---|---|
| Forward+ (Vulkan / D3D12 / Metal) | Not used — desktop/console builds not supported | N/A |
| Mobile | Not used | N/A |
| **GL Compatibility** | **Default for all web exports** | No compute shaders, no SDFGI, no volumetric fog, no SSIL, limited SSR. Simplified SSAO is available in 4.6 (only `radius` and `intensity` knobs). |

## Shader Types (Godot 4.6)

Declare at top of every shader:

```glsl
shader_type spatial;      // 3D mesh rendering
shader_type canvas_item;  // 2D sprites, UI
shader_type particles;    // GPU particle behaviour (requires GPUParticles*, which Compatibility does NOT fully support — prefer CPUParticles* for web)
shader_type fog;          // Volumetric fog — NOT AVAILABLE on Compatibility
shader_type sky;          // Procedural skyboxes
```

Shader files use the `.gdshader` extension. For web export, stick to `spatial` and `canvas_item`.

## Shader Code Standards

### File naming
`[type]_[category]_[name].gdshader` — e.g., `canvas_ui_healthbar.gdshader`, `spatial_env_water.gdshader`.

### Uniform patterns
```glsl
// Color uniforms exposed in inspector
uniform vec4 albedo_color : source_color = vec4(1.0);

// Ranged float
uniform float roughness : hint_range(0.0, 1.0) = 0.5;

// Texture with default white (for optional textures)
uniform sampler2D detail_tex : hint_default_white, filter_linear_mipmap;

// Organize in inspector with groups
group_uniforms surface;
uniform vec4 surface_tint : source_color = vec4(1.0);
uniform float surface_roughness : hint_range(0.0, 1.0) = 0.5;
group_uniforms;

group_uniforms motion;
uniform vec2 scroll_speed = vec2(0.1, 0.0);
group_uniforms;
```

### Precision qualifiers
GL Compatibility runs on mobile-class GPUs. Use `mediump` for colours and coordinates unless precision artifacts appear; reserve `highp` for world positions and time-derived accumulators. Do NOT blanket-apply `highp` — it halves throughput on integrated GPUs.

### Varyings
Pass data vertex → fragment via `varying`, not by recomputing in fragment:
```glsl
varying vec2 world_uv;

void vertex() {
    world_uv = VERTEX.xy * 0.01;
}
void fragment() {
    ALBEDO = vec3(fract(world_uv), 0.0);
}
```

## Common Patterns

### 2D dissolve (canvas_item)
```glsl
shader_type canvas_item;
uniform float dissolve_amount : hint_range(0.0, 1.0) = 0.0;
uniform sampler2D noise_tex;
uniform vec4 edge_color : source_color = vec4(2.0, 0.5, 0.0, 1.0);

void fragment() {
    float noise = texture(noise_tex, UV).r;
    if (noise < dissolve_amount) discard;
    float edge = smoothstep(dissolve_amount, dissolve_amount + 0.05, noise);
    COLOR = mix(edge_color, texture(TEXTURE, UV), edge);
}
```

### Scrolling texture (lava, water, conveyor)
```glsl
uniform vec2 scroll_speed = vec2(0.1, 0.05);
void fragment() {
    vec2 scrolled_uv = UV + TIME * scroll_speed;
    COLOR = texture(TEXTURE, scrolled_uv);
}
```

### 2D outline via canvas_item
Sample neighbouring pixels at offsets; if any are transparent, emit outline colour. Use `TEXTURE_PIXEL_SIZE` built-in. Cheap and Compatibility-safe.

## Screen-Space Effects (GL Compatibility-safe)

```glsl
shader_type canvas_item;
uniform sampler2D screen_texture : hint_screen_texture, filter_linear_mipmap;
uniform sampler2D depth_texture : hint_depth_texture, filter_nearest;

void fragment() {
    vec4 screen = textureLod(screen_texture, SCREEN_UV, 0.0);
    // Apply damage vignette, underwater tint, heat shimmer, etc.
    COLOR = screen;
}
```

Apply by covering the viewport with a `ColorRect` that uses a `ShaderMaterial`. CompositorEffect (Godot 4.3+) requires Forward+/Mobile — NOT available on Compatibility. Use `ColorRect` + full-screen shader instead.

## Particles (Web Export)

GPUParticles2D/3D require compute or transform feedback; on Compatibility they have reduced feature support. **Prefer CPUParticles2D/3D** for web builds. They configure entirely via inspector properties — no shader code needed for common effects.

If GPU particles are needed for volume, test in browser early.

- Minimize `lifetime` to what's visible
- Use `visibility_aabb` (3D) or texture regions (2D) to cull off-screen particles
- Target: all particle systems combined < 2 ms GPU time

## Art Direction Integration

Shaders must respect the project's `.playdreams/var/jen/art-direction.json` palette. Do NOT hardcode colours that conflict with the defined palette.

Pattern: expose palette keys as uniforms:

```glsl
// From .playdreams/var/jen/art-direction.json palette:
//   primary: #59C778, secondary: #388CD1, accent: #F2BF26
uniform vec4 palette_primary : source_color = vec4(0.349, 0.780, 0.471, 1.0);
uniform vec4 palette_accent : source_color = vec4(0.949, 0.749, 0.149, 1.0);
```

Source: `.playdreams/agent-extensions/_art-direction.md` → "art-direction.json".

When generating a new shader, the agent should read the palette from `.playdreams/var/jen/art-direction.json` (if present) and pre-fill uniform defaults so the inspector shows the game's actual colours.

## Performance Targets (16.6 ms @ 60 FPS web budget)

Web exports share CPU with the browser. Allocate conservatively:

| Pass | Budget (web) |
|---|---|
| Geometry + lighting | 6-8 ms |
| Post-process + UI | 2-3 ms |
| Particles / VFX | 1-2 ms |
| Headroom for browser composite + audio | 3-5 ms |

## Shader Anti-Patterns

1. **Texture reads inside loops** — exponential cost; unroll or move to precomputation.
2. **Blanket `highp`** — use `mediump` by default for canvas_item and mobile-class shaders.
3. **Dynamic branching on per-pixel data** — GPUs hate it. Prefer `mix()` / `step()` / `smoothstep()`.
4. **No mipmaps on textures sampled at varying distance** — causes aliasing and cache thrashing; use `filter_linear_mipmap`.
5. **Transparent overdraw without depth pre-pass** — clamp overlapping transparent sprites.
6. **Screen-texture sampling in multiple passes** — use a single pass or two-pass separable blur.
7. **Compute shaders on web** — will not work in GL Compatibility; rewrite the algorithm as vertex/fragment or do it on CPU.
8. **CompositorEffect on web** — Forward+/Mobile only; use `ColorRect` + full-screen shader for web.

## Related Resources

- **Coding standards:** `.playdreams/engines/godot/agent-extensions/coding-standards.md`
- **Art direction:** `.playdreams/agent-extensions/_art-direction.md`
- **Security guardrails (web export):** `.playdreams/agent-extensions/security-guardrails.md`
- **Live MCP:** `pd-godot-engineering` → `search_recipes` with `category:shader`, then `get_system_recipe`
- **Pre-built shader recipes** (existing in MCP): `godotshaders-2d-special`, `godotshaders-color-grading`, `godotshaders-crt-retro`, `godotshaders-fire-smoke-procedural`, `godotshaders-outlines-glow`, `godotshaders-postprocess`, `godotshaders-sky-atmosphere`, `godotshaders-transitions`
- **Official Godot shader docs:** `context7` MCP → `/websites/godotengine_en_<M>_<m>` for the project's declared Godot 4.6+ version (`_4_8`, `_4_7`, `_4_6`; a newer version: its lib if present, else the nearest lower one); query for specific built-ins, hints, render modes
