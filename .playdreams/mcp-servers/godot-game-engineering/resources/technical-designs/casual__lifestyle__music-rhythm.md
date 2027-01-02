# Music/Rhythm Technical Design Document (Godot 4.6 / 4.7)

> **Related:** See [casual__lifestyle__music-rhythm_metagame.md](casual__lifestyle__music-rhythm_metagame.md) for scoring, judgment display, grading, and combo systems.

## Overview

Technical specification for implementing rhythm games in Godot 4.6 / 4.7, covering:

- Audio synchronization and timing
- Note spawning and hit detection
- Chart loading and parsing
- Visual feedback systems

---

## Architecture

### Directory Structure

```
rhythm_game/
+-- config/
|   +-- game_config.tres
|   +-- timing_config.tres
+-- scripts/
|   +-- autoload/
|   |   +-- GameManager.gd
|   |   +-- AudioManager.gd
|   |   +-- ScoreManager.gd
|   +-- core/
|   |   +-- Conductor.gd        # Master timing
|   |   +-- ChartLoader.gd      # Load note data
|   |   +-- NoteSpawner.gd      # Spawn notes
|   +-- notes/
|   |   +-- BaseNote.gd
|   |   +-- TapNote.gd
|   |   +-- HoldNote.gd
|   |   +-- SlideNote.gd
|   +-- gameplay/
|   |   +-- Lane.gd
|   |   +-- HitDetector.gd
|   |   +-- JudgmentDisplay.gd
|   +-- ui/
+-- scenes/
+-- songs/                      # Song data
    +-- song_name/
        +-- song.ogg
        +-- chart.json
```

---

## Core Systems

### 1. Conductor (Master Timing)

```gdscript
extends Node
class_name Conductor

signal beat_hit(beat_number: int)
signal measure_hit(measure_number: int)
signal song_position_changed(position: float)

@export var bpm: float = 120.0
@export var beats_per_measure: int = 4
@export var audio_offset: float = 0.0  # Calibration offset

var song_position: float = 0.0  # Current position in seconds
var song_position_in_beats: float = 0.0
var sec_per_beat: float
var last_beat: int = -1
var is_playing: bool = false

@onready var audio_player: AudioStreamPlayer = $AudioStreamPlayer

func _ready() -> void:
    sec_per_beat = 60.0 / bpm

func _process(_delta: float) -> void:
    if not is_playing:
        return

    # Get precise audio position
    song_position = audio_player.get_playback_position() + audio_offset
    song_position_in_beats = song_position / sec_per_beat

    song_position_changed.emit(song_position)

    # Check for beat hits
    var current_beat = int(song_position_in_beats)
    if current_beat > last_beat:
        last_beat = current_beat
        beat_hit.emit(current_beat)

        if current_beat % beats_per_measure == 0:
            measure_hit.emit(current_beat / beats_per_measure)

func start_song(song_stream: AudioStream, song_bpm: float, offset: float = 0.0) -> void:
    bpm = song_bpm
    sec_per_beat = 60.0 / bpm
    audio_offset = offset

    audio_player.stream = song_stream
    audio_player.play()

    song_position = 0.0
    last_beat = -1
    is_playing = true

func stop_song() -> void:
    audio_player.stop()
    is_playing = false

func pause_song() -> void:
    audio_player.stream_paused = true
    is_playing = false

func resume_song() -> void:
    audio_player.stream_paused = false
    is_playing = true

func get_position_in_beats() -> float:
    return song_position_in_beats

func beats_to_seconds(beats: float) -> float:
    return beats * sec_per_beat

func seconds_to_beats(seconds: float) -> float:
    return seconds / sec_per_beat
```

### 2. Chart Loader

