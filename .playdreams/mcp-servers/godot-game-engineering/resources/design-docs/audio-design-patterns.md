# Audio Design Patterns

## Overview

Audio is a critical polish layer that transforms a functional game into an immersive experience. This document covers three key audio patterns: BPM-aware music with intro/loop transitions (WobbleWings), dynamic music stems (MentalRecord), and SFX variation with pitch randomization (WavePrototype, Mothinpurgatory).

## When to Use

- **Intro/Loop Music**: Games with looping background tracks that need seamless transitions
- **Dynamic Stems**: Games where music intensity should react to gameplay state
- **SFX Variation**: Any game with repetitive sound effects (footsteps, gunshots, impacts)

---

## Architecture: BPM-Aware Music System (WobbleWings)

WobbleWings uses a `LevelSong` Resource to define music tracks with precise intro-to-loop timing calculated from BPM and beat count.

### LevelSong Resource

```gdscript
class_name LevelSong extends Resource

@export var intro: AudioStream          # Intro segment
@export var loop: AudioStream           # Looping segment
@export var bpm: float = 120.0          # Beats per minute
@export var intro_beats: float = 8.0    # Number of beats in intro
@export var introDuration: float = -1.0 # Override duration (seconds)
```

### Intro-to-Loop Calculation

```gdscript
func _CalculateIntroDuration(bpm: float, intro_beats: float) -> float:
    return (intro_beats / bpm) * 60.0
```

| BPM | Intro Beats | Duration |
|-----|-------------|----------|
| 120 | 8 | 4.0s |
| 140 | 4 | 1.71s |
| 90 | 16 | 10.67s |

### Playback Flow

```gdscript
func _SetLevelSong(level: int) -> void:
    var level_song = levelSongs[level]
    streamIntro.stop()
    streamLoop.stop()

    streamIntro.stream = level_song.intro
    streamLoop.stream = level_song.loop

    # Calculate or use override
    if level_song.introDuration > 0:
        introTimer.wait_time = level_song.introDuration
    else:
        introTimer.wait_time = _CalculateIntroDuration(
            level_song.bpm, level_song.intro_beats
        )

    introTimer.start()
    streamIntro.play()
    await introTimer.timeout
    streamLoop.play()
```

### Key Points

- Two AudioStreamPlayer nodes: one for intro, one for loop
- Loop player starts exactly when intro timer expires
- Timer duration derived from BPM ensures beat-accurate transitions
- `introDuration` override available for non-BPM-based timing

---

## Architecture: Dynamic Music Stems (MentalRecord)

MentalRecord uses `AudioStreamSynchronized` to layer multiple stems (melody, bass, drums, ambient) that can be independently muted or mixed based on game state.

### Scene Setup

```
AudioManager (Autoload)
  +-- AudioStreamSynchronized
       +-- Stream 0: ambient_pad
       +-- Stream 1: bass_line
       +-- Stream 2: melody
       +-- Stream 3: percussion
```

### Stem Control

```gdscript
# Enable/disable stems based on game state
func set_stem_volume(stem_index: int, volume_db: float) -> void:
    audio_player.set_stream_volume(stem_index, volume_db)

# Crossfade between intensity levels
func set_intensity(level: int) -> void:
    match level:
        0:  # Exploration
            set_stem_volume(0, 0.0)    # Ambient: full
            set_stem_volume(1, -80.0)  # Bass: muted
            set_stem_volume(2, -80.0)  # Melody: muted
            set_stem_volume(3, -80.0)  # Percussion: muted
        1:  # Discovery
            set_stem_volume(0, 0.0)
            set_stem_volume(1, 0.0)    # Bass: on
            set_stem_volume(2, -80.0)
            set_stem_volume(3, -80.0)
        2:  # Tension
            set_stem_volume(0, 0.0)
            set_stem_volume(1, 0.0)
            set_stem_volume(2, 0.0)    # Melody: on
            set_stem_volume(3, 0.0)    # Percussion: on
```

### Synchronized Playback

All stems must have identical length and start simultaneously. `AudioStreamSynchronized` ensures they remain in sync regardless of frame timing.

---

## Architecture: SFX Variation (WavePrototype / Mothinpurgatory)

### Pitch Randomization (Mothinpurgatory)

```gdscript
func play_step_sfx() -> void:
    if footstep_sounds.is_empty():
        return

    # Avoid repeating the same sound consecutively
    var index = randi() % footstep_sounds.size()
    if footstep_sounds.size() > 1 and index == last_step:
        index = (index + 1) % footstep_sounds.size()
    last_step = index

    step_player.set_stream(footstep_sounds[index])
    step_player.pitch_scale = randf_range(0.93, 1.05)
    step_player.play()
```

