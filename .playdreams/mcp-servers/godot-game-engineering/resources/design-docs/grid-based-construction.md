# Grid-Based Construction

## Overview

Grid-based construction allows players to build structures by placing tiles on a discrete grid. This pattern appears in vehicle builders, base builders, and tower defense build phases. This document analyzes MobileBaseDefender's tile-based vehicle construction system featuring placement validation, structural integrity checks, modular part mounting, and a Resource-based data hierarchy.

## When to Use

- Vehicle builders (MobileBaseDefender, Besiege-style)
- Base building phases in strategy games
- Ship/mech construction in roguelites
- Any game where the player assembles something from modular parts

---

## Architecture

```
VehicleLayout (Resource)
  +-- structure_parts: Dictionary[Vector2i, VehicleStructureData]
  +-- mounted_parts: Dictionary[Vector2i, VehicleMountedPartInfo]
  |
  +-- VehicleStructureData (Resource)
  |    +-- hitpoints, weight, armor_type
  |
  +-- VehicleMountedPartData (Resource)
       +-- BaseGunPartData
       +-- DrillPartData
       +-- ThrusterPartData
       +-- PowerGeneratorPartData
       +-- etc.
```

### Key Concepts

- **Structure parts**: The grid tiles that form the body of the vehicle. Each tile has hitpoints and weight.
- **Mounted parts**: Functional components (guns, drills, thrusters) placed on top of structure tiles.
- **Driver**: The origin tile at `Vector2i.ZERO`. Required for integrity checks.

---

## Placement Rules

### Can Build Structure

A new structure tile can only be placed if:
1. The target position is empty (no existing structure)
2. OR the new structure has higher hitpoints than the existing one (upgrade)
3. The position has at least one adjacent structure neighbor

```gdscript
func can_build_structure_at(pos: Vector2i, new_structure: VehicleStructureData = null) -> bool:
    if has_structure_at(pos):
        if new_structure and get_structure_at(pos).hitpoints < new_structure.hitpoints:
            return true  # Upgrade allowed
        return false
    if has_mounted_part_at(pos):
        return false
    if not has_neighbor_structure(pos):
        return false  # Must be adjacent to existing
    return true
```

### Can Mount Part

A part can only be mounted on an existing structure tile that does not already have a mounted part:

```gdscript
func can_mount_part_at(pos: Vector2i) -> bool:
    if not has_structure_at(pos):
        return false
    if has_mounted_part_at(pos):
        return false
    return true
```

### Neighbor Detection

Checks 4-directional adjacency (horizontal only by default):

```gdscript
func has_neighbor_structure(pos: Vector2i, only_horizontal: bool = true) -> bool:
    for x in range(-1, 2):
        for y in range(-1, 2):
            if x == 0 and y == 0: continue
            if only_horizontal and x != 0 and y != 0: continue
            if has_structure_at(pos + Vector2i(x, y)):
                return true
    return false
```

---

## Structural Integrity

When a tile is removed, the system checks if the remaining structure is still fully connected to the driver. Disconnected patches are automatically removed.

### Integrity Check Algorithm

Uses flood-fill from the driver position (`Vector2i.ZERO`) to find connected patches:

```gdscript
func integrity_check(without_tiles: Array[Vector2i] = []) -> Array[Array]:
    assert(has_driver())
    var patches: Array[Array]
    var computed_tiles: int = 0

    # First patch: flood-fill from driver
    patches.append(get_patch(Vector2i.ZERO, without_tiles))
    computed_tiles += patches[0].size()

    # Find disconnected patches
    while computed_tiles < structure_parts.keys().size() - without_tiles.size():
        for tile in structure_parts.keys():
            if tile in without_tiles: continue
            var has_tile_been_computed := false
            for patch in patches:
                if tile in patch:
                    has_tile_been_computed = true
                    break
            if not has_tile_been_computed:
                patches.append(get_patch(tile, without_tiles))
                computed_tiles += patches[-1].size()
                break

    return patches
```

### Flood-Fill (get_patch)

```gdscript
func get_patch(starting_tile: Vector2i, without_tiles: Array[Vector2i] = []) -> Array[Vector2i]:
    var tiles: Array[Vector2i] = [starting_tile]
    var new_tiles: Array[Vector2i] = [starting_tile]

    while not new_tiles.is_empty():
        var current_tile = new_tiles.pop_front()
        for neighbor in get_neighbor_structures(current_tile):
            if neighbor in without_tiles: continue
            if neighbor not in tiles and neighbor not in new_tiles:
                new_tiles.append(neighbor)
                tiles.append(neighbor)

    return tiles
```

