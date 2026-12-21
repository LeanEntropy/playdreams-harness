# Sandbox Game Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__sandbox_metagame.md](casual__simulation__sandbox_metagame.md) for UI, progression, economy, and metagame systems.

## Overview

Technical specification for implementing sandbox and voxel-based building games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
sandbox_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── WorldManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── Block.gd
│   │   ├── Chunk.gd
│   │   ├── World.gd
│   │   └── Player.gd
│   ├── generation/
│   │   ├── WorldGenerator.gd
│   │   ├── BiomeManager.gd
│   │   ├── NoiseGenerator.gd
│   │   └── StructureGenerator.gd
│   ├── systems/
│   │   ├── CraftingSystem.gd
│   │   ├── InventorySystem.gd
│   │   └── SurvivalSystem.gd
│   └── ui/
│       ├── HUD.gd
│       ├── InventoryUI.gd
│       └── CraftingUI.gd
├── scenes/
│   ├── world/
│   ├── entities/
│   └── ui/
└── resources/
    ├── blocks/
    ├── items/
    └── recipes/
```

---

## Core Systems

### 1. Block Data

```gdscript
extends Resource
class_name BlockData

@export var id: int
@export var name: String
@export var texture_top: Texture2D
@export var texture_side: Texture2D
@export var texture_bottom: Texture2D

@export var hardness: float = 1.0
@export var blast_resistance: float = 1.0
@export var tool_type: ToolType = ToolType.NONE
@export var tool_level: int = 0

@export var is_solid: bool = true
@export var is_transparent: bool = false
@export var has_collision: bool = true
@export var is_liquid: bool = false
@export var light_emission: int = 0
@export var gravity_affected: bool = false

@export var drop_item: String = ""
@export var drop_count: Vector2i = Vector2i(1, 1)

enum ToolType { NONE, PICKAXE, AXE, SHOVEL, HOE }

func get_break_time(tool: ToolType, tool_level: int) -> float:
    if tool_type != ToolType.NONE and tool != tool_type:
        return hardness * 5.0  # Wrong tool penalty

    var multiplier = 1.0
    if tool == tool_type and tool_level >= self.tool_level:
        multiplier = 1.0 / (tool_level + 1)

    return hardness * multiplier

func get_drops() -> Dictionary:
    return {
        "item": drop_item if not drop_item.is_empty() else name,
        "count": randi_range(drop_count.x, drop_count.y)
    }
```

### 2. Chunk System

```gdscript
extends Node3D
class_name Chunk

const CHUNK_SIZE = 16
const CHUNK_HEIGHT = 256

var chunk_position: Vector2i
var blocks: PackedInt32Array  # 3D array flattened
var mesh_instance: MeshInstance3D
var collision_shape: CollisionShape3D

var is_dirty: bool = true
var is_loaded: bool = false

func _init(pos: Vector2i) -> void:
    chunk_position = pos
    blocks = PackedInt32Array()
    blocks.resize(CHUNK_SIZE * CHUNK_SIZE * CHUNK_HEIGHT)

func _ready() -> void:
    mesh_instance = MeshInstance3D.new()
    add_child(mesh_instance)

    var static_body = StaticBody3D.new()
    collision_shape = CollisionShape3D.new()
    static_body.add_child(collision_shape)
    add_child(static_body)

func get_block(x: int, y: int, z: int) -> int:
    if not _is_valid_position(x, y, z):
        return -1
    return blocks[_get_index(x, y, z)]

func set_block(x: int, y: int, z: int, block_id: int) -> void:
    if not _is_valid_position(x, y, z):
        return
    blocks[_get_index(x, y, z)] = block_id
    is_dirty = true

func _get_index(x: int, y: int, z: int) -> int:
    return x + z * CHUNK_SIZE + y * CHUNK_SIZE * CHUNK_SIZE

func _is_valid_position(x: int, y: int, z: int) -> bool:
    return x >= 0 and x < CHUNK_SIZE and \
           y >= 0 and y < CHUNK_HEIGHT and \
           z >= 0 and z < CHUNK_SIZE

