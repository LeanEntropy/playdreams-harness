# Stealth Game Metagame Technical Design (Godot 4.6 / 4.7)

> **Related:** See [mid-core__action__stealth.md](mid-core__action__stealth.md) for core gameplay systems, architecture, and scene tree.

## Overview

This document covers the metagame, scoring, and UI systems for a stealth game in Godot 4.6 / 4.7:

- Score manager with mission rating system
- Stealth HUD (detection meter, visibility indicator, alerts, objectives)
- Mission end score screen
- Interaction prompt display

---

## Score Manager (ScoreManager.gd - Autoload)

```gdscript
extends Node
class_name ScoreManagerClass

signal score_updated(category: String, value: int)
signal rating_calculated(rating: Enums.MissionRating)

var detections: int = 0
var kills: int = 0
var non_lethal_takedowns: int = 0
var bodies_found: int = 0
var alarms_triggered: int = 0
var objectives_completed: int = 0
var total_objectives: int = 0
var intel_collected: int = 0
var total_intel: int = 0
var mission_time: float = 0.0
var target_time: float = 600.0

var _is_tracking: bool = false

func start_tracking(level_config: LevelConfig) -> void:
    detections = 0
    kills = 0
    non_lethal_takedowns = 0
    bodies_found = 0
    alarms_triggered = 0
    objectives_completed = 0
    total_objectives = level_config.objectives.size()
    intel_collected = 0
    total_intel = level_config.intel_locations.size()
    target_time = float(level_config.target_time_seconds)
    mission_time = 0.0
    _is_tracking = true

func _process(delta: float) -> void:
    if _is_tracking:
        mission_time += delta

func record_detection() -> void:
    detections += 1
    score_updated.emit("detections", detections)

func record_kill() -> void:
    kills += 1
    score_updated.emit("kills", kills)

func record_non_lethal() -> void:
    non_lethal_takedowns += 1
    score_updated.emit("non_lethal", non_lethal_takedowns)

func record_body_found() -> void:
    bodies_found += 1
    score_updated.emit("bodies_found", bodies_found)

func record_alarm() -> void:
    alarms_triggered += 1
    score_updated.emit("alarms", alarms_triggered)

func record_objective_complete() -> void:
    objectives_completed += 1
    score_updated.emit("objectives", objectives_completed)

func record_intel() -> void:
    intel_collected += 1
    score_updated.emit("intel", intel_collected)

func calculate_final_score() -> Dictionary:
    _is_tracking = false
    var score: int = 0

    # Stealth bonus (max 1000)
    if detections == 0:
        score += 1000
    elif detections <= 2:
        score += 700
    elif detections <= 5:
        score += 400
    else:
        score += 100

    # No kills bonus (max 500)
    if kills == 0:
        score += 500
    elif kills <= 3:
        score += 200
    else:
        score += 50

    # Ghost bonus (max 500) - no bodies found
    if bodies_found == 0:
        score += 500
    elif bodies_found <= 2:
        score += 250
    else:
        score += 50

    # Speed bonus (max 300)
    if mission_time <= target_time * 0.5:
        score += 300
    elif mission_time <= target_time:
        score += 200
    elif mission_time <= target_time * 1.5:
        score += 100

    # Intel bonus (max 200)
    if total_intel > 0:
        score += int(200.0 * float(intel_collected) / float(total_intel))

    # Challenge bonus (max 300)
    if alarms_triggered == 0:
        score += 150
    if non_lethal_takedowns > 0 and kills == 0:
        score += 150

    var rating: Enums.MissionRating = _score_to_rating(score)
    rating_calculated.emit(rating)

    return {
        "total_score": score,
        "rating": rating,
        "detections": detections,
        "kills": kills,
        "non_lethal": non_lethal_takedowns,
        "bodies_found": bodies_found,
        "alarms": alarms_triggered,
        "objectives": objectives_completed,
        "intel": intel_collected,
        "time": mission_time
    }

func _score_to_rating(score: int) -> Enums.MissionRating:
    if score >= 2800:
        return Enums.MissionRating.SHADOW
    elif score >= 2200:
        return Enums.MissionRating.PROFESSIONAL
    elif score >= 1600:
        return Enums.MissionRating.EXPERT
    elif score >= 1000:
        return Enums.MissionRating.OPERATIVE
    elif score >= 500:
        return Enums.MissionRating.AGENT
    else:
        return Enums.MissionRating.ROOKIE
```

---

## Stealth HUD (StealthHUD.gd)