### Removal with Integrity

```gdscript
func remove_structure(tile_pos: Vector2i, with_integrity_check: bool = false) -> Array[Vector2i]:
    var removed_arr: Array[Vector2i]

    _do_remove_structure(tile_pos)
    removed_arr.append(tile_pos)

    if not has_driver(): return removed_arr

    if with_integrity_check:
        var patches = integrity_check()
        if patches.size() > 1:
            patches.pop_front()  # Keep the driver-connected patch
            for patch in patches:
                for tile in patch:
                    _do_remove_structure(tile)
                    removed_arr.append(tile)

    return removed_arr
```

---

## Part Data Hierarchy

Parts use Godot's Resource inheritance for type-safe data definitions:

```
VehicleBasePartData (Resource)
  +-- weight: int
  +-- name: String
  +-- icon: Texture2D
  |
  +-- VehicleMountedPartData (Resource)
       +-- scene: PackedScene
       +-- rotation: Vector2i
       |
       +-- BaseGunPartData
       |    +-- fire_rate, damage, range
       |    +-- RotatingGunPartData
       |    +-- FixedGunPartData
       |
       +-- DrillPartData
       |    +-- drill_speed, durability
       |
       +-- ThrusterPartData
       |    +-- thrust_force, fuel_consumption
       |
       +-- PowerGeneratorPartData
       |    +-- generation_rate
       |
       +-- PowerStoragePartData
       |    +-- capacity
       |
       +-- WheelPartData
       |    +-- traction, max_speed
       |
       +-- SolarPanelPartData
            +-- efficiency
```

### Part Info (Instance Data)

```gdscript
class_name VehicleMountedPartInfo extends Resource
@export var part: VehicleMountedPartData
@export var rotation: Vector2i = Vector2i.UP
@export var enabled: bool = true
```

### Querying Parts by Type

```gdscript
func get_mounted_parts_of_type(
    filter_part: VehicleMountedPartData,
    rotation_white_list: Array[Vector2i] = [],
    only_enabled: bool = true
) -> Array[Vector2i]:
    var result: Array[Vector2i]
    for pos in mounted_parts.keys():
        var part_info = mounted_parts[pos]
        if part_info.part == filter_part:
            if rotation_white_list.is_empty() \
                    or part_info.rotation in rotation_white_list:
                if part_info.enabled or not only_enabled:
                    result.append(pos)
    return result
```

---

## Vehicle Statistics

Aggregate stats are computed from the layout:

```gdscript
func get_weight() -> int:
    var result := 0
    for part in get_all_structure_parts():
        result += part.weight
    for info in get_all_mounted_parts():
        result += info.part.weight
    return result
```

---

## Configuration

### Typical Grid Sizes

| Game Type | Grid Size | Tile Size (px) |
|-----------|-----------|----------------|
| Small vehicle | 5x5 | 32-64 |
| Medium vehicle | 10x10 | 32 |
| Base building | 20x20+ | 16-32 |
| Ship builder | 15x30 | 16 |

### Balance Parameters

| Parameter | Effect |
|-----------|--------|
| Tile hitpoints | Durability of each grid position |
| Part weight | Affects speed/fuel consumption |
| Adjacency rules | Controls build shape (4-way vs 8-way) |
| Power budget | Generator output vs consumer draw |

---

## Integration Notes

- **Build mode vs play mode**: Construction happens in a separate scene/state where the player can freely add/remove tiles. Switching to play mode locks the layout.
- **Undo support**: Store the previous VehicleLayout as a Resource snapshot before each modification.
- **Visual feedback**: Highlight valid placement positions (green) and invalid ones (red) as the player hovers.
- **Part rotation**: Parts can face different directions. The `rotation` field on VehicleMountedPartInfo controls orientation.

## Common Pitfalls

1. **Integrity check performance**: Flood-fill is O(n) per check. For large grids (100+ tiles), cache integrity results and only recheck affected regions.
2. **Removing the driver**: Always check `has_driver()` before integrity checks. Removing the origin tile is a special case.
3. **Z-order of mounted parts**: Mounted parts should render above structure tiles. Use z_index or draw ordering.
4. **Upgrade vs replacement**: Without the hitpoints comparison check, players cannot upgrade tiles in place and must remove then rebuild.
5. **Serialization of Dictionary[Vector2i, Resource]**: Godot serializes typed dictionaries correctly in .tres but JSON requires manual conversion of Vector2i keys to strings.