func generate_mesh() -> void:
    if not is_dirty:
        return

    var surface_tool = SurfaceTool.new()
    surface_tool.begin(Mesh.PRIMITIVE_TRIANGLES)

    for x in range(CHUNK_SIZE):
        for y in range(CHUNK_HEIGHT):
            for z in range(CHUNK_SIZE):
                var block_id = get_block(x, y, z)
                if block_id <= 0:
                    continue

                _add_block_faces(surface_tool, x, y, z, block_id)

    surface_tool.generate_normals()
    mesh_instance.mesh = surface_tool.commit()

    # Generate collision
    _generate_collision()

    is_dirty = false

func _add_block_faces(st: SurfaceTool, x: int, y: int, z: int, block_id: int) -> void:
    var block_data = BlockRegistry.get_block(block_id)
    var pos = Vector3(x, y, z)

    # Check each face
    if _is_face_visible(x, y + 1, z):
        _add_face(st, pos, Vector3.UP, block_data.texture_top)
    if _is_face_visible(x, y - 1, z):
        _add_face(st, pos, Vector3.DOWN, block_data.texture_bottom)
    if _is_face_visible(x + 1, y, z):
        _add_face(st, pos, Vector3.RIGHT, block_data.texture_side)
    if _is_face_visible(x - 1, y, z):
        _add_face(st, pos, Vector3.LEFT, block_data.texture_side)
    if _is_face_visible(x, y, z + 1):
        _add_face(st, pos, Vector3.BACK, block_data.texture_side)
    if _is_face_visible(x, y, z - 1):
        _add_face(st, pos, Vector3.FORWARD, block_data.texture_side)

func _is_face_visible(x: int, y: int, z: int) -> bool:
    var block_id = get_block(x, y, z)
    if block_id <= 0:
        return true
    var block_data = BlockRegistry.get_block(block_id)
    return block_data.is_transparent

func _add_face(st: SurfaceTool, pos: Vector3, normal: Vector3, texture: Texture2D) -> void:
    var vertices = _get_face_vertices(pos, normal)
    var uvs = [Vector2(0, 0), Vector2(1, 0), Vector2(1, 1), Vector2(0, 1)]

    # Add two triangles for the quad
    for i in [0, 1, 2, 0, 2, 3]:
        st.set_uv(uvs[i])
        st.set_normal(normal)
        st.add_vertex(vertices[i])

func _get_face_vertices(pos: Vector3, normal: Vector3) -> Array[Vector3]:
    var vertices: Array[Vector3] = []

    match normal:
        Vector3.UP:
            vertices = [
                pos + Vector3(0, 1, 0),
                pos + Vector3(1, 1, 0),
                pos + Vector3(1, 1, 1),
                pos + Vector3(0, 1, 1)
            ]
        Vector3.DOWN:
            vertices = [
                pos + Vector3(0, 0, 1),
                pos + Vector3(1, 0, 1),
                pos + Vector3(1, 0, 0),
                pos + Vector3(0, 0, 0)
            ]
        # ... other faces

    return vertices

func _generate_collision() -> void:
    var shape = ConcavePolygonShape3D.new()
    var faces = PackedVector3Array()

    for x in range(CHUNK_SIZE):
        for y in range(CHUNK_HEIGHT):
            for z in range(CHUNK_SIZE):
                var block_id = get_block(x, y, z)
                if block_id <= 0:
                    continue

                var block_data = BlockRegistry.get_block(block_id)
                if not block_data.has_collision:
                    continue

                _add_collision_faces(faces, x, y, z)

    shape.set_faces(faces)
    collision_shape.shape = shape
```

### 3. World Generator

```gdscript
extends Node
class_name WorldGenerator

var noise: FastNoiseLite
var biome_noise: FastNoiseLite
var cave_noise: FastNoiseLite

var seed: int = 0

func _init(world_seed: int) -> void:
    seed = world_seed
    _setup_noise()

func _setup_noise() -> void:
    noise = FastNoiseLite.new()
    noise.seed = seed
    noise.noise_type = FastNoiseLite.TYPE_SIMPLEX_SMOOTH
    noise.frequency = 0.01
    noise.fractal_octaves = 4

    biome_noise = FastNoiseLite.new()
    biome_noise.seed = seed + 1
    biome_noise.noise_type = FastNoiseLite.TYPE_CELLULAR
    biome_noise.frequency = 0.005

    cave_noise = FastNoiseLite.new()
    cave_noise.seed = seed + 2
    cave_noise.noise_type = FastNoiseLite.TYPE_SIMPLEX_SMOOTH
    cave_noise.frequency = 0.05