```gdscript
extends CanvasLayer
class_name StealthHUD

@onready var detection_meter: ProgressBar = $DetectionMeter
@onready var visibility_indicator: TextureRect = $VisibilityIndicator
@onready var alert_label: Label = $AlertLabel
@onready var objective_list: VBoxContainer = $ObjectiveList
@onready var gadget_display: HBoxContainer = $GadgetDisplay
@onready var mini_map: Control = $MiniMap
@onready var interaction_prompt: Label = $InteractionPrompt

var _detection_tween: Tween = null

func _ready() -> void:
    AlertManager.alert_level_changed.connect(_on_alert_changed)

func update_detection(level: float, max_level: float) -> void:
    detection_meter.value = (level / max_level) * 100.0

    # Colour coding
    var ratio: float = level / max_level
    if ratio < 0.25:
        detection_meter.modulate = Color.WHITE
    elif ratio < 0.5:
        detection_meter.modulate = Color.YELLOW
    elif ratio < 0.75:
        detection_meter.modulate = Color.ORANGE
    else:
        detection_meter.modulate = Color.RED
        _pulse_detection()

func update_visibility(visibility: float) -> void:
    # 0.0 = dark (hidden), 1.0 = bright (exposed)
    if visibility < 0.2:
        visibility_indicator.modulate = Color(0.2, 0.2, 0.4)  # Dark blue = safe
    elif visibility < 0.5:
        visibility_indicator.modulate = Color.YELLOW
    elif visibility < 0.8:
        visibility_indicator.modulate = Color.ORANGE
    else:
        visibility_indicator.modulate = Color.RED

func show_interaction_prompt(text: String) -> void:
    interaction_prompt.text = "[E] " + text
    interaction_prompt.visible = true

func hide_interaction_prompt() -> void:
    interaction_prompt.visible = false

func _on_alert_changed(new_level: Enums.AlertLevel) -> void:
    match new_level:
        Enums.AlertLevel.NORMAL:
            alert_label.text = ""
            alert_label.visible = false
        Enums.AlertLevel.CAUTION:
            alert_label.text = "CAUTION"
            alert_label.modulate = Color.YELLOW
            alert_label.visible = true
        Enums.AlertLevel.ALERT:
            alert_label.text = "ALERT"
            alert_label.modulate = Color.ORANGE
            alert_label.visible = true
        Enums.AlertLevel.HIGH_ALERT:
            alert_label.text = "HIGH ALERT"
            alert_label.modulate = Color.RED
            alert_label.visible = true
        Enums.AlertLevel.LOCKDOWN:
            alert_label.text = "LOCKDOWN"
            alert_label.modulate = Color.DARK_RED
            alert_label.visible = true

func _pulse_detection() -> void:
    if _detection_tween != null:
        _detection_tween.kill()
    _detection_tween = create_tween().set_loops()
    _detection_tween.tween_property(detection_meter, "modulate:a", 0.5, 0.3)
    _detection_tween.tween_property(detection_meter, "modulate:a", 1.0, 0.3)
```

---

## UI Scene Tree

```
UI (CanvasLayer)
+-- StealthHUD
|   +-- DetectionMeter (ProgressBar)
|   +-- VisibilityIndicator (TextureRect)
|   +-- AlertLabel (Label)
|   +-- ObjectiveTracker (VBoxContainer)
|   +-- GadgetDisplay (HBoxContainer)
|   +-- MiniMap (Control)
|   +-- InteractionPrompt (Label)
+-- PauseMenu (Control)
+-- ScoreScreen (Control)
```

---

## Mission Rating System

| Rating | Score Threshold | Description |
|--------|----------------|-------------|
| SHADOW (S+) | 2800+ | Perfect stealth, no kills, no bodies found |
| PROFESSIONAL (S) | 2200+ | Near-perfect stealth |
| EXPERT (A) | 1600+ | Minimal detections |
| OPERATIVE (B) | 1000+ | Some combat, mostly stealth |
| AGENT (C) | 500+ | Mixed approach |
| ROOKIE (D) | <500 | Heavy combat |

### Score Breakdown

| Category | Max Points | Criteria |
|----------|-----------|----------|
| Stealth Bonus | 1000 | 0 detections = 1000, <=2 = 700, <=5 = 400 |
| No Kills | 500 | 0 kills = 500, <=3 = 200 |
| Ghost | 500 | 0 bodies found = 500, <=2 = 250 |
| Speed | 300 | Under half target = 300, under target = 200 |
| Intel | 200 | Proportional to intel collected |
| Challenge | 300 | No alarms = 150, non-lethal only = 150 |

---

## Testing Checklist

### Scoring
- [ ] Score tracking starts when mission begins
- [ ] All score categories record correctly (detections, kills, etc.)
- [ ] Mission timer tracks accurately
- [ ] Final score calculation matches documented formula
- [ ] Rating thresholds produce correct rating labels
- [ ] Score screen displays all categories with correct values

### HUD
- [ ] Detection meter fills proportionally to guard detection level
- [ ] Detection meter changes colour at thresholds (white/yellow/orange/red)
- [ ] Detection meter pulses at high levels
- [ ] Visibility indicator reflects player's current light/stance visibility
- [ ] Alert label shows correct text and colour for each alert level
- [ ] Interaction prompt appears near interactable objects
- [ ] Interaction prompt hides when player moves away
- [ ] Objective tracker updates on objective completion
- [ ] Minimap shows correct guard positions and field of view

---

*This document covers metagame systems for stealth games in Godot 4.6 / 4.7. See the gameplay file for core systems, AI, detection, and environment interaction.*
