# Procedural Level Generation

## Overview

Procedural level generation creates unique playfields each run, increasing replayability. This document analyzes MobileBaseDefender's branching corridor algorithm (for underground exploration) and BabyBatClimber's vertical procedural platforming (for endless climbers).

## When to Use

- Roguelites and roguelikes needing unique layouts per run
- Endless vertical or horizontal scrolling games
- Mining/exploration games with cave systems
- Any game wanting "no two runs the same" variety

---

## Architecture: Branching Corridor Algorithm (MobileBaseDefender)

Generates cave-like terrain using recursive corridor branching on a TileMap grid.

### Core Data Structure

```gdscript
class BranchPoint:
    var tile: Vector2i      # Starting position
    var direction: Vector2i # Branch direction
    var length: int         # Corridor length
    var width: int          # Corridor width
```

### Generation Parameters

```gdscript
@export var main_branch_length: int = 200
@export var main_branch_width: int = 20
@export var change_direction_chance: float = 30.0    # % chance to turn
@export var branch_chance: float = 50.0              # % chance to fork
@export var branch_point_min_width: int = 9          # Min width to allow branching
```

### Algorithm

```
1. Start main corridor at origin, random direction
2. Walk forward in steps of `width`, placing rectangles
3. At each step:
   a. Chance to change direction (90-degree turn)
   b. Chance to create a branch point (perpendicular fork)
4. Process all branch points (recursive):
   - Each branch is half the length and width of its parent
5. Fill terrain on TileMap using terrain_connect
6. Second pass: place ores and enemy spawners
```

### Implementation

```gdscript
func generate_terrain(level: Level):
    level.tile_map_floor.clear()
    var branch_points: Array[BranchPoint]
    var cells: Array[Vector2i]

    orig_direction = DIRECTIONS.pick_random()
    cells.append_array(generate_branch(
        Vector2i.ZERO, orig_direction,
        main_branch_length, main_branch_width, branch_points
    ))

    # Process all branches
    while not branch_points.is_empty():
        var point = branch_points.pop_front()
        cells.append_array(generate_branch(
            point.tile, point.direction,
            point.length, point.width, branch_points
        ))

    level.tile_map_floor.set_cells_terrain_connect(cells, 0, 0, false)
```

### Branch Generation

```gdscript
func generate_branch(
    from: Vector2i, orig_direction: Vector2i,
    length: int, width: int,
    branch_points: Array[BranchPoint]
) -> Array[Vector2i]:
    var direction := orig_direction
    var cells: Array[Vector2i]
    var can_change_dir := false

    for i in range(0, length, width):
        cells.append_array(create_cell_rect(from, width + 2))

        if can_change_dir and Utils.chance100(change_direction_chance):
            var new_dir = get_rand_90deg_dir(direction)
            # Prevent doubling back
            if new_dir.distance_to(orig_direction) == 2:
                new_dir = direction
            direction = new_dir
        else:
            can_change_dir = true

        # Fork chance
        if width >= branch_point_min_width and Utils.chance100(branch_chance):
            branch_points.append(BranchPoint.new(
                from, get_rand_90deg_dir(direction),
                length / 2, width / 2
            ))

        from += direction * width

    return cells
```

### Direction Utilities

```gdscript
const DIRECTIONS = [Vector2i.UP, Vector2i.RIGHT, Vector2i.DOWN, Vector2i.LEFT]

static func get_rand_90deg_dir(direction: Vector2i) -> Vector2i:
    return DIRECTIONS[wrapi(
        DIRECTIONS.find(direction) + [-1, 1].pick_random(),
        0, DIRECTIONS.size()
    )]
```

---

## Second Pass: Obstacle and Resource Placement

After terrain generation, a second pass places ores and enemy spawners based on density probabilities that scale with campaign stage.

### Ore Placement

```gdscript
for tile_pos in level.tile_map_floor.get_used_cells():
    if tile_pos.length_squared() <= 100: continue  # Safe zone around spawn
    if level.tile_map_floor.get_cell_atlas_coords(tile_pos) != Vector2i.ONE:
        continue  # Only place on floor tiles

    for ore in ores:
        if Utils.chance100(ore.density * (GameData.campaign.stage + 1)):
            level.tile_map_objects.set_cell(
                tile_pos, 0, Vector2i.ZERO, ore.tile_scene_id
            )
            break  # One ore per tile

    # Enemy spawners placed further from origin
    if tile_pos.length_squared() <= 900: continue
    for spawner in spawners:
        if Utils.chance100(spawner.density) and spawner.min_stage <= stage:
            spawner.spawn(level, tile_pos)
            break
```

