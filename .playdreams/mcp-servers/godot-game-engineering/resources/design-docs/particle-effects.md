# Particle Effects Guide for Godot 4.6 / 4.7

This is the master reference for implementing particle effects on PlayDreams. It covers the GODOT-VFX-LIBRARY, CC0 Particle Pack textures, the VFX manager singletons, web export compatibility, and integration patterns.

---

## Quick Decision Guide

| Effect Goal | Use This | CC0 Texture | Recipe ID |
|---|---|---|---|
| Blood / gore splatter | `blood_splash.tscn` | `spark_01.png` or none | particle-combat |
| Combat impact / hit sparks | `combat_particle.tscn` | `spark_01` through `spark_07` | particle-combat |
| Combo shockwave ring | `combo_ring.tscn` | `circle_01.png` | particle-combat |
| Enemy death explosion | `energy_burst.tscn` + `shield_break.tscn` | `flare_01.png` | particle-combat |
| Healing sparkles | `heal_particles.tscn` | `star_01` through `star_09` | particle-magic |
| Ice freeze impact | `ice_frost.tscn` | `star_05.png` or `light_03.png` | particle-magic |
| Lightning strike | `lightning_chain.tscn` | `spark_03.png` | particle-magic |
| Magic aura (orbit ring) | `magic_aura.tscn` | `twirl_01.png` or `magic_01` | particle-magic |
| Poison cloud hazard | `poison_cloud.tscn` | `smoke_01.png` (modulate green) | particle-magic |
| Summon circle | `summon_circle.tscn` | `symbol_01.png` | particle-magic |
| Fireball projectile trail | `fireball_trail.tscn` | `fire_01.png` or `flame_01` | particle-environment |
| Campfire ambient smoke | `campfire_smoke.tscn` | `smoke_04.png` | particle-environment |
| Candle flame flicker | `candle_flame.tscn` | `fire_01.png` or `flame_03` | particle-environment |
| Torch fire (with texture) | `torch_fire.tscn` | `flame_01` through `flame_06` | particle-environment |
| Ash drift (post-fire) | `ash_particles.tscn` | `dirt_01.png` | particle-environment |
| Falling autumn leaves | `falling_leaves.tscn` | none (uses leaf.png from library) | particle-environment |
| Firefly swarm | `fireflies.tscn` | `light_01.png` | particle-environment |
| Portal vortex swirl | `portal_vortex.tscn` | `twirl_02.png` | particle-environment |
| Machine sparks (textured) | `sparks.tscn` | `spark_04.png` (uses spark_particle2.png) | particle-environment |
| Steam vent | `steam.tscn` | `smoke_08.png` | particle-environment |
| Waterfall mist | `waterfall_mist.tscn` | `smoke_02.png` | particle-environment |
| Player dash trail | `dash_trail.tscn` | `trace_01` through `trace_07` | particle-movement |
| Jump ground dust | `jump_dust.tscn` | `dirt_02.png` or `smoke_10.png` | particle-movement |
| Landing dust cloud | `dust_cloud.tscn` | `dirt_03.png` | particle-movement |
| Wall slide sparks | `wall_slide_spark.tscn` | `scratch_01.png` | particle-movement |
| Rain | `rain_drops.tscn` | `trace_05.png` (streak shape) | particle-weather |
| Snow | `snow_flakes.tscn` | `star_01.png` or `circle_01.png` | particle-weather |

---

## Critical: Web Export Compatibility

### The alpha=0 Bug

GPUParticles2D can fail silently on web export (WebGL2). Particles render as invisible or as a solid black rectangle. The GODOT-VFX-LIBRARY has **one GPUParticles2D effect**: `magic_aura.tscn` (444 particles in a ring). All 30 other effects use CPUParticles2D.

**Detection:** The bug appears when a GPUParticles2D node renders on web but `process_material.emission_shape` is set to an incompatible value, or the ParticleProcessMaterial is not fully initialized before first render.

