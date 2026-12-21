# AR / Location-Based Technical Design (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__ar-location-based_metagame.md](casual__lifestyle__ar-location-based_metagame.md) for UI, progression, economy, and metagame systems.

## Overview

Technical specification for implementing location-based and AR games in Godot 4.6 / 4.7. Note: Full AR requires platform-specific plugins; this covers the location-based and game logic aspects.

---

## Architecture

### Directory Structure

```
location_game/
├── scripts/
│   ├── autoload/
│   │   ├── LocationManager.gd
│   │   ├── SpawnManager.gd
│   │   ├── CollectionManager.gd
│   │   └── SaveManager.gd
│   ├── core/
│   │   ├── MapController.gd
│   │   ├── POISystem.gd
│   │   ├── CreatureData.gd
│   │   └── CaptureSystem.gd
│   └── ui/
│       ├── MapUI.gd
│       ├── CaptureUI.gd
│       └── CollectionUI.gd
├── scenes/
│   ├── main/
│   │   ├── MainMap.tscn
│   │   └── CaptureScreen.tscn
│   ├── entities/
│   │   ├── Creature.tscn
│   │   └── POI.tscn
│   └── ui/
│       ├── MapOverlay.tscn
│       └── CreatureCard.tscn
├── resources/
│   ├── creatures/
│   └── poi_data/
└── assets/
    ├── sprites/
    └── maps/
```

---

## Core Systems

### 1. Location Manager

```gdscript
extends Node

signal location_updated(latitude: float, longitude: float, accuracy: float)
signal location_error(error: String)
signal movement_detected(distance: float)

var current_latitude: float = 0.0
var current_longitude: float = 0.0
var current_accuracy: float = 0.0
var last_latitude: float = 0.0
var last_longitude: float = 0.0
var total_distance_walked: float = 0.0

var is_tracking: bool = false
var update_interval: float = 5.0

# Platform-specific location plugin reference
var location_plugin = null

func _ready() -> void:
    _initialize_location_service()

func _initialize_location_service() -> void:
    # Check for platform-specific location plugin
    if Engine.has_singleton("GodotLocation"):
        location_plugin = Engine.get_singleton("GodotLocation")
        location_plugin.connect("location_update", _on_location_update)
        location_plugin.connect("location_error", _on_location_error)
    else:
        push_warning("Location plugin not available - using mock location")

func start_tracking() -> void:
    is_tracking = true
    if location_plugin:
        location_plugin.start_updates(update_interval)
    else:
        _start_mock_tracking()

func stop_tracking() -> void:
    is_tracking = false
    if location_plugin:
        location_plugin.stop_updates()

func _on_location_update(lat: float, lon: float, acc: float) -> void:
    last_latitude = current_latitude
    last_longitude = current_longitude

    current_latitude = lat
    current_longitude = lon
    current_accuracy = acc

    var distance = calculate_distance(last_latitude, last_longitude,
                                       current_latitude, current_longitude)
    if distance > 0.001:  # More than 1 meter
        total_distance_walked += distance
        movement_detected.emit(distance)

    location_updated.emit(lat, lon, acc)

func _on_location_error(error: String) -> void:
    location_error.emit(error)

func calculate_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    # Haversine formula for distance in kilometers
    var R = 6371.0  # Earth's radius in km

    var d_lat = deg_to_rad(lat2 - lat1)
    var d_lon = deg_to_rad(lon2 - lon1)

    var a = sin(d_lat / 2) * sin(d_lat / 2) + \
            cos(deg_to_rad(lat1)) * cos(deg_to_rad(lat2)) * \
            sin(d_lon / 2) * sin(d_lon / 2)

    var c = 2 * atan2(sqrt(a), sqrt(1 - a))

    return R * c

func get_current_position() -> Dictionary:
    return {
        "latitude": current_latitude,
        "longitude": current_longitude,
        "accuracy": current_accuracy
    }

func is_within_range(target_lat: float, target_lon: float, range_km: float) -> bool:
    var distance = calculate_distance(current_latitude, current_longitude,
                                       target_lat, target_lon)
    return distance <= range_km

# Mock tracking for development
func _start_mock_tracking() -> void:
    # Default to a test location
    current_latitude = 37.7749
    current_longitude = -122.4194
    location_updated.emit(current_latitude, current_longitude, 10.0)

func set_mock_location(lat: float, lon: float) -> void:
    _on_location_update(lat, lon, 5.0)
```