### Density Scaling

Ore density multiplied by `(campaign.stage + 1)` means later stages have richer terrain, rewarding exploration.

### Safe Zones

- `length_squared() <= 100`: ~10 tiles from origin. No ores, ensuring spawn area is clean.
- `length_squared() <= 900`: ~30 tiles from origin. No enemy spawners, giving the player safe startup.

---

## Finish Area Placement

The exit is placed at the farthest reachable floor tile from the origin:

```gdscript
func finish(level: Level):
    target = Rect2i()
    for i in 250:  # Random sampling
        var potential = level.tile_map_floor.get_used_cells().pick_random()
        if potential.length() > target.position.length():
            var rect = Rect2i(potential - Vector2i.ONE * 2, Vector2i.ONE * 5)
            if level.has_same_tile_in_rect(level.tile_map_floor, rect):
                target = rect

    # Place finish area at the center of the target rect
    var finish_area = finish_area_scene.instantiate()
    finish_area.position = level.tile_map_floor.map_to_local(target.get_center())
    level.add_child(finish_area)
```

---

## Cloud and Background Generation

Decorative layers fill the entire level bounds:

```gdscript
func generate_clouds(level: Level):
    var level_rect = level.tile_map_floor.get_used_rect()
    level_rect.position *= 128
    level_rect.size *= 128

    for x in range(level_rect.position.x, level_rect.end.x, cloud_tile_size):
        for y in range(level_rect.position.y, level_rect.end.y, cloud_tile_size):
            if Utils.chancef(cloud_coverage):
                var cloud = clouds.pick_random().instantiate()
                cloud.position = Vector2(x, y)
                level.clouds_node.add_child(cloud)
```

---

## Configuration

### Corridor Parameters

| Parameter | Low | Medium | High | Effect |
|-----------|-----|--------|------|--------|
| `main_branch_length` | 100 | 200 | 400 | Level size |
| `main_branch_width` | 10 | 20 | 30 | Corridor width |
| `change_direction_chance` | 10% | 30% | 60% | How twisty corridors are |
| `branch_chance` | 20% | 50% | 80% | How many side branches |
| `branch_point_min_width` | 5 | 9 | 15 | Minimum width to allow forks |

### Density Parameters

| Resource | Density | Min Stage | Notes |
|----------|---------|-----------|-------|
| Common Ore | 5% | 0 | Abundant, low value |
| Rare Ore | 1% | 2 | Sparse, high value |
| Enemy Spawner | 0.5% | 1 | Increasingly common |
| Boss Spawner | 0.1% | 3 | Very rare |

---

## Minimap Generation

The generator can produce a minimap by sampling the tile grid:

```gdscript
func generate_minimap(level: Level, size: Vector2i, factor: float) -> MinimapData:
    var img = Image.create(size.x, size.y, false, Image.FORMAT_RGB8)
    var level_rect = level.tile_map_floor.get_used_rect()

    for x in size.x:
        for y in size.y:
            var tile_pos = Vector2i(x / factor, y / factor) + level_rect.position / factor
            if is_floor_tile(tile_pos):
                img.set_pixel(mapped_x, mapped_y, Color.GREEN)

    var minimap = MinimapData.new()
    minimap.texture = ImageTexture.create_from_image(img)
    return minimap
```

---

## Integration Notes

- **Generation as Resource**: `LevelGenerator extends Resource` allows creating multiple generator presets (cave, open field, maze) as `.tres` assets.
- **TileMap terrain connect**: Uses `set_cells_terrain_connect()` for automatic tile autotiling.
- **Seed support**: Add a `seed` parameter and call `seed()` at the start of generation for reproducible levels.
- **Performance**: Generation happens in one frame. For very large levels (1000+ corridor length), consider spreading across frames with coroutines.

## Common Pitfalls

1. **Doubling back**: Without the distance check (`new_dir.distance_to(orig_direction) == 2`), corridors can loop back on themselves creating useless dead-ends.
2. **Infinite branching**: Without `branch_point_min_width`, branches spawn sub-branches infinitely. The width halving naturally limits recursion depth.
3. **Spawn area overlap**: Without safe zone exclusion around the origin, enemies can spawn on top of the player.
4. **Finish area unreachable**: Random sampling for the exit may pick a disconnected tile. Validate that the exit is on a floor tile with space around it.
5. **TileMap performance**: Very large generated levels (50,000+ tiles) can cause frame drops. Consider chunked rendering or culling for extreme sizes.