### The Fix

```gdscript
# In your game's main scene _ready() or a global autoload:
func _ready() -> void:
    if OS.has_feature("web"):
        _replace_gpu_particles_for_web()

func _replace_gpu_particles_for_web() -> void:
    # Find all GPUParticles2D in the scene tree and disable or replace them
    for node in get_tree().get_nodes_in_group("gpu_particles"):
        if node is GPUParticles2D:
            node.amount = 0  # Stops rendering without removing the node
            # Or: replace with CPUParticles2D equivalent

# For magic_aura.tscn specifically:
func apply_magic_aura_web_safe(parent: Node, position: Vector2) -> CPUParticles2D:
    var particles := CPUParticles2D.new()
    parent.add_child(particles)
    particles.global_position = position
    particles.amount = 60               # Reduced from 444 (CPU budget)
    particles.lifetime = 2.0
    particles.emission_shape = CPUParticles2D.EMISSION_SHAPE_RING
    particles.emission_ring_radius = 60.0
    particles.emission_ring_inner_radius = 53.0
    particles.tangential_accel_min = 20.0
    particles.tangential_accel_max = 35.0
    particles.radial_accel_min = -17.0
    particles.radial_accel_max = -13.0
    particles.scale_amount_min = 3.0
    particles.scale_amount_max = 5.0
    var material := CanvasItemMaterial.new()
    material.blend_mode = CanvasItemMaterial.BLEND_MODE_ADD
    particles.material = material
    return particles
```

### CPUParticles2D Preference for PlayDreams

All new particle effects should use **CPUParticles2D** unless GPUParticles2D is explicitly required for particle count reasons (>500 particles). CPUParticles2D:
- Works on all web export targets without modification
- Has identical API to GPUParticles2D for 2D effects
- Supports the same emission shapes, color ramps, and curves
- Performs well for counts up to ~300 particles on mobile

---

## Available Effect Library

All effects from GODOT-VFX-LIBRARY. Located in `addons/vfx_library/effects/`. Auto-registered via the `VFX` and `EnvVFX` autoload singletons (see VFX Manager section).

### Combat Effects (one-shot, manual cleanup)

| Effect | File | Duration | Manager Call |
|---|---|---|---|
| Blood splash | `blood_splash.tscn` | ~1.0s | `VFX.spawn_blood_splash(pos)` |
| Combat particle burst | `combat_particle.tscn` | ~0.6s | `VFX.spawn_particles(pos, color, count)` |
| Combo shockwave ring | `combo_ring.tscn` | ~0.6s | `VFX.spawn_combo_ring(pos)` |
| Energy burst (magic) | `energy_burst.tscn` | ~0.8s | `VFX.spawn_energy_burst(pos, color)` |
| Heal sparkles | `heal_particles.tscn` | ~2.0s | `VFX.spawn_heal_effect(pos)` |
| Ice frost burst | `ice_frost.tscn` | ~1.0s | `EnvVFX.spawn_ice_frost(pos)` |
| Jump ground dust | `jump_dust.tscn` | ~0.5s | `VFX.spawn_jump_dust(pos)` |
| Landing dust cloud | `dust_cloud.tscn` | ~1.5s | `EnvVFX.create_dust_cloud(pos, size, parent)` |
| Lightning 6-beam star | `lightning_chain.tscn` | ~0.4s | `EnvVFX.spawn_lightning_chain(pos)` |
| Shield break fragments | `shield_break.tscn` | ~0.8s | `VFX.spawn_shield_break(pos)` |
| Spark burst (textured) | `sparks.tscn` | ~0.5s | `VFX.spawn_sparks(pos)` |
| Water splash | `water_splash.tscn` | ~0.8s | `EnvVFX.spawn_water_splash(pos)` |
| Wood debris | `wood_debris.tscn` | ~2.0s | `EnvVFX.spawn_wood_debris(pos)` |

### Continuous / Attached Effects (returns node, manual .emitting control)