### 2. Map Controller

```gdscript
extends Node2D
class_name MapController

signal poi_selected(poi: POIData)
signal creature_tapped(creature: CreatureSpawn)
signal map_moved(center_lat: float, center_lon: float)

@export var map_texture: TextureRect
@export var entity_container: Node2D
@export var player_marker: Sprite2D

var map_center_lat: float = 0.0
var map_center_lon: float = 0.0
var zoom_level: int = 16
var pixels_per_degree: float = 10000.0

var visible_pois: Array[POIMarker] = []
var visible_creatures: Array[CreatureMarker] = []

func _ready() -> void:
    LocationManager.location_updated.connect(_on_location_updated)
    SpawnManager.creature_spawned.connect(_on_creature_spawned)
    SpawnManager.creature_despawned.connect(_on_creature_despawned)

func _on_location_updated(lat: float, lon: float, _acc: float) -> void:
    _update_player_position(lat, lon)
    _center_map_on_player()
    _update_visible_entities()

func _update_player_position(lat: float, lon: float) -> void:
    var screen_pos = geo_to_screen(lat, lon)
    player_marker.position = screen_pos

func _center_map_on_player() -> void:
    map_center_lat = LocationManager.current_latitude
    map_center_lon = LocationManager.current_longitude
    _refresh_map_tiles()
    map_moved.emit(map_center_lat, map_center_lon)

func geo_to_screen(lat: float, lon: float) -> Vector2:
    var delta_lat = lat - map_center_lat
    var delta_lon = lon - map_center_lon

    var x = delta_lon * pixels_per_degree * cos(deg_to_rad(map_center_lat))
    var y = -delta_lat * pixels_per_degree

    return Vector2(x, y) + get_viewport_rect().size / 2

func screen_to_geo(screen_pos: Vector2) -> Dictionary:
    var center = get_viewport_rect().size / 2
    var delta = screen_pos - center

    var lon = map_center_lon + delta.x / (pixels_per_degree * cos(deg_to_rad(map_center_lat)))
    var lat = map_center_lat - delta.y / pixels_per_degree

    return {"latitude": lat, "longitude": lon}

func _refresh_map_tiles() -> void:
    # Load map tiles based on current position and zoom
    # This would interface with a map tile provider
    pass

func _update_visible_entities() -> void:
    # Update POI markers
    for poi in POIManager.get_pois_in_range(map_center_lat, map_center_lon, _get_visible_radius()):
        if not _has_poi_marker(poi):
            _add_poi_marker(poi)

    # Update creature markers
    for creature in SpawnManager.active_spawns:
        _update_creature_marker(creature)

func _get_visible_radius() -> float:
    # Calculate visible radius based on zoom level
    return 0.5  # km

func _add_poi_marker(poi: POIData) -> void:
    var marker = preload("res://scenes/entities/POIMarker.tscn").instantiate()
    marker.setup(poi)
    marker.position = geo_to_screen(poi.latitude, poi.longitude)
    marker.pressed.connect(_on_poi_pressed.bind(poi))
    entity_container.add_child(marker)
    visible_pois.append(marker)

func _update_creature_marker(spawn: CreatureSpawn) -> void:
    var marker = _find_creature_marker(spawn)
    if marker:
        marker.position = geo_to_screen(spawn.latitude, spawn.longitude)
    else:
        _add_creature_marker(spawn)

func _add_creature_marker(spawn: CreatureSpawn) -> void:
    var marker = preload("res://scenes/entities/CreatureMarker.tscn").instantiate()
    marker.setup(spawn)
    marker.position = geo_to_screen(spawn.latitude, spawn.longitude)
    marker.pressed.connect(_on_creature_pressed.bind(spawn))
    entity_container.add_child(marker)
    visible_creatures.append(marker)

func _on_poi_pressed(poi: POIData) -> void:
    if LocationManager.is_within_range(poi.latitude, poi.longitude, 0.04):  # 40m
        poi_selected.emit(poi)

func _on_creature_pressed(spawn: CreatureSpawn) -> void:
    if LocationManager.is_within_range(spawn.latitude, spawn.longitude, 0.08):  # 80m
        creature_tapped.emit(spawn)

func _on_creature_spawned(spawn: CreatureSpawn) -> void:
    _add_creature_marker(spawn)

func _on_creature_despawned(spawn: CreatureSpawn) -> void:
    var marker = _find_creature_marker(spawn)
    if marker:
        visible_creatures.erase(marker)
        marker.queue_free()

func _has_poi_marker(poi: POIData) -> bool:
    for marker in visible_pois:
        if marker.poi_id == poi.id:
            return true
    return false

func _find_creature_marker(spawn: CreatureSpawn) -> CreatureMarker:
    for marker in visible_creatures:
        if marker.spawn_id == spawn.id:
            return marker
    return null

func set_zoom(level: int) -> void:
    zoom_level = clamp(level, 14, 20)
    pixels_per_degree = 1000.0 * pow(2, zoom_level - 10)
    _update_visible_entities()
```