```gdscript
extends Node
class_name ChartLoader

class ChartData:
    var song_name: String
    var artist: String
    var bpm: float
    var audio_file: String
    var notes: Array[NoteData]
    var difficulty: int

class NoteData:
    var time: float  # In beats
    var lane: int
    var type: int    # 0=tap, 1=hold, 2=slide
    var duration: float  # For hold notes
    var direction: int   # For slide notes

static func load_chart(path: String) -> ChartData:
    var file = FileAccess.open(path, FileAccess.READ)
    if not file:
        push_error("Could not open chart: " + path)
        return null

    var json = JSON.new()
    var error = json.parse(file.get_as_text())
    if error != OK:
        push_error("JSON parse error: " + json.get_error_message())
        return null

    var data = json.data
    var chart = ChartData.new()

    chart.song_name = data.get("song_name", "Unknown")
    chart.artist = data.get("artist", "Unknown")
    chart.bpm = data.get("bpm", 120.0)
    chart.audio_file = data.get("audio_file", "")
    chart.difficulty = data.get("difficulty", 1)

    chart.notes = []
    for note_dict in data.get("notes", []):
        var note = NoteData.new()
        note.time = note_dict.get("time", 0.0)
        note.lane = note_dict.get("lane", 0)
        note.type = note_dict.get("type", 0)
        note.duration = note_dict.get("duration", 0.0)
        note.direction = note_dict.get("direction", 0)
        chart.notes.append(note)

    # Sort notes by time
    chart.notes.sort_custom(func(a, b): return a.time < b.time)

    return chart
```

### Chart JSON Format

```json
{
    "song_name": "Example Song",
    "artist": "Artist Name",
    "bpm": 140,
    "audio_file": "song.ogg",
    "difficulty": 3,
    "notes": [
        {"time": 0.0, "lane": 0, "type": 0},
        {"time": 1.0, "lane": 1, "type": 0},
        {"time": 2.0, "lane": 2, "type": 1, "duration": 2.0},
        {"time": 4.0, "lane": 0, "type": 2, "direction": 1}
    ]
}
```

### 3. Note Spawner

```gdscript
extends Node2D
class_name NoteSpawner

signal note_spawned(note: BaseNote)

@export var note_scenes: Dictionary = {}  # type -> PackedScene
@export var spawn_ahead_beats: float = 4.0  # How far ahead to spawn
@export var lane_positions: Array[float] = []

var chart: ChartLoader.ChartData
var next_note_index: int = 0
var conductor: Conductor

func initialize(chart_data: ChartLoader.ChartData, conductor_ref: Conductor) -> void:
    chart = chart_data
    conductor = conductor_ref
    next_note_index = 0

func _process(_delta: float) -> void:
    if chart == null or not conductor.is_playing:
        return

    var current_beat = conductor.get_position_in_beats()
    var spawn_threshold = current_beat + spawn_ahead_beats

    # Spawn notes that are within threshold
    while next_note_index < chart.notes.size():
        var note_data = chart.notes[next_note_index]

        if note_data.time > spawn_threshold:
            break  # No more notes to spawn yet

        _spawn_note(note_data)
        next_note_index += 1

func _spawn_note(note_data: ChartLoader.NoteData) -> void:
    var scene_key = str(note_data.type)
    if not note_scenes.has(scene_key):
        scene_key = "0"  # Default to tap

    var note: BaseNote = note_scenes[scene_key].instantiate()

    note.lane = note_data.lane
    note.target_beat = note_data.time
    note.duration = note_data.duration
    note.direction = note_data.direction

    # Position based on lane
    if note_data.lane < lane_positions.size():
        note.position.x = lane_positions[note_data.lane]

    add_child(note)
    note_spawned.emit(note)
```

### 4. Base Note