| Effect | File | Texture Needed | Manager Call |
|---|---|---|---|
| Ash drift area | `ash_particles.tscn` | None | `EnvVFX.create_ash_particles(parent, area_size)` |
| Campfire smoke column | `campfire_smoke.tscn` | None | `EnvVFX.create_campfire_smoke(parent, offset)` |
| Candle flame flicker | `candle_flame.tscn` | None | `EnvVFX.create_candle_flame(parent, offset)` |
| Dash afterimage trail | `dash_trail.tscn` | None | `VFX.create_dash_trail(parent, offset)` |
| Falling leaves area | `falling_leaves.tscn` | `leaf.png` | `EnvVFX.create_falling_leaves(parent, width)` |
| Fireball projectile trail | `fireball_trail.tscn` | None | `EnvVFX.create_fireball_trail(parent, offset)` |
| Firefly swarm area | `fireflies.tscn` | `firefly.png` | `EnvVFX.create_fireflies(parent, area_size)` |
| Magic aura ring | `magic_aura.tscn` | None (GPU) | `EnvVFX.create_magic_aura(parent, color, radius)` |
| Poison cloud hazard | `poison_cloud.tscn` | None | `EnvVFX.create_poison_cloud(pos, size, parent)` |
| Portal vortex swirl | `portal_vortex.tscn` | None | `EnvVFX.create_portal(parent, offset)` |
| Rain area | `rain_drops.tscn` | None | `EnvVFX.create_rain(parent, area_width)` |
| Snow area | `snow_flakes.tscn` | None | `EnvVFX.create_snow(parent, area_width)` |
| Steam vent | `steam.tscn` | None | `EnvVFX.create_steam(parent, offset)` |
| Summon circle | `summon_circle.tscn` | None | `EnvVFX.create_summon_circle(parent, offset)` |
| Torch fire (textured) | `torch_fire.tscn` | `fire_particle.png` | `EnvVFX.create_torch_fire(parent, offset)` |
| Wall slide sparks | `wall_slide_spark.tscn` | None | `VFX.create_wall_slide_spark(parent, offset)` |
| Waterfall mist | `waterfall_mist.tscn` | None | `EnvVFX.create_waterfall_mist(parent, offset)` |

---

## CC0 Particle Pack Reference

**80 textures, all 512x512 PNG, CC0 license.**
CC0 Assets Library load path: `res://addons/kenney_particle_pack/[filename]`
(After importing the pack into your project as an addon.)

### circles (5 textures)
`circle_01.png` through `circle_05.png`
- Soft-edged circular blobs. Use for: magic orbs, plasma balls, bubble effects, healing aura.
- `circle_01`: clean round soft blob - best default magic/heal particle
- `circle_05`: sharpest edge - use for plasma/energy

### dirt (3 textures)
`dirt_01.png` through `dirt_03.png`
- Irregular splatter shapes. Use for: ground impacts, crumbling walls, debris.
- Replace the default square particles in `dust_cloud.tscn` and `jump_dust.tscn` for a more organic look.

### fire / flame (8 textures)
`fire_01.png`, `fire_02.png`, `flame_01.png` through `flame_06.png`
- Teardrop and tongue flame shapes. Use with `candle_flame.tscn`, `torch_fire.tscn`, `fireball_trail.tscn`.
- `flame_01` through `flame_03`: upward tapering shapes - best for candle/torch
- `flame_04` through `flame_06`: wider base shapes - best for campfire
- `fire_01`, `fire_02`: rounder fire blobs - best for fireball trail

### flare (1 texture)
`flare_01.png`
- 4-pointed lens flare. Use for: muzzle flash, explosion center, magic impact. Set blend_mode=ADD.

### light (3 textures)
`light_01.png` through `light_03.png`
- Soft glow blobs. Use for: ambient light particles, magic sparkle, heal aura.
- Set blend_mode=ADD for additive glow effect.
- `light_02`: small tight glow - good for spark/electricity
- `light_03`: large diffuse glow - good for area magic