### 3. Spawn Manager

```gdscript
extends Node

signal creature_spawned(spawn: CreatureSpawn)
signal creature_despawned(spawn: CreatureSpawn)

var active_spawns: Array[CreatureSpawn] = []
var spawn_timer: Timer

const MAX_SPAWNS = 20
const SPAWN_RADIUS = 0.2  # km
const SPAWN_INTERVAL = 30.0  # seconds
const DESPAWN_TIME = 1800.0  # 30 minutes

func _ready() -> void:
    spawn_timer = Timer.new()
    spawn_timer.wait_time = SPAWN_INTERVAL
    spawn_timer.timeout.connect(_check_spawns)
    add_child(spawn_timer)

    LocationManager.location_updated.connect(_on_location_updated)

func _on_location_updated(_lat: float, _lon: float, _acc: float) -> void:
    if not spawn_timer.is_stopped():
        return
    spawn_timer.start()
    _check_spawns()

func _check_spawns() -> void:
    _remove_expired_spawns()
    _generate_new_spawns()

func _remove_expired_spawns() -> void:
    var current_time = Time.get_unix_time_from_system()
    var to_remove: Array[CreatureSpawn] = []

    for spawn in active_spawns:
        if current_time - spawn.spawn_time > DESPAWN_TIME:
            to_remove.append(spawn)
        elif not _is_in_range(spawn):
            to_remove.append(spawn)

    for spawn in to_remove:
        active_spawns.erase(spawn)
        creature_despawned.emit(spawn)

func _is_in_range(spawn: CreatureSpawn) -> bool:
    return LocationManager.is_within_range(spawn.latitude, spawn.longitude, SPAWN_RADIUS * 2)

func _generate_new_spawns() -> void:
    if active_spawns.size() >= MAX_SPAWNS:
        return

    var spawn_count = randi_range(1, 3)

    for i in range(spawn_count):
        if active_spawns.size() >= MAX_SPAWNS:
            break

        var spawn = _create_spawn()
        if spawn:
            active_spawns.append(spawn)
            creature_spawned.emit(spawn)

func _create_spawn() -> CreatureSpawn:
    var pos = LocationManager.get_current_position()

    # Random offset within spawn radius
    var angle = randf() * TAU
    var distance = randf() * SPAWN_RADIUS

    var delta_lat = distance / 111.0 * cos(angle)
    var delta_lon = distance / (111.0 * cos(deg_to_rad(pos.latitude))) * sin(angle)

    var spawn_lat = pos.latitude + delta_lat
    var spawn_lon = pos.longitude + delta_lon

    var creature = _select_creature_for_location(spawn_lat, spawn_lon)
    if not creature:
        return null

    var spawn = CreatureSpawn.new()
    spawn.id = str(Time.get_unix_time_from_system()) + "_" + str(randi())
    spawn.creature_id = creature.id
    spawn.latitude = spawn_lat
    spawn.longitude = spawn_lon
    spawn.spawn_time = Time.get_unix_time_from_system()
    spawn.combat_power = _calculate_cp(creature)

    return spawn

func _select_creature_for_location(lat: float, lon: float) -> CreatureData:
    var biome = _determine_biome(lat, lon)
    var time_of_day = _get_time_of_day()
    var weather = _get_current_weather()

    var pool = CreatureDatabase.get_spawn_pool(biome, time_of_day, weather)
    if pool.is_empty():
        pool = CreatureDatabase.get_common_pool()

    return _weighted_random_select(pool)

func _determine_biome(lat: float, lon: float) -> String:
    # In production, this would query map data
    # For now, return default
    return "urban"

func _get_time_of_day() -> String:
    var hour = Time.get_time_dict_from_system().hour
    if hour >= 6 and hour < 18:
        return "day"
    else:
        return "night"

func _get_current_weather() -> String:
    # Would query weather API
    return "clear"

func _weighted_random_select(pool: Array) -> CreatureData:
    var total_weight = 0
    for entry in pool:
        total_weight += entry.weight

    var roll = randi() % total_weight
    var cumulative = 0

    for entry in pool:
        cumulative += entry.weight
        if roll < cumulative:
            return entry.creature

    return pool[0].creature if not pool.is_empty() else null

func _calculate_cp(creature: CreatureData) -> int:
    var player_level = PlayerManager.level
    var base_cp = creature.base_stats.attack + creature.base_stats.defense + creature.base_stats.stamina
    var level_mult = 0.5 + (player_level * 0.02)
    return int(base_cp * level_mult * randf_range(0.8, 1.2))

func remove_spawn(spawn_id: String) -> void:
    for spawn in active_spawns:
        if spawn.id == spawn_id:
            active_spawns.erase(spawn)
            creature_despawned.emit(spawn)
            break
```