```gdscript
extends Area2D
class_name BaseNote

signal hit(judgment: int)
signal missed

@export var fall_speed: float = 400.0  # Pixels per beat

var lane: int = 0
var target_beat: float = 0.0
var duration: float = 0.0
var direction: int = 0
var is_active: bool = true
var was_hit: bool = false

@onready var sprite: Sprite2D = $Sprite2D

func _physics_process(delta: float) -> void:
    if not is_active:
        return

    # Move toward judgment line
    var conductor = get_node("/root/Main/Conductor") as Conductor
    var current_beat = conductor.get_position_in_beats()
    var beats_until_hit = target_beat - current_beat

    # Position based on time until hit
    position.y = beats_until_hit * fall_speed

    # Check if passed judgment line
    if beats_until_hit < -get_miss_window():
        _on_missed()

func get_timing_difference() -> float:
    var conductor = get_node("/root/Main/Conductor") as Conductor
    var current_beat = conductor.get_position_in_beats()
    return abs(target_beat - current_beat) * conductor.sec_per_beat * 1000  # In milliseconds

func try_hit() -> int:
    if not is_active or was_hit:
        return -1

    var timing_diff = get_timing_difference()
    var judgment = _calculate_judgment(timing_diff)

    if judgment >= 0:
        was_hit = true
        is_active = false
        hit.emit(judgment)
        _play_hit_effect(judgment)
        queue_free()

    return judgment

func _calculate_judgment(timing_ms: float) -> int:
    # 0 = Perfect, 1 = Great, 2 = Good, 3 = Bad, -1 = Miss
    if timing_ms <= 25:
        return 0  # Perfect
    elif timing_ms <= 50:
        return 1  # Great
    elif timing_ms <= 100:
        return 2  # Good
    elif timing_ms <= 150:
        return 3  # Bad
    else:
        return -1  # Miss

func get_miss_window() -> float:
    # Return miss window in beats
    var conductor = get_node("/root/Main/Conductor") as Conductor
    return 0.2 / conductor.sec_per_beat  # 200ms in beats

func _on_missed() -> void:
    is_active = false
    missed.emit()
    _play_miss_effect()
    queue_free()

func _play_hit_effect(judgment: int) -> void:
    # Spawn hit effect at position
    var effect = preload("res://scenes/effects/HitEffect.tscn").instantiate()
    effect.position = global_position
    effect.set_judgment(judgment)
    get_parent().add_child(effect)

func _play_miss_effect() -> void:
    var effect = preload("res://scenes/effects/MissEffect.tscn").instantiate()
    effect.position = global_position
    get_parent().add_child(effect)
```

### 5. Hold Note

```gdscript
extends BaseNote
class_name HoldNote

signal hold_released(held_duration: float, total_duration: float)

var is_being_held: bool = false
var hold_start_time: float = 0.0
var held_duration: float = 0.0

@onready var hold_body: Sprite2D = $HoldBody
@onready var hold_tail: Sprite2D = $HoldTail

func _ready() -> void:
    _update_hold_visual()

func _physics_process(delta: float) -> void:
    super._physics_process(delta)

    if is_being_held:
        var conductor = get_node("/root/Main/Conductor") as Conductor
        held_duration = conductor.song_position - hold_start_time

        # Update hold visual
        _update_hold_progress()

        # Check if hold completed
        if held_duration >= duration * conductor.sec_per_beat:
            _complete_hold()

func _update_hold_visual() -> void:
    var conductor = get_node("/root/Main/Conductor") as Conductor
    var hold_length = duration * fall_speed
    hold_body.scale.y = hold_length / hold_body.texture.get_height()
    hold_tail.position.y = -hold_length

func _update_hold_progress() -> void:
    var conductor = get_node("/root/Main/Conductor") as Conductor
    var total_duration_sec = duration * conductor.sec_per_beat
    var progress = held_duration / total_duration_sec

    # Visual feedback for hold progress
    hold_body.modulate = Color(1, 1, 1, 1 - progress * 0.5)

func start_hold() -> int:
    var judgment = try_hit()
    if judgment >= 0:
        is_being_held = true
        hold_start_time = get_node("/root/Main/Conductor").song_position
        was_hit = true
        is_active = true  # Keep active for hold
    return judgment

func release_hold() -> void:
    if is_being_held:
        is_being_held = false
        var conductor = get_node("/root/Main/Conductor") as Conductor
        var total_duration_sec = duration * conductor.sec_per_beat
        hold_released.emit(held_duration, total_duration_sec)

        if held_duration >= total_duration_sec * 0.8:
            # Good hold
            _complete_hold()
        else:
            # Released early
            _early_release()

func _complete_hold() -> void:
    is_active = false
    queue_free()

func _early_release() -> void:
    is_active = false
    missed.emit()
    queue_free()
```