### magic (5 textures)
`magic_01.png` through `magic_05.png`
- Star-like and crystal shapes. Use for: spell effects, enchantment sparkle, summon effects.
- `magic_01`: 6-pointed rune star - use for summon/ritual circles
- `magic_03`: curved wisp shape - use for arcane projectile trails
- `magic_05`: complex multi-point star - use for rare/legendary effects

### muzzle (5 textures)
`muzzle_01.png` through `muzzle_05.png`
- Directional gun flash shapes. Use for: gunshot flash, energy beam muzzle, cannon burst.
- Apply as a one-shot Sprite2D (not particles) for most authentic muzzle flash.
- If used as particles: `explosiveness = 1.0`, `lifetime = 0.05`, `amount = 1`.

### scorch (3 textures)
`scorch_01.png` through `scorch_03.png`
- Charred ground mark shapes. Use for: explosion decal, burn mark, laser impact ground.
- Use as a static Sprite2D decal rather than particles for persistent ground marks.

### scratch (1 texture)
`scratch_01.png`
- Clawing scratch mark lines. Use for: claw attack impact, sharp weapon hit.

### slash (4 textures)
`slash_01.png` through `slash_04.png`
- Crescent and arc slash shapes. Use for: sword attack arc, blade combo effect, critical hit.
- `slash_01`: simple arc - basic sword slash
- `slash_04`: complex multi-arc - combo finisher
- Use as `one_shot=true`, `explosiveness=1.0`, `amount=2-4`.

### smoke (10 textures)
`smoke_01.png` through `smoke_10.png`
- Puffy cloud shapes. The most versatile category.
- Replace default square particles in `campfire_smoke.tscn` and `dust_cloud.tscn`.
- `smoke_01`, `smoke_02`: tight round puff - campfire / steam
- `smoke_04`, `smoke_05`: medium irregular puff - dust cloud / explosion
- `smoke_08`, `smoke_09`: large irregular blob - thick fog / big explosion
- `smoke_10`: wispy irregular - ash drift / poison cloud

**Color variants via modulate:**
```gdscript
particles.modulate = Color(0.2, 0.8, 0.2, 1.0)  # Green poison smoke
particles.modulate = Color(0.4, 0.4, 0.4, 1.0)  # Dark grey ash
particles.modulate = Color(0.9, 0.5, 0.1, 1.0)  # Warm orange smoke
```

### spark (7 textures)
`spark_01.png` through `spark_07.png`
- Star, streak, and cross spark shapes. Use for: impact sparks, electric discharge, machinery.
- `spark_01`, `spark_02`: 4-pointed star - standard impact spark
- `spark_04`, `spark_05`: elongated streak - electric arc / lightning
- `spark_07`: cross/plus shape - arcade-style impact

### star (9 textures)
`star_01.png` through `star_09.png`
- Star and sparkle shapes. Use for: magic twinkle, score popups, celebration effects.
- `star_01` through `star_04`: small to large 4-6 point stars - magic sparkle / collectibles
- `star_05`, `star_06`: starburst with halo - healing / holy effects
- `star_07` through `star_09`: decorative complex stars - celebration / level up

### symbol (2 textures)
`symbol_01.png`, `symbol_02.png`
- Rune-like symbol shapes. Use for: magical symbols, curse effect, runic spell.

### trace (7 textures)
`trace_01.png` through `trace_07.png`
- Teardrop, streak, and comet shapes. Use for: projectile trails, dash afterimage, motion blur.
- `trace_01`, `trace_02`: soft teardrop - projectile trail / ghost trail
- `trace_04`, `trace_05`: elongated comet streak - fast projectile / laser trail
- `trace_06`, `trace_07`: wider tail shapes - magic projectile trails