func generate_chunk(chunk: Chunk) -> void:
    var world_x = chunk.chunk_position.x * Chunk.CHUNK_SIZE
    var world_z = chunk.chunk_position.y * Chunk.CHUNK_SIZE

    for x in range(Chunk.CHUNK_SIZE):
        for z in range(Chunk.CHUNK_SIZE):
            var wx = world_x + x
            var wz = world_z + z

            # Get biome
            var biome = _get_biome(wx, wz)

            # Generate terrain height
            var height = _get_height(wx, wz, biome)

            # Fill blocks
            for y in range(Chunk.CHUNK_HEIGHT):
                var block_id = _get_block_at(wx, y, wz, height, biome)
                chunk.set_block(x, y, z, block_id)

    # Generate structures
    _generate_structures(chunk)

    chunk.is_dirty = true

func _get_height(x: int, z: int, biome: Biome) -> int:
    var base_height = 64.0
    var height_variation = noise.get_noise_2d(x, z) * 32.0

    # Biome-specific height modifiers
    match biome.type:
        Biome.Type.MOUNTAINS:
            height_variation *= 2.5
        Biome.Type.OCEAN:
            height_variation *= 0.3
            base_height = 40.0
        Biome.Type.PLAINS:
            height_variation *= 0.5

    return int(base_height + height_variation)

func _get_biome(x: int, z: int) -> Biome:
    var temperature = biome_noise.get_noise_2d(x * 0.5, z * 0.5)
    var humidity = biome_noise.get_noise_2d(x * 0.5 + 1000, z * 0.5 + 1000)

    return BiomeManager.get_biome(temperature, humidity)

func _get_block_at(x: int, y: int, z: int, surface_height: int, biome: Biome) -> int:
    # Bedrock
    if y == 0:
        return BlockRegistry.BEDROCK

    # Air above surface
    if y > surface_height:
        # Water for ocean biomes
        if y <= 64 and biome.type == Biome.Type.OCEAN:
            return BlockRegistry.WATER
        return BlockRegistry.AIR

    # Cave check
    var cave_value = cave_noise.get_noise_3d(x, y, z)
    if cave_value > 0.6 and y > 5 and y < surface_height - 4:
        return BlockRegistry.AIR

    # Surface blocks
    if y == surface_height:
        return biome.surface_block
    elif y > surface_height - 4:
        return biome.subsurface_block

    # Underground
    if y < 12:
        # Deep underground - chance for ores
        if randf() < 0.02:
            return BlockRegistry.DIAMOND_ORE
    elif y < 32:
        if randf() < 0.05:
            return BlockRegistry.IRON_ORE

    return BlockRegistry.STONE

func _generate_structures(chunk: Chunk) -> void:
    var rng = RandomNumberGenerator.new()
    rng.seed = hash(chunk.chunk_position)

    # Trees
    if rng.randf() < 0.3:
        var tree_x = rng.randi_range(2, 13)
        var tree_z = rng.randi_range(2, 13)
        _generate_tree(chunk, tree_x, tree_z)

func _generate_tree(chunk: Chunk, x: int, z: int) -> void:
    # Find surface
    var y = Chunk.CHUNK_HEIGHT - 1
    while y > 0 and chunk.get_block(x, y, z) == BlockRegistry.AIR:
        y -= 1

    if chunk.get_block(x, y, z) != BlockRegistry.GRASS:
        return

    # Generate trunk
    var trunk_height = randi_range(4, 6)
    for i in range(trunk_height):
        chunk.set_block(x, y + 1 + i, z, BlockRegistry.WOOD)

    # Generate leaves
    var leaf_y = y + trunk_height
    for ly in range(3):
        var radius = 2 if ly < 2 else 1
        for lx in range(-radius, radius + 1):
            for lz in range(-radius, radius + 1):
                if abs(lx) == radius and abs(lz) == radius:
                    continue
                var bx = x + lx
                var bz = z + lz
                if bx >= 0 and bx < Chunk.CHUNK_SIZE and bz >= 0 and bz < Chunk.CHUNK_SIZE:
                    if chunk.get_block(bx, leaf_y + ly, bz) == BlockRegistry.AIR:
                        chunk.set_block(bx, leaf_y + ly, bz, BlockRegistry.LEAVES)
```

### 4. Player Controller

```gdscript
extends CharacterBody3D
class_name Player

@export var move_speed: float = 5.0
@export var jump_velocity: float = 8.0
@export var mouse_sensitivity: float = 0.002
@export var reach_distance: float = 5.0