### 4. Capture System

```gdscript
extends Node
class_name CaptureSystem

signal capture_started(creature: CreatureSpawn)
signal capture_attempt(success: bool, quality: String)
signal capture_complete(creature: CreatureSpawn)
signal creature_fled

var current_encounter: CreatureSpawn = null
var attempts_made: int = 0
var flee_chance: float = 0.1

const MAX_ATTEMPTS = 10
const THROW_QUALITY = {
    "miss": 0.0,
    "normal": 1.0,
    "nice": 1.15,
    "great": 1.5,
    "excellent": 1.85
}

func start_encounter(spawn: CreatureSpawn) -> void:
    current_encounter = spawn
    attempts_made = 0
    flee_chance = _calculate_base_flee_chance(spawn)
    capture_started.emit(spawn)

func attempt_capture(throw_quality: String, ball_type: String, berry_used: String) -> bool:
    if not current_encounter:
        return false

    attempts_made += 1

    var base_rate = _get_base_capture_rate(current_encounter)
    var ball_mult = _get_ball_multiplier(ball_type)
    var quality_mult = THROW_QUALITY.get(throw_quality, 1.0)
    var berry_mult = _get_berry_multiplier(berry_used)

    var final_rate = base_rate * ball_mult * quality_mult * berry_mult
    var roll = randf()

    var success = roll < final_rate

    capture_attempt.emit(success, throw_quality)

    if success:
        _complete_capture()
        return true
    else:
        if _check_flee():
            _creature_fled()
            return false

    if attempts_made >= MAX_ATTEMPTS:
        _creature_fled()

    return false

func _get_base_capture_rate(spawn: CreatureSpawn) -> float:
    var creature = CreatureDatabase.get_creature(spawn.creature_id)
    var base = creature.capture_rate  # 0.0 to 1.0

    # Adjust for CP
    var cp_factor = 1.0 - (spawn.combat_power / 5000.0) * 0.5
    cp_factor = clamp(cp_factor, 0.2, 1.0)

    return base * cp_factor

func _get_ball_multiplier(ball_type: String) -> float:
    match ball_type:
        "standard": return 1.0
        "great": return 1.5
        "ultra": return 2.0
        "master": return 255.0  # Guaranteed
        _: return 1.0

func _get_berry_multiplier(berry: String) -> float:
    match berry:
        "razz": return 1.5
        "golden_razz": return 2.5
        "silver_pinap": return 1.8
        _: return 1.0

func _check_flee() -> bool:
    flee_chance += 0.02  # Increase each attempt
    return randf() < flee_chance

func _calculate_base_flee_chance(spawn: CreatureSpawn) -> float:
    var creature = CreatureDatabase.get_creature(spawn.creature_id)
    return creature.flee_rate

func _complete_capture() -> void:
    var spawn = current_encounter
    current_encounter = null

    # Add to collection
    CollectionManager.add_creature(spawn)

    # Remove from world
    SpawnManager.remove_spawn(spawn.id)

    capture_complete.emit(spawn)

func _creature_fled() -> void:
    var spawn = current_encounter
    current_encounter = null

    SpawnManager.remove_spawn(spawn.id)
    creature_fled.emit()

func cancel_encounter() -> void:
    current_encounter = null
```