### twirl (3 textures)
`twirl_01.png` through `twirl_03.png`
- Spiral and vortex shapes. Use for: wind effect, portal swirl, water whirlpool, celebration.
- `twirl_01`: tight spiral - wind / vortex
- `twirl_03`: loose swirl - magical transformation / level-up celebration

### window (4 textures)
`window_01.png` through `window_04.png`
- Shard and fragment shapes. Use for: glass break, ice shard, crystal destruction, shield break.
- Replace the default square particles in `shield_break.tscn` and `ice_frost.tscn`.
- `window_01`, `window_02`: fine shards - glass / ice
- `window_03`, `window_04`: larger irregular fragments - stone / rock breaking

---

## VFX Manager System

The VFX Library registers two autoload singletons. Add the plugin from Project Settings > Plugins or manually add to autoloads:
- `VFX` = `addons/vfx_library/vfx.gd` (combat, UI, movement effects)
- `EnvVFX` = `addons/vfx_library/env_vfx.gd` (environment, spell, weather effects)

### VFX Singleton (vfx.gd)
Handles: blood, combat particles, combo ring, dash trail, energy burst, heal, jump dust, shield break, sparks, wall slide.

```gdscript
# One-shot effects auto-cleanup after their duration
VFX.spawn_blood_splash(global_position)
VFX.spawn_particles(global_position, Color.RED, 15)    # Color modulates gradient
VFX.spawn_combo_ring(global_position)
VFX.spawn_energy_burst(global_position, Color.CYAN)
VFX.spawn_heal_effect(global_position)
VFX.spawn_jump_dust(global_position)
VFX.spawn_shield_break(global_position)

# Continuous effects return the node - you control emitting
var trail: CPUParticles2D = VFX.create_dash_trail(self, Vector2(0, 0))
trail.emitting = true   # Start trail when dash begins
trail.emitting = false  # Stop when dash ends (particles fade naturally)
```

### EnvVFX Singleton (env_vfx.gd)
Handles: ash, campfire smoke, candle flame, dust cloud, falling leaves, fireball trail, fireflies, ice frost, lightning chain, magic aura, poison cloud, portal, rain, snow, sparks, steam, summon circle, torch fire, wall slide spark, water splash, waterfall mist, wood debris.

```gdscript
# Area effects - size parameter controls coverage
EnvVFX.create_ash_particles(level_node, Vector2(200, 100))
EnvVFX.create_falling_leaves(tree_node, 300)      # 300px wide leaf area
EnvVFX.create_fireflies(forest_node, Vector2(400, 200))
EnvVFX.create_rain(level_node, 800)               # 800px wide rain area
EnvVFX.create_snow(level_node, 800)

# Attached effects - offset from parent node
var flame: CPUParticles2D = EnvVFX.create_torch_fire(torch_sprite, Vector2(0, -16))
var fireball_trail: CPUParticles2D = EnvVFX.create_fireball_trail(fireball, Vector2(-10, 0))
var portal_node = EnvVFX.create_portal(portal_sprite, Vector2.ZERO)

# One-shot spell effects
EnvVFX.spawn_ice_frost(global_position)
EnvVFX.spawn_lightning_chain(global_position)
EnvVFX.create_dust_cloud(global_position, 1.0, level_node)  # size 1.0 = default
EnvVFX.spawn_water_splash(global_position)
EnvVFX.spawn_wood_debris(global_position)
```

### When to Use the Manager vs. Spawn Directly

**Use the manager when:**
- The effect matches a preset exactly (blood splash, heal, lightning chain)
- You want auto-cleanup (manager handles queue_free via timer)
- You need an area effect (manager sets emission_rect_extents for you)
- You want the effect attached to a parent node (manager reparents correctly)

**Spawn directly when:**
- You need to customize particle colors, counts, or gradients at runtime
- You need more than one of the same effect type simultaneously with different settings
- You want to control the exact moment a continuous effect stops emitting