### Key Techniques

1. **No-repeat selection**: Track the last played index and skip it
2. **Pitch variation**: `randf_range(0.93, 1.05)` gives subtle variation without sounding wrong
3. **Multiple samples**: 3-5 variations per sound effect is the sweet spot

### Volume Variation

```gdscript
# WavePrototype SFX manager
func play_sfx(sound_id: int) -> void:
    var player = get_available_player()
    player.stream = sounds[sound_id]
    player.pitch_scale = randf_range(0.9, 1.1)
    player.volume_db = randf_range(-2.0, 0.0)
    player.play()
```

---

## Audio Bus Architecture

### Standard 3-Bus Setup (DragonDragonFireFire)

```
Master
  +-- Music
  +-- Sound (SFX)
```

```gdscript
func apply_audio_settings():
    AudioServer.set_bus_volume_db(
        AudioServer.get_bus_index("Master"),
        linear_to_db(master_volume)
    )
    AudioServer.set_bus_volume_db(
        AudioServer.get_bus_index("Music"),
        linear_to_db(music_volume)
    )
    AudioServer.set_bus_volume_db(
        AudioServer.get_bus_index("Sound"),
        linear_to_db(sound_volume)
    )
```

### Highpass Filter for State Changes (MossyMarchDefense)

```gdscript
func _on_wave_start_button_pressed():
    Audio.toggle_highpass_filter(false)  # Full audio during wave

func _on_wave_ended():
    Audio.toggle_highpass_filter(true)   # Muffled audio between waves
```

This creates a subtle audio distinction between active gameplay and menu/waiting states.

---

## Audio Pooling (MobileBaseDefender)

For games with many simultaneous sounds (explosions, gunfire), an audio pool prevents creating/destroying AudioStreamPlayer nodes every frame.

### Pattern

```gdscript
# Pre-create a pool of AudioStreamPlayer nodes
var _pool: Array[AudioStreamPlayer] = []
var _pool_size: int = 16

func _ready():
    for i in _pool_size:
        var player = AudioStreamPlayer.new()
        add_child(player)
        _pool.append(player)

func play_sound(stream: AudioStream, volume_db: float = 0.0) -> void:
    for player in _pool:
        if not player.playing:
            player.stream = stream
            player.volume_db = volume_db
            player.play()
            return
    # Pool exhausted - skip sound (graceful degradation)
```

### Distance-Based Priority

For 2D/3D games, prioritize sounds closer to the player:

```gdscript
func play_spatial_sound(stream: AudioStream, position: Vector2) -> void:
    var distance = position.distance_to(player_position)
    if distance > max_hearing_distance:
        return  # Too far to hear
    var volume = linear_to_db(1.0 - (distance / max_hearing_distance))
    play_sound(stream, volume)
```

---

## Configuration

### Recommended Pitch Ranges

| Sound Type | Pitch Min | Pitch Max |
|-----------|-----------|-----------|
| Footsteps | 0.90 | 1.10 |
| UI clicks | 0.95 | 1.05 |
| Explosions | 0.85 | 1.15 |
| Gunshots | 0.92 | 1.08 |
| Ambient | 0.98 | 1.02 |

### Volume Slider Mapping

Always use `linear_to_db()` for volume sliders. Linear 0.0-1.0 maps perceptually better than raw dB values.

---

## Integration Notes

- **Mute toggle**: Use `AudioServer.set_bus_mute()` rather than setting volume to 0. This preserves the user's volume setting.
- **Web export**: AudioStreamPlayer autoplay may not work on web due to browser autoplay policies. Trigger first audio from a user interaction.
- **Scene transitions**: Stop or fade music before changing scenes. Orphaned AudioStreamPlayer nodes continue playing until garbage collected.
- **AudioStreamPlayer2D vs AudioStreamPlayer**: Use 2D for positioned sounds (footsteps, impacts), non-positional for music and UI.

## Common Pitfalls

1. **BPM-loop gap**: If the intro duration calculation is even slightly off, there will be a perceptible gap or overlap. Test with headphones.
2. **Too much pitch variation**: Pitch ranges wider than +/- 15% start sounding obviously wrong.
3. **No no-repeat logic**: Without tracking the last played sound, the same sample can play 3+ times in a row, sounding robotic.
4. **Linear volume controls**: Using raw linear values for volume creates a slider where most of the audible range is crammed into the first 20%. Always convert with `linear_to_db()`.
5. **Pool exhaustion**: When all pool slots are occupied, sounds are silently dropped. Size the pool based on maximum expected concurrent sounds.