### 5. POI System

```gdscript
extends Node
class_name POIManager

signal poi_interacted(poi: POIData)
signal poi_cooldown_ended(poi_id: String)

var known_pois: Dictionary = {}  # id -> POIData
var poi_cooldowns: Dictionary = {}  # id -> cooldown_end_time

const INTERACTION_RANGE = 0.04  # 40 meters in km
const COOLDOWN_TIME = 300.0  # 5 minutes

func _ready() -> void:
    _load_poi_data()

func _load_poi_data() -> void:
    # Load from local storage or server
    var file = FileAccess.open("res://resources/poi_data/pois.json", FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        for poi_data in data.pois:
            var poi = POIData.new()
            poi.from_dict(poi_data)
            known_pois[poi.id] = poi

func get_pois_in_range(lat: float, lon: float, radius: float) -> Array[POIData]:
    var result: Array[POIData] = []
    for poi in known_pois.values():
        var distance = LocationManager.calculate_distance(lat, lon, poi.latitude, poi.longitude)
        if distance <= radius:
            result.append(poi)
    return result

func can_interact(poi_id: String) -> bool:
    var poi = known_pois.get(poi_id)
    if not poi:
        return false

    if not LocationManager.is_within_range(poi.latitude, poi.longitude, INTERACTION_RANGE):
        return false

    if poi_cooldowns.has(poi_id):
        if Time.get_unix_time_from_system() < poi_cooldowns[poi_id]:
            return false

    return true

func interact_with_poi(poi_id: String) -> Dictionary:
    if not can_interact(poi_id):
        return {"success": false, "error": "Cannot interact"}

    var poi = known_pois[poi_id]
    var rewards = _generate_rewards(poi)

    poi_cooldowns[poi_id] = Time.get_unix_time_from_system() + COOLDOWN_TIME

    # Schedule cooldown end notification
    var timer = get_tree().create_timer(COOLDOWN_TIME)
    timer.timeout.connect(func(): poi_cooldown_ended.emit(poi_id))

    poi_interacted.emit(poi)

    return {
        "success": true,
        "rewards": rewards
    }

func _generate_rewards(poi: POIData) -> Array:
    var rewards = []
    var reward_count = randi_range(3, 5)

    for i in range(reward_count):
        var item = _select_reward_item(poi.poi_type)
        rewards.append(item)

    return rewards

func _select_reward_item(poi_type: String) -> Dictionary:
    # Weight-based item selection
    var pool = _get_reward_pool(poi_type)
    var total_weight = 0
    for item in pool:
        total_weight += item.weight

    var roll = randi() % total_weight
    var cumulative = 0

    for item in pool:
        cumulative += item.weight
        if roll < cumulative:
            return {"id": item.id, "quantity": randi_range(1, item.max_quantity)}

    return {"id": "ball_standard", "quantity": 1}

func _get_reward_pool(poi_type: String) -> Array:
    match poi_type:
        "stop":
            return [
                {"id": "ball_standard", "weight": 50, "max_quantity": 3},
                {"id": "ball_great", "weight": 20, "max_quantity": 2},
                {"id": "potion", "weight": 20, "max_quantity": 2},
                {"id": "revive", "weight": 10, "max_quantity": 1}
            ]
        "gym":
            return [
                {"id": "ball_great", "weight": 30, "max_quantity": 3},
                {"id": "ball_ultra", "weight": 15, "max_quantity": 2},
                {"id": "potion_super", "weight": 25, "max_quantity": 2},
                {"id": "revive", "weight": 20, "max_quantity": 2},
                {"id": "rare_candy", "weight": 10, "max_quantity": 1}
            ]
        _:
            return [{"id": "ball_standard", "weight": 100, "max_quantity": 1}]

func get_cooldown_remaining(poi_id: String) -> float:
    if not poi_cooldowns.has(poi_id):
        return 0.0
    return max(0.0, poi_cooldowns[poi_id] - Time.get_unix_time_from_system())
```