```gdscript
# Direct spawn example: custom color combat particles
func spawn_elemental_impact(pos: Vector2, element: String) -> void:
    var scene := preload(\"res://addons/vfx_library/effects/combat_particle.tscn\")
    var particles: CPUParticles2D = scene.instantiate()
    get_tree().root.add_child(particles)
    particles.global_position = pos
    particles.emitting = true

    # Recolor gradient for element type
    var grad := Gradient.new()
    match element:
        \"fire\":
            grad.set_color(0, Color(1.0, 0.8, 0.0, 1.0))
            grad.set_color(1, Color(0.8, 0.2, 0.0, 0.0))
        \"ice\":
            grad.set_color(0, Color(0.7, 0.9, 1.0, 1.0))
            grad.set_color(1, Color(0.3, 0.5, 0.9, 0.0))
        \"poison\":
            grad.set_color(0, Color(0.2, 1.0, 0.2, 1.0))
            grad.set_color(1, Color(0.1, 0.5, 0.1, 0.0))
    particles.color_ramp = grad

    # Auto-cleanup
    get_tree().create_timer(1.0).timeout.connect(particles.queue_free)
```

### Token-Based Freeze Frame System

The VFX singleton includes a freeze_frame method for hit-stop:

```gdscript
# Freeze the game for 0.1 real seconds on a heavy hit
VFX.freeze_frame(0.1)

# Implementation uses Engine.time_scale and a real-time timer:
func freeze_frame(duration: float) -> void:
    Engine.time_scale = 0.0
    var timer := get_tree().create_timer(duration, true)  # process_always = true
    timer.timeout.connect(func(): Engine.time_scale = 1.0)
```

Note: During `Engine.time_scale = 0`, all Tweens and AnimationPlayers pause. Post-process shader animations using the manual `time` uniform (shake_intensity.gdshader, enemy.gdshader) also stop. This is intentional - the freeze frame should affect all animation.

---

## Performance Guide

### CPUParticles2D vs GPUParticles2D

| Property | CPUParticles2D | GPUParticles2D |
|---|---|---|
| Web export | Always works | Requires fix or fallback |
| Particle budget (desktop) | ~300 comfortable | ~5000+ comfortable |
| Particle budget (mobile) | ~100 comfortable | ~500 comfortable |
| Emission shapes | Full support | Full support |
| Custom color ramps | Yes (Gradient) | Yes (GradientTexture1D) |
| Sub-emitters | No | Yes |
| Trail rendering | No | Yes |

**PlayDreams recommendation:** Use CPUParticles2D for all effects. Only consider GPUParticles2D when a single effect genuinely needs >300 particles and only targets desktop.

### Particle Count Budgets

A rough budget for simultaneous particle counts per platform:

| Platform | Total Particles | Max per Effect | Notes |
|---|---|---|---|
| Desktop browser | ~600 | ~150 | WebGL has overhead per draw call |
| Mobile browser | ~200 | ~50 | Aggressive budget needed |
| Native desktop | ~3000 | ~500 | CPUParticles2D is CPU-bound |

Real-time gameplay should stay under 50% of budget at all times to leave headroom for spikes.

### Object Pooling for Frequent Effects

For effects spawned on every hit or every frame (combat particles, jump dust), object pooling avoids garbage collection pressure:

```gdscript
# Simple pool for combat particles
class_name ParticlePool
extends Node

const POOL_SIZE := 10
var _pool: Array[CPUParticles2D] = []
var _scene: PackedScene

func _ready() -> void:
    _scene = preload(\"res://addons/vfx_library/effects/combat_particle.tscn\")
    for i in POOL_SIZE:
        var p: CPUParticles2D = _scene.instantiate()
        p.emitting = false
        add_child(p)
        _pool.append(p)

func get_particle() -> CPUParticles2D:
    for p in _pool:
        if not p.emitting:
            return p
    # Pool exhausted: create a temporary one (will be slow)
    push_warning(\"ParticlePool exhausted - consider increasing POOL_SIZE\")
    var p: CPUParticles2D = _scene.instantiate()
    add_child(p)
    return p

func spawn_at(pos: Vector2, color: Color = Color.WHITE) -> void:
    var p := get_particle()
    p.global_position = pos
    p.modulate = color
    p.restart()
    p.emitting = true
```