### 6. Hit Detector

```gdscript
extends Node
class_name HitDetector

signal note_hit(lane: int, judgment: int)
signal note_missed(lane: int)
signal hold_started(lane: int)
signal hold_released(lane: int)

@export var lane_count: int = 4
@export var input_actions: Array[String] = ["lane_0", "lane_1", "lane_2", "lane_3"]

var notes_in_lanes: Array[Array] = []  # Array of arrays, one per lane
var held_notes: Array[BaseNote] = []   # Currently held notes

func _ready() -> void:
    for i in range(lane_count):
        notes_in_lanes.append([])
        held_notes.append(null)

func register_note(note: BaseNote) -> void:
    notes_in_lanes[note.lane].append(note)
    note.tree_exited.connect(_on_note_removed.bind(note))
    note.missed.connect(_on_note_missed.bind(note))

func _on_note_removed(note: BaseNote) -> void:
    notes_in_lanes[note.lane].erase(note)

func _on_note_missed(note: BaseNote) -> void:
    note_missed.emit(note.lane)

func _input(event: InputEvent) -> void:
    for i in range(lane_count):
        if i >= input_actions.size():
            continue

        var action = input_actions[i]

        if event.is_action_pressed(action):
            _try_hit_lane(i)
        elif event.is_action_released(action):
            _release_lane(i)

func _try_hit_lane(lane: int) -> void:
    if notes_in_lanes[lane].is_empty():
        return

    var note = notes_in_lanes[lane][0]

    if note is HoldNote:
        var judgment = note.start_hold()
        if judgment >= 0:
            held_notes[lane] = note
            hold_started.emit(lane)
            note_hit.emit(lane, judgment)
    else:
        var judgment = note.try_hit()
        if judgment >= 0:
            note_hit.emit(lane, judgment)

func _release_lane(lane: int) -> void:
    if held_notes[lane] != null:
        held_notes[lane].release_hold()
        held_notes[lane] = null
        hold_released.emit(lane)
```

---

## Configuration

### Timing Config

```gdscript
extends Resource
class_name TimingConfig

@export var perfect_window: float = 25.0  # ms
@export var great_window: float = 50.0
@export var good_window: float = 100.0
@export var bad_window: float = 150.0

@export var audio_offset: float = 0.0
@export var visual_offset: float = 0.0

@export var spawn_ahead_beats: float = 4.0
@export var note_speed: float = 400.0  # Pixels per beat
```

---

## Scene Structure

```
Main
+-- Conductor
+-- NoteSpawner
+-- Lanes
|   +-- Lane0
|   +-- Lane1
|   +-- Lane2
|   +-- Lane3
+-- HitDetector
+-- JudgmentLine (visual reference)
+-- JudgmentDisplay
+-- UI
    +-- ScoreLabel
    +-- ComboLabel
    +-- HealthBar
```

---

## Testing Checklist

- [ ] Notes sync with audio
- [ ] All timing windows work correctly
- [ ] Hold notes complete correctly
- [ ] Miss detection works
- [ ] Visual feedback is clear

---

## Common Pitfalls

1. **Audio Desync**: Use `get_playback_position()` not delta accumulation
2. **Frame Rate Issues**: Use physics_process for timing
3. **Input Lag**: Process input immediately, not buffered
4. **Hold Notes**: Track state separately from regular notes
5. **Chart Sorting**: Always sort notes by time

---

*This document provides core gameplay implementation patterns for rhythm games in Godot 4.6 / 4.7.*