---

## Data Classes

### Creature Spawn

```gdscript
class_name CreatureSpawn
extends RefCounted

var id: String
var creature_id: String
var latitude: float
var longitude: float
var spawn_time: float
var combat_power: int
```

### POI Data

```gdscript
class_name POIData
extends Resource

@export var id: String
@export var name: String
@export var poi_type: String  # "stop", "gym"
@export var latitude: float
@export var longitude: float
@export var image_url: String

func from_dict(data: Dictionary) -> void:
    id = data.get("id", "")
    name = data.get("name", "")
    poi_type = data.get("type", "stop")
    latitude = data.get("latitude", 0.0)
    longitude = data.get("longitude", 0.0)
    image_url = data.get("image", "")
```

### Owned Creature

```gdscript
class_name OwnedCreature
extends RefCounted

var id: String
var creature_id: String
var nickname: String
var combat_power: int
var ivs: Dictionary
var caught_location: Dictionary
var caught_time: float
var is_favorite: bool = false
```

---

## Scene Structure

```
Main
├── MapView
│   ├── MapTexture
│   ├── EntityContainer
│   │   ├── POIMarkers
│   │   └── CreatureMarkers
│   └── PlayerMarker
├── UI (CanvasLayer)
│   ├── MapOverlay
│   ├── Radar
│   ├── ProfileButton
│   └── MenuButtons
├── CaptureScreen (hidden)
│   ├── CreatureDisplay
│   ├── BallSelector
│   └── ThrowArea
└── Managers (Autoload)
    ├── LocationManager
    ├── SpawnManager
    ├── CollectionManager
    └── POIManager
```

---

## Testing Checklist

- [ ] Location updates work (or mock location)
- [ ] Spawns appear within radius
- [ ] Spawns despawn after timeout
- [ ] POI interaction works within range
- [ ] Cooldowns apply correctly
- [ ] Capture mechanics function
- [ ] Map markers update positions
- [ ] Distance calculations are accurate

---

*This document provides implementation patterns for location-based games in Godot 4.6 / 4.7. Note: Full GPS and AR functionality requires platform-specific plugins.*