---

## Color Variants

The easiest way to recolor particle effects is the `modulate` property on the CPUParticles2D node. This multiplies all particle colors:

```gdscript
# Black smoke (campfire_smoke with dark modulate)
smoke_particles.modulate = Color(0.15, 0.15, 0.15, 1.0)

# Green poison smoke
poison_particles.modulate = Color(0.2, 0.9, 0.2, 1.0)

# Blue ice sparks (combat_particle as ice effect)
ice_particles.modulate = Color(0.4, 0.7, 1.0, 1.0)

# Gold celebration (combo_ring recolored)
gold_ring.modulate = Color(1.0, 0.85, 0.1, 1.0)
```

**Important limitation:** modulate multiplies the existing color_ramp. If the original gradient has a dark or zero-alpha color, modulate cannot brighten it. For full color control, replace the color_ramp Gradient.

```gdscript
# Full color_ramp replacement for poison combat particles
func make_poison_combat_particles(particles: CPUParticles2D) -> void:
    var grad := Gradient.new()
    grad.offsets = PackedFloat32Array([0.0, 0.5, 1.0])
    grad.colors = PackedColorArray([
        Color(0.1, 1.0, 0.1, 1.0),   # Bright green at birth
        Color(0.0, 0.7, 0.0, 0.7),   # Medium green midlife
        Color(0.0, 0.3, 0.0, 0.0),   # Dark green at death
    ])
    particles.color_ramp = grad
```

---

## Additive Blending

Many GODOT-VFX-LIBRARY effects use `CanvasItemMaterial.blend_mode = 1` (BLEND_MODE_ADD). This makes particles brighter than the background instead of occluding it, creating glow effects.

```gdscript
# Apply additive blending to any CPUParticles2D
func set_additive_blend(particles: CPUParticles2D) -> void:
    var material := CanvasItemMaterial.new()
    material.blend_mode = CanvasItemMaterial.BLEND_MODE_ADD
    particles.material = material

# Remove additive blending
func set_normal_blend(particles: CPUParticles2D) -> void:
    particles.material = null  # Defaults to normal blend
```

**Warning:** Additive blending is invisible on white or very bright backgrounds. On a white background, additive particles add RGB but the result is clamped to (1,1,1) = white = invisible. Only use additive blend for:
- Dark gameplay backgrounds
- Night/cave scenes
- Transparent overlays where the background shows through

For particle effects on light-colored backgrounds (UI, bright levels), use normal blend with carefully crafted gradients that have solid alpha at birth.

---

## Integration Patterns

### Signal-Driven Effects: Spawn on Hit, Death, Landing

```gdscript
# In your enemy script:
signal hit(damage: int, position: Vector2)
signal died(position: Vector2)

func take_damage(amount: int) -> void:
    hp -= amount
    hit.emit(amount, global_position)
    if hp <= 0:
        died.emit(global_position)
        queue_free()

# In a VFX coordinator (or the enemy itself):
func _ready() -> void:
    enemy.hit.connect(_on_enemy_hit)
    enemy.died.connect(_on_enemy_died)

func _on_enemy_hit(damage: int, pos: Vector2) -> void:
    VFX.spawn_particles(pos, Color.WHITE, 10)
    # Scale effect to damage amount
    if damage >= 20:
        VFX.spawn_energy_burst(pos, Color(1.0, 0.5, 0.0))

func _on_enemy_died(pos: Vector2) -> void:
    VFX.spawn_blood_splash(pos)
    VFX.spawn_energy_burst(pos, Color.ORANGE_RED)
    EnvVFX.create_dust_cloud(pos, 1.5, get_parent())
```

### Attaching Effects to Moving Objects

