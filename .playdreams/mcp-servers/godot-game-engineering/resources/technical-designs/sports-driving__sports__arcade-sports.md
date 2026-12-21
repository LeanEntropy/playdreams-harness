# Arcade Sports Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides complete technical specifications for implementing arcade sports games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Player Controller](#3-player-controller)
4. [Ball/Object Physics](#4-ballobject-physics)
5. [Scoring System](#5-scoring-system)
6. [Power-up System](#6-power-up-system)
7. [AI Opponents](#7-ai-opponents)
8. [UI Implementation](#8-ui-implementation)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── main_menu.tscn
│   ├── match.tscn
│   ├── arena.tscn
│   └── components/
│       ├── player.tscn
│       ├── ball.tscn
│       ├── goal.tscn
│       └── power_up.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── match_manager.gd
│   │   └── input_manager.gd
│   ├── player/
│   │   ├── player_controller.gd
│   │   ├── player_abilities.gd
│   │   └── player_stats.gd
│   ├── ball/
│   │   ├── ball_controller.gd
│   │   └── ball_effects.gd
│   ├── match/
│   │   ├── score_manager.gd
│   │   ├── team_manager.gd
│   │   └── power_up_spawner.gd
│   └── ai/
│       └── ai_controller.gd
├── resources/
│   ├── characters/
│   └── arenas/
└── data/
    ├── characters.json
    └── arenas.json
```

### Scene Tree

```
Match
├── Arena
│   ├── Field
│   ├── Goals
│   ├── Boundaries
│   └── PowerUpSpawns
├── Teams
│   ├── TeamA
│   │   └── Players
│   └── TeamB
│       └── Players
├── Ball
├── MatchManager
├── Camera
└── UI
    ├── HUD
    └── Scoreboard
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal match_started
signal match_ended(winner: int)
signal goal_scored(team: int, scorer: Player)

enum GameState { MENU, MATCH, PAUSED, POST_MATCH }
enum Team { NONE = -1, BLUE = 0, RED = 1 }

var current_state: GameState = GameState.MENU
var player_data: Dictionary = {}

func start_match(arena: ArenaData, teams: Array) -> void:
    current_state = GameState.MATCH
    MatchManager.initialize(arena, teams)
    match_started.emit()

func end_match(winner: int) -> void:
    current_state = GameState.POST_MATCH
    match_ended.emit(winner)
```

### Match Manager

```gdscript
# match_manager.gd
extends Node

signal score_updated(team: int, score: int)
signal time_updated(time_remaining: float)
signal period_ended(period: int)

var teams: Array[TeamData] = []
var scores: Array[int] = [0, 0]
var match_time: float = 300.0  # 5 minutes
var time_remaining: float = 300.0
var current_period: int = 1
var total_periods: int = 2
var is_running: bool = false

var ball: Ball
var players: Array[Player] = []

func initialize(arena: ArenaData, team_data: Array) -> void:
    teams = team_data
    scores = [0, 0]
    time_remaining = match_time
    _spawn_players()
    _spawn_ball()

func _spawn_players() -> void:
    for i in range(teams.size()):
        var team = teams[i]
        var spawns = get_team_spawns(i)

        for j in range(team.players.size()):
            var player = preload("res://scenes/components/player.tscn").instantiate()
            player.initialize(team.players[j], i)
            player.global_position = spawns[j]
            players.append(player)
            $Teams.get_child(i).add_child(player)

func _spawn_ball() -> void:
    ball = preload("res://scenes/components/ball.tscn").instantiate()
    ball.global_position = Vector3.ZERO
    add_child(ball)

func _process(delta: float) -> void:
    if not is_running:
        return

    time_remaining -= delta
    time_updated.emit(time_remaining)

    if time_remaining <= 0:
        _end_period()

func start_match() -> void:
    is_running = true
    ball.reset_position()
    for player in players:
        player.enable_controls()

func pause_match() -> void:
    is_running = false
    for player in players:
        player.disable_controls()

func add_score(team: int, points: int, scorer: Player) -> void:
    scores[team] += points
    score_updated.emit(team, scores[team])
    GameManager.goal_scored.emit(team, scorer)
    _reset_after_goal()

func _reset_after_goal() -> void:
    pause_match()
    ball.reset_position()

    for player in players:
        player.reset_to_spawn()

    await get_tree().create_timer(2.0).timeout
    start_match()

func _end_period() -> void:
    pause_match()
    period_ended.emit(current_period)

    if current_period < total_periods:
        current_period += 1
        time_remaining = match_time
        _swap_sides()
        await get_tree().create_timer(3.0).timeout
        start_match()
    else:
        _end_match()

func _swap_sides() -> void:
    for player in players:
        player.swap_side()

func _end_match() -> void:
    var winner = GameManager.Team.NONE
    if scores[0] > scores[1]:
        winner = GameManager.Team.BLUE
    elif scores[1] > scores[0]:
        winner = GameManager.Team.RED

    GameManager.end_match(winner)

func get_team_spawns(team: int) -> Array[Vector3]:
    var arena = $Arena
    return arena.get_spawn_points(team)
```

---

## 3. Player Controller

### Player Controller

```gdscript
# player_controller.gd
class_name Player
extends CharacterBody3D

signal ball_collected
signal ball_released
signal special_activated

# Stats
var player_data: CharacterData
var team: int = 0

# Movement
var move_speed: float = 10.0
var sprint_speed: float = 15.0
var acceleration: float = 50.0
var rotation_speed: float = 10.0

# State
var has_ball: bool = false
var is_sprinting: bool = false
var can_act: bool = true
var controls_enabled: bool = false

# Special
var special_meter: float = 0.0
var max_special: float = 100.0

# Input
var move_input: Vector2 = Vector2.ZERO
var aim_direction: Vector3 = Vector3.FORWARD

@onready var ball_holder: Marker3D = $BallHolder
@onready var hitbox: Area3D = $Hitbox
@onready var model: Node3D = $Model

func _ready() -> void:
    hitbox.body_entered.connect(_on_body_entered)

func initialize(data: CharacterData, team_id: int) -> void:
    player_data = data
    team = team_id
    move_speed = data.speed * 2.0
    sprint_speed = data.speed * 3.0

func enable_controls() -> void:
    controls_enabled = true

func disable_controls() -> void:
    controls_enabled = false
    move_input = Vector2.ZERO

func _physics_process(delta: float) -> void:
    if not controls_enabled:
        return

    _handle_movement(delta)
    _handle_rotation(delta)

func _handle_movement(delta: float) -> void:
    var target_velocity = Vector3.ZERO

    if move_input.length() > 0.1:
        var direction = Vector3(move_input.x, 0, move_input.y).normalized()
        var speed = sprint_speed if is_sprinting else move_speed
        target_velocity = direction * speed

    velocity.x = move_toward(velocity.x, target_velocity.x, acceleration * delta)
    velocity.z = move_toward(velocity.z, target_velocity.z, acceleration * delta)

    move_and_slide()

func _handle_rotation(delta: float) -> void:
    if move_input.length() > 0.1:
        var target_angle = atan2(move_input.x, move_input.y)
        rotation.y = lerp_angle(rotation.y, target_angle, rotation_speed * delta)

func _input(event: InputEvent) -> void:
    if not controls_enabled:
        return

    # Movement
    move_input = Input.get_vector("move_left", "move_right", "move_up", "move_down")

    # Actions
    if Input.is_action_just_pressed("action_pass"):
        pass_ball()
    elif Input.is_action_just_pressed("action_shoot"):
        shoot_ball()
    elif Input.is_action_just_pressed("action_special"):
        activate_special()

    is_sprinting = Input.is_action_pressed("action_sprint")

func pass_ball() -> void:
    if not has_ball:
        return

    var target = _find_pass_target()
    if target:
        _release_ball(target.global_position, 15.0)

func shoot_ball() -> void:
    if not has_ball:
        return

    var goal_pos = MatchManager.get_opponent_goal(team).global_position
    _release_ball(goal_pos, 25.0)

func _release_ball(target_pos: Vector3, power: float) -> void:
    var ball = MatchManager.ball
    ball.release()

    var direction = (target_pos - ball.global_position).normalized()
    ball.kick(direction, power)

    has_ball = false
    ball_released.emit()

func _find_pass_target() -> Player:
    var teammates = MatchManager.players.filter(func(p): return p.team == team and p != self)
    var best_target: Player = null
    var best_score: float = -1

    for teammate in teammates:
        var direction = (teammate.global_position - global_position).normalized()
        var facing = -transform.basis.z

        var angle_score = facing.dot(direction)
        var distance = global_position.distance_to(teammate.global_position)
        var distance_score = 1.0 - (distance / 50.0)

        var score = angle_score * 0.6 + distance_score * 0.4
        if score > best_score:
            best_score = score
            best_target = teammate

    return best_target

func collect_ball(ball: Ball) -> void:
    has_ball = true
    ball.attach_to(ball_holder)
    ball_collected.emit()

func activate_special() -> void:
    if special_meter < max_special:
        return

    special_meter = 0.0
    _perform_special_move()
    special_activated.emit()

func _perform_special_move() -> void:
    # Override in character-specific scripts
    pass

func add_special_charge(amount: float) -> void:
    special_meter = minf(special_meter + amount, max_special)

func _on_body_entered(body: Node3D) -> void:
    if body is Ball and not has_ball:
        if body.can_be_collected():
            collect_ball(body)

func reset_to_spawn() -> void:
    var spawns = MatchManager.get_team_spawns(team)
    var index = MatchManager.players.filter(func(p): return p.team == team).find(self)
    global_position = spawns[index]
    velocity = Vector3.ZERO
    has_ball = false

func swap_side() -> void:
    global_position.x *= -1
    global_position.z *= -1
```

### Player Stats

```gdscript
# player_stats.gd
class_name CharacterData
extends Resource

@export var name: String
@export var speed: float = 5.0
@export var power: float = 5.0
@export var accuracy: float = 5.0
@export var defense: float = 5.0
@export var special_ability: String
@export var model: PackedScene
@export var portrait: Texture2D
```

---

## 4. Ball/Object Physics

### Ball Controller

```gdscript
# ball_controller.gd
class_name Ball
extends RigidBody3D

signal scored(team: int)
signal hit_surface

var is_held: bool = false
var holder: Player = null
var last_toucher: Player = null

var base_friction: float = 0.5
var air_drag: float = 0.02

@onready var trail: GPUParticles3D = $Trail
@onready var mesh: MeshInstance3D = $Mesh

func _ready() -> void:
    body_entered.connect(_on_body_entered)

func _physics_process(delta: float) -> void:
    if is_held and holder:
        global_position = holder.ball_holder.global_position
        linear_velocity = Vector3.ZERO
        return

    # Apply drag
    linear_velocity *= (1.0 - air_drag)

    # Update trail
    trail.emitting = linear_velocity.length() > 5.0

func kick(direction: Vector3, power: float) -> void:
    linear_velocity = direction * power
    angular_velocity = Vector3(randf_range(-5, 5), 0, randf_range(-5, 5))

func attach_to(holder_point: Marker3D) -> void:
    is_held = true
    holder = holder_point.get_parent()
    freeze = true

func release() -> void:
    is_held = false
    holder = null
    freeze = false

func can_be_collected() -> bool:
    return not is_held

func reset_position() -> void:
    global_position = Vector3(0, 1, 0)
    linear_velocity = Vector3.ZERO
    angular_velocity = Vector3.ZERO
    release()

func _on_body_entered(body: Node) -> void:
    if body is Player:
        last_toucher = body
    elif body.is_in_group("goal"):
        var team = body.get_meta("team")
        var scoring_team = 1 - team  # Opposite team scores
        scored.emit(scoring_team)
```

### Goal Detection

```gdscript
# goal.gd
class_name Goal
extends Area3D

signal goal_scored(scoring_team: int, ball: Ball)

@export var team: int = 0  # Team that defends this goal

func _ready() -> void:
    body_entered.connect(_on_body_entered)

func _on_body_entered(body: Node3D) -> void:
    if body is Ball:
        var scoring_team = 1 - team
        goal_scored.emit(scoring_team, body)
        MatchManager.add_score(scoring_team, _calculate_points(body), body.last_toucher)

func _calculate_points(ball: Ball) -> int:
    var base_points = 1

    # Bonus for distance
    var distance = ball.last_toucher.global_position.distance_to(global_position)
    if distance > 20:
        base_points += 1

    # Bonus for aerial
    if ball.global_position.y > 3:
        base_points += 1

    return base_points
```

---

## 5. Scoring System

### Score Manager

```gdscript
# score_manager.gd
class_name ScoreManager
extends Node

signal score_changed(team: int, new_score: int)
signal combo_achieved(team: int, combo: int)

var scores: Array[int] = [0, 0]
var combo_counts: Array[int] = [0, 0]
var last_scorer: Array[Player] = [null, null]

func add_score(team: int, points: int, scorer: Player) -> void:
    var final_points = points

    # Check for combo
    if last_scorer[team] == scorer:
        combo_counts[team] += 1
        if combo_counts[team] >= 3:
            final_points += 1
            combo_achieved.emit(team, combo_counts[team])
    else:
        combo_counts[team] = 1
        last_scorer[team] = scorer

    scores[team] += final_points
    score_changed.emit(team, scores[team])

    # Award special meter
    scorer.add_special_charge(30)

func reset() -> void:
    scores = [0, 0]
    combo_counts = [0, 0]
    last_scorer = [null, null]

func get_winner() -> int:
    if scores[0] > scores[1]:
        return 0
    elif scores[1] > scores[0]:
        return 1
    return -1  # Tie
```

---

## 6. Power-up System

### Power-up Spawner

```gdscript
# power_up_spawner.gd
class_name PowerUpSpawner
extends Node

signal power_up_spawned(power_up: PowerUp)
signal power_up_collected(power_up: PowerUp, player: Player)

var spawn_points: Array[Marker3D] = []
var active_power_ups: Array[PowerUp] = []
var spawn_timer: float = 0.0
var spawn_interval: float = 15.0

@export var power_up_types: Array[PackedScene] = []

func _ready() -> void:
    for child in get_children():
        if child is Marker3D:
            spawn_points.append(child)

func _process(delta: float) -> void:
    spawn_timer += delta
    if spawn_timer >= spawn_interval:
        spawn_timer = 0.0
        _try_spawn()

func _try_spawn() -> void:
    if active_power_ups.size() >= spawn_points.size():
        return

    var available_points = spawn_points.filter(func(p): return not _has_power_up_at(p))
    if available_points.is_empty():
        return

    var spawn_point = available_points.pick_random()
    var power_up_scene = power_up_types.pick_random()
    var power_up = power_up_scene.instantiate() as PowerUp

    power_up.global_position = spawn_point.global_position
    power_up.collected.connect(_on_power_up_collected.bind(power_up))

    add_child(power_up)
    active_power_ups.append(power_up)
    power_up_spawned.emit(power_up)

func _has_power_up_at(point: Marker3D) -> bool:
    for pu in active_power_ups:
        if pu.global_position.distance_to(point.global_position) < 1.0:
            return true
    return false

func _on_power_up_collected(player: Player, power_up: PowerUp) -> void:
    active_power_ups.erase(power_up)
    power_up_collected.emit(power_up, player)
```

### Power-up Base

```gdscript
# power_up.gd
class_name PowerUp
extends Area3D

signal collected(player: Player)

@export var duration: float = 5.0
@export var effect_name: String = "boost"

func _ready() -> void:
    body_entered.connect(_on_body_entered)
    _start_floating_animation()

func _start_floating_animation() -> void:
    var tween = create_tween().set_loops()
    tween.tween_property(self, "position:y", position.y + 0.5, 1.0)
    tween.tween_property(self, "position:y", position.y, 1.0)

func _on_body_entered(body: Node3D) -> void:
    if body is Player:
        apply_effect(body)
        collected.emit(body)
        queue_free()

func apply_effect(player: Player) -> void:
    # Override in subclasses
    pass
```

### Speed Boost Power-up

```gdscript
# speed_boost.gd
extends PowerUp

func _ready() -> void:
    super._ready()
    effect_name = "speed_boost"
    duration = 5.0

func apply_effect(player: Player) -> void:
    var original_speed = player.move_speed
    var original_sprint = player.sprint_speed

    player.move_speed *= 1.5
    player.sprint_speed *= 1.5

    # Visual effect
    var particles = preload("res://scenes/effects/speed_trail.tscn").instantiate()
    player.add_child(particles)

    await get_tree().create_timer(duration).timeout

    player.move_speed = original_speed
    player.sprint_speed = original_sprint
    particles.queue_free()
```

---

## 7. AI Opponents

### AI Controller

```gdscript
# ai_controller.gd
class_name AIController
extends Node

var player: Player
var state: AIState = AIState.IDLE
var target: Node3D = null

enum AIState { IDLE, CHASE_BALL, ATTACK, DEFEND, SUPPORT }

var reaction_time: float = 0.2
var decision_timer: float = 0.0

func _ready() -> void:
    player = get_parent() as Player

func _process(delta: float) -> void:
    if not player.controls_enabled:
        return

    decision_timer += delta
    if decision_timer >= reaction_time:
        decision_timer = 0.0
        _make_decision()

    _execute_state()

func _make_decision() -> void:
    var ball = MatchManager.ball

    if player.has_ball:
        state = AIState.ATTACK
    elif _should_chase_ball():
        state = AIState.CHASE_BALL
    elif _should_defend():
        state = AIState.DEFEND
    else:
        state = AIState.SUPPORT

func _should_chase_ball() -> bool:
    var ball = MatchManager.ball
    if ball.is_held:
        return false

    var my_distance = player.global_position.distance_to(ball.global_position)
    var teammates = MatchManager.players.filter(func(p): return p.team == player.team and p != player)

    for teammate in teammates:
        if teammate.global_position.distance_to(ball.global_position) < my_distance - 2:
            return false

    return true

func _should_defend() -> bool:
    var ball = MatchManager.ball
    if not ball.is_held:
        return false

    var ball_holder = ball.holder
    return ball_holder.team != player.team

func _execute_state() -> void:
    match state:
        AIState.IDLE:
            _idle_behavior()
        AIState.CHASE_BALL:
            _chase_ball_behavior()
        AIState.ATTACK:
            _attack_behavior()
        AIState.DEFEND:
            _defend_behavior()
        AIState.SUPPORT:
            _support_behavior()

func _idle_behavior() -> void:
    player.move_input = Vector2.ZERO

func _chase_ball_behavior() -> void:
    var ball = MatchManager.ball
    _move_towards(ball.global_position)

func _attack_behavior() -> void:
    var goal = MatchManager.get_opponent_goal(player.team)
    var goal_pos = goal.global_position

    var distance = player.global_position.distance_to(goal_pos)
    if distance < 15:
        player.shoot_ball()
    else:
        _move_towards(goal_pos)

func _defend_behavior() -> void:
    var ball = MatchManager.ball
    var our_goal = MatchManager.get_team_goal(player.team)

    var defend_pos = (ball.global_position + our_goal.global_position) / 2
    _move_towards(defend_pos)

func _support_behavior() -> void:
    var ball = MatchManager.ball
    var offset = Vector3(randf_range(-5, 5), 0, randf_range(-5, 5))
    _move_towards(ball.global_position + offset)

func _move_towards(target_pos: Vector3) -> void:
    var direction = (target_pos - player.global_position).normalized()
    player.move_input = Vector2(direction.x, direction.z)

    # Add some imprecision
    player.move_input += Vector2(randf_range(-0.1, 0.1), randf_range(-0.1, 0.1))
```

---

## 8. UI Implementation

### Match HUD

```gdscript
# match_hud.gd
extends Control

@onready var score_blue: Label = $Scores/Blue
@onready var score_red: Label = $Scores/Red
@onready var timer_label: Label = $Timer
@onready var special_bar: ProgressBar = $SpecialBar

var player: Player

func _ready() -> void:
    MatchManager.score_updated.connect(_on_score_updated)
    MatchManager.time_updated.connect(_on_time_updated)

func set_player(p: Player) -> void:
    player = p

func _process(delta: float) -> void:
    if player:
        special_bar.value = player.special_meter / player.max_special * 100

func _on_score_updated(team: int, score: int) -> void:
    if team == 0:
        score_blue.text = str(score)
        _animate_score(score_blue)
    else:
        score_red.text = str(score)
        _animate_score(score_red)

func _on_time_updated(time_remaining: float) -> void:
    var minutes = int(time_remaining) / 60
    var seconds = int(time_remaining) % 60
    timer_label.text = "%d:%02d" % [minutes, seconds]

    if time_remaining < 30:
        timer_label.modulate = Color.RED

func _animate_score(label: Label) -> void:
    var tween = create_tween()
    tween.tween_property(label, "scale", Vector2(1.5, 1.5), 0.1)
    tween.tween_property(label, "scale", Vector2.ONE, 0.2)
```

### Goal Celebration

```gdscript
# goal_celebration.gd
extends Control

@onready var label: Label = $Label
@onready var animation: AnimationPlayer = $Animation

func show_goal(team: int, points: int) -> void:
    label.text = "+%d" % points
    label.modulate = Color.BLUE if team == 0 else Color.RED

    visible = true
    animation.play("goal_scored")

    await animation.animation_finished
    visible = false
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Physics | 60 FPS |
| Player count | 8 |
| Ball updates | 120 Hz |
| AI decisions | 5 Hz |

### Networking Considerations

```gdscript
# For multiplayer, use interpolation
var server_position: Vector3
var interpolation_speed: float = 15.0

func _process(delta: float) -> void:
    if not is_local_player:
        global_position = global_position.lerp(server_position, interpolation_speed * delta)
```

---

*This technical design provides a complete foundation for implementing arcade sports games in Godot 4.6 / 4.7. Expand with specific sport rules, additional power-ups, and multiplayer networking based on your requirements.*