@onready var camera: Camera3D = $Camera3D
@onready var ray_cast: RayCast3D = $Camera3D/RayCast3D

var gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity")
var current_block: int = 1
var is_flying: bool = false

# Survival stats
var health: float = 20.0
var max_health: float = 20.0
var hunger: float = 20.0
var max_hunger: float = 20.0

func _ready() -> void:
    Input.mouse_mode = Input.MOUSE_MODE_CAPTURED

func _input(event: InputEvent) -> void:
    if event is InputEventMouseMotion:
        rotate_y(-event.relative.x * mouse_sensitivity)
        camera.rotate_x(-event.relative.y * mouse_sensitivity)
        camera.rotation.x = clamp(camera.rotation.x, -PI/2, PI/2)

    if event is InputEventMouseButton:
        if event.pressed:
            if event.button_index == MOUSE_BUTTON_LEFT:
                _break_block()
            elif event.button_index == MOUSE_BUTTON_RIGHT:
                _place_block()

func _physics_process(delta: float) -> void:
    # Gravity
    if not is_flying and not is_on_floor():
        velocity.y -= gravity * delta

    # Jump
    if Input.is_action_just_pressed("jump"):
        if is_on_floor():
            velocity.y = jump_velocity
        elif is_flying:
            velocity.y = move_speed

    # Movement
    var input_dir = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
    var direction = (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()

    if direction:
        velocity.x = direction.x * move_speed
        velocity.z = direction.z * move_speed
    else:
        velocity.x = move_toward(velocity.x, 0, move_speed)
        velocity.z = move_toward(velocity.z, 0, move_speed)

    if is_flying:
        if Input.is_action_pressed("crouch"):
            velocity.y = -move_speed

    move_and_slide()

func _break_block() -> void:
    if ray_cast.is_colliding():
        var collision_point = ray_cast.get_collision_point()
        var collision_normal = ray_cast.get_collision_normal()

        # Get block position
        var block_pos = (collision_point - collision_normal * 0.5).floor()
        WorldManager.set_block(block_pos, BlockRegistry.AIR)

func _place_block() -> void:
    if ray_cast.is_colliding():
        var collision_point = ray_cast.get_collision_point()
        var collision_normal = ray_cast.get_collision_normal()

        # Get adjacent position
        var block_pos = (collision_point + collision_normal * 0.5).floor()

        # Check if position is valid (not inside player)
        var player_aabb = AABB(global_position - Vector3(0.3, 0, 0.3), Vector3(0.6, 1.8, 0.6))
        var block_aabb = AABB(block_pos, Vector3.ONE)

        if not player_aabb.intersects(block_aabb):
            WorldManager.set_block(block_pos, current_block)

func take_damage(amount: float) -> void:
    health -= amount
    if health <= 0:
        _die()

func _die() -> void:
    # Drop inventory
    InventorySystem.drop_all(global_position)
    # Respawn
    global_position = Vector3(0, 100, 0)
    health = max_health
    hunger = max_hunger
```

---

## Scene Structure

```
World
├── Chunks (Node3D)
│   └── Chunk (x loaded count)
├── Entities
│   ├── Player
│   │   ├── Camera3D
│   │   │   └── RayCast3D
│   │   └── CollisionShape3D
│   ├── Mobs (Array)
│   └── ItemDrops (Array)
├── Environment
│   ├── DirectionalLight3D (Sun)
│   └── WorldEnvironment
└── UI (CanvasLayer)
    ├── HUD
    │   ├── HealthBar
    │   ├── HungerBar
    │   ├── Hotbar
    │   └── Crosshair
    ├── InventoryUI
    └── CraftingUI
```

---

## Data Formats

### Block Definition

```json
{
    "id": 1,
    "name": "stone",
    "hardness": 1.5,
    "tool_type": "pickaxe",
    "tool_level": 0,
    "textures": {
        "all": "res://textures/blocks/stone.png"
    },
    "drops": {
        "item": "cobblestone",
        "count": [1, 1]
    }
}
```

---

## Testing Checklist

- [ ] World generates consistently with same seed
- [ ] Chunks load/unload properly
- [ ] Block placement/breaking works
- [ ] Collision detection is accurate
- [ ] Performance maintains 60fps

---

*This document provides implementation patterns for sandbox games in Godot 4.6 / 4.7.*