```gdscript
# Fireball with trail attached
class_name Fireball
extends Area2D

var trail: CPUParticles2D

func _ready() -> void:
    # Trail is a child - it moves with the fireball
    trail = EnvVFX.create_fireball_trail(self, Vector2.ZERO)
    trail.emitting = true

func on_hit(pos: Vector2) -> void:
    # Detach trail before freeing the fireball
    # so trail particles finish their lifetime naturally
    trail.emitting = false
    trail.reparent(get_parent())  # Move trail to scene root
    get_tree().create_timer(1.0).timeout.connect(trail.queue_free)

    # Spawn impact explosion
    VFX.spawn_energy_burst(pos, Color(1.0, 0.5, 0.0))
    queue_free()
```

### One-Shot vs Continuous Effects

**One-shot** (set `one_shot = true`, `explosiveness = 1.0`):
- Effect fires all particles at once
- Node auto-cleans up after `lifetime` seconds (or use a timer)
- Use for: impacts, deaths, ability activations

```gdscript
# Typical one-shot spawn and cleanup
func spawn_one_shot(scene: PackedScene, pos: Vector2, lifetime: float) -> void:
    var node: CPUParticles2D = scene.instantiate()
    get_tree().root.add_child(node)
    node.global_position = pos
    node.emitting = true
    get_tree().create_timer(lifetime + node.lifetime).timeout.connect(node.queue_free)
```

**Continuous** (no `one_shot`, `emitting = true`):
- Particles emit continuously while `emitting = true`
- Stop by setting `emitting = false` - existing particles finish their lifetime
- Use for: ambient effects, attached trails, hazards

```gdscript
# Continuous effect lifecycle
var smoke_node: CPUParticles2D

func start_smoke(parent: Node, offset: Vector2) -> void:
    smoke_node = EnvVFX.create_campfire_smoke(parent, offset)
    smoke_node.emitting = true

func stop_smoke() -> void:
    if smoke_node and is_instance_valid(smoke_node):
        smoke_node.emitting = false
        # Particles continue until their lifetime expires
        get_tree().create_timer(smoke_node.lifetime + 0.5).timeout.connect(smoke_node.queue_free)
        smoke_node = null
```

### Using CC0 Particle Textures with VFX Library Effects

To replace the default (square) particles in a VFX Library effect with a CC0 particle texture:

```gdscript
# Load the scene, assign texture, then spawn
func spawn_impact_with_texture(pos: Vector2) -> void:
    var scene := preload(\"res://addons/vfx_library/effects/combat_particle.tscn\")
    var particles: CPUParticles2D = scene.instantiate()
    get_tree().root.add_child(particles)
    particles.global_position = pos

    # Assign the CC0 spark texture
    particles.texture = preload(\"res://addons/kenney_particle_pack/spark_01.png\")
    # Scale down: the pack's textures are 512x512, particle scale_amount handles sizing
    # scale_amount_min/max in the tscn already handles display size

    particles.emitting = true
    get_tree().create_timer(1.5).timeout.connect(particles.queue_free)
```

---

## Summary: What to Reach For First

1. **Combat hit:** `VFX.spawn_particles(pos, color, 15)` with `spark_01.png`
2. **Death explosion:** `VFX.spawn_energy_burst(pos, color)` + `VFX.spawn_blood_splash(pos)`
3. **Magic spell impact:** `EnvVFX.spawn_ice_frost(pos)` or `EnvVFX.spawn_lightning_chain(pos)`
4. **Player movement:** `VFX.spawn_jump_dust(pos)`, `VFX.create_dash_trail(self, offset)`
5. **Ambient environment:** `EnvVFX.create_campfire_smoke(parent)`, `EnvVFX.create_fireflies(parent, size)`
6. **Weather:** `EnvVFX.create_rain(parent, width)`, `EnvVFX.create_snow(parent, width)`
7. **Celebration / level up:** `VFX.spawn_combo_ring(pos)` with `star_05.png`, `twirl_01.png`
