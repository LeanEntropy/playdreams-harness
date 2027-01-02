# Realistic Sports Technical Design Document

> **Related:** See [sports-driving__sports__realistic-sports_metagame.md](sports-driving__sports__realistic-sports_metagame.md) for UI, progression, economy, and metagame systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides technical specifications for implementing simulation sports games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Player System](#3-player-system)
4. [Match Engine](#4-match-engine)
5. [Tactics System](#5-tactics-system)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── main_menu.tscn
│   ├── match.tscn
│   ├── career.tscn
│   └── components/
│       ├── player.tscn
│       ├── ball.tscn
│       ├── stadium.tscn
│       └── goalkeeper.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── match_engine.gd
│   │   └── database.gd
│   ├── player/
│   │   ├── field_player.gd
│   │   ├── goalkeeper.gd
│   │   ├── player_attributes.gd
│   │   └── player_ai.gd
│   ├── match/
│   │   ├── match_controller.gd
│   │   ├── tactics_manager.gd
│   │   ├── referee.gd
│   │   └── ball_physics.gd
│   ├── career/
│   │   ├── career_manager.gd
│   │   ├── transfer_market.gd
│   │   └── youth_academy.gd
│   └── presentation/
│       ├── commentary.gd
│       └── replay_system.gd
├── resources/
│   ├── players/
│   ├── teams/
│   └── stadiums/
└── data/
    ├── players.json
    ├── teams.json
    └── commentary.json
```

### Scene Tree

```
Match
├── Stadium
│   ├── Pitch
│   ├── Goals
│   └── Crowd
├── Teams
│   ├── HomeTeam
│   │   └── Players (11)
│   └── AwayTeam
│       └── Players (11)
├── Ball
├── MatchEngine
│   ├── Referee
│   └── TacticsManager
├── Presentation
│   ├── Commentary
│   └── Cameras
└── UI
    ├── MatchHUD
    └── PauseMenu
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal match_started(home: TeamData, away: TeamData)
signal match_ended(result: MatchResult)
signal goal_scored(team: int, scorer: PlayerData)

enum MatchState { PRE_MATCH, PLAYING, HALFTIME, FINISHED }

var current_match_state: MatchState = MatchState.PRE_MATCH
var database: Database

func _ready() -> void:
    database = Database.new()
    database.load_all()

func start_match(home_team: TeamData, away_team: TeamData, settings: MatchSettings) -> void:
    MatchEngine.initialize(home_team, away_team, settings)
    match_started.emit(home_team, away_team)

func end_match(result: MatchResult) -> void:
    current_match_state = MatchState.FINISHED
    match_ended.emit(result)
```

### Database System

```gdscript
# database.gd
class_name Database
extends Node

var players: Dictionary = {}  # id -> PlayerData
var teams: Dictionary = {}    # id -> TeamData
var leagues: Dictionary = {}  # id -> LeagueData

func load_all() -> void:
    _load_players()
    _load_teams()
    _load_leagues()

func _load_players() -> void:
    var file = FileAccess.open("res://data/players.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            for player_data in json.data["players"]:
                var player = PlayerData.new()
                player.from_json(player_data)
                players[player.id] = player

func _load_teams() -> void:
    var file = FileAccess.open("res://data/teams.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            for team_data in json.data["teams"]:
                var team = TeamData.new()
                team.from_json(team_data)
                teams[team.id] = team

func get_player(id: int) -> PlayerData:
    return players.get(id)

func get_team(id: int) -> TeamData:
    return teams.get(id)

func get_players_by_team(team_id: int) -> Array[PlayerData]:
    var result: Array[PlayerData] = []
    for player in players.values():
        if player.team_id == team_id:
            result.append(player)
    return result
```

---

## 3. Player System

### Player Data

```gdscript
# player_data.gd
class_name PlayerData
extends Resource

@export var id: int
@export var name: String
@export var team_id: int
@export var position: String  # GK, CB, LB, RB, CM, CAM, LW, RW, ST
@export var nationality: String
@export var age: int
@export var overall: int

# Attributes (0-99)
@export var pace: int
@export var shooting: int
@export var passing: int
@export var dribbling: int
@export var defending: int
@export var physical: int

# Detailed attributes
@export var attributes: Dictionary = {
    "acceleration": 50,
    "sprint_speed": 50,
    "positioning": 50,
    "finishing": 50,
    "shot_power": 50,
    "long_shots": 50,
    "volleys": 50,
    "penalties": 50,
    "vision": 50,
    "crossing": 50,
    "free_kick": 50,
    "short_passing": 50,
    "long_passing": 50,
    "curve": 50,
    "agility": 50,
    "balance": 50,
    "reactions": 50,
    "ball_control": 50,
    "composure": 50,
    "interceptions": 50,
    "heading": 50,
    "marking": 50,
    "standing_tackle": 50,
    "sliding_tackle": 50,
    "jumping": 50,
    "stamina": 50,
    "strength": 50,
    "aggression": 50
}

func from_json(data: Dictionary) -> void:
    id = data.get("id", 0)
    name = data.get("name", "")
    team_id = data.get("team_id", 0)
    position = data.get("position", "CM")
    nationality = data.get("nationality", "")
    age = data.get("age", 20)

    if data.has("attributes"):
        attributes = data["attributes"]

    _calculate_face_stats()

func _calculate_face_stats() -> void:
    pace = int((attributes["acceleration"] + attributes["sprint_speed"]) / 2)
    shooting = int((attributes["positioning"] + attributes["finishing"] +
                   attributes["shot_power"] + attributes["long_shots"]) / 4)
    passing = int((attributes["vision"] + attributes["crossing"] +
                  attributes["short_passing"] + attributes["long_passing"]) / 4)
    dribbling = int((attributes["agility"] + attributes["balance"] +
                    attributes["ball_control"] + attributes["composure"]) / 4)
    defending = int((attributes["interceptions"] + attributes["marking"] +
                    attributes["standing_tackle"] + attributes["sliding_tackle"]) / 4)
    physical = int((attributes["jumping"] + attributes["stamina"] +
                   attributes["strength"] + attributes["aggression"]) / 4)

    overall = int((pace + shooting + passing + dribbling + defending + physical) / 6)

func get_attribute(attr_name: String) -> int:
    return attributes.get(attr_name, 50)
```

### Field Player Controller

```gdscript
# field_player.gd
class_name FieldPlayer
extends CharacterBody3D

signal ball_received
signal pass_made(target: FieldPlayer)
signal shot_taken

var player_data: PlayerData
var team_id: int
var is_controlled: bool = false
var has_ball: bool = false

# Movement
var base_speed: float = 5.0
var sprint_modifier: float = 1.5
var current_stamina: float = 100.0
var max_stamina: float = 100.0

# State
var current_action: String = "idle"
var target_position: Vector3

# Input
var move_direction: Vector3 = Vector3.ZERO
var is_sprinting: bool = false

@onready var model: Node3D = $Model
@onready var ball_holder: Marker3D = $BallHolder
@onready var hitbox: Area3D = $Hitbox

func initialize(data: PlayerData, team: int) -> void:
    player_data = data
    team_id = team
    _calculate_stats()

func _calculate_stats() -> void:
    base_speed = 3.0 + (player_data.get_attribute("sprint_speed") / 100.0) * 4.0
    max_stamina = 50.0 + player_data.get_attribute("stamina")
    current_stamina = max_stamina

func _physics_process(delta: float) -> void:
    if is_controlled:
        _handle_player_input(delta)
    else:
        _handle_ai(delta)

    _update_stamina(delta)
    _apply_movement(delta)

func _handle_player_input(delta: float) -> void:
    var input = Input.get_vector("move_left", "move_right", "move_up", "move_down")
    move_direction = Vector3(input.x, 0, input.y).normalized()

    is_sprinting = Input.is_action_pressed("sprint") and current_stamina > 0

    if Input.is_action_just_pressed("pass"):
        _attempt_pass()
    elif Input.is_action_just_pressed("shoot"):
        _attempt_shot()
    elif Input.is_action_just_pressed("tackle"):
        _attempt_tackle()

func _handle_ai(delta: float) -> void:
    var ai_decision = TacticsManager.get_player_action(self)
    move_direction = ai_decision.direction
    target_position = ai_decision.target

    if ai_decision.action == "pass" and has_ball:
        _attempt_pass()
    elif ai_decision.action == "shoot" and has_ball:
        _attempt_shot()

func _apply_movement(delta: float) -> void:
    var speed = base_speed
    if is_sprinting:
        speed *= sprint_modifier

    velocity = move_direction * speed

    # Face direction of movement
    if move_direction.length() > 0.1:
        var target_rotation = atan2(move_direction.x, move_direction.z)
        rotation.y = lerp_angle(rotation.y, target_rotation, 10.0 * delta)

    move_and_slide()

func _update_stamina(delta: float) -> void:
    if is_sprinting and move_direction.length() > 0.1:
        current_stamina -= 20.0 * delta
    else:
        var recovery_rate = 5.0 + (player_data.get_attribute("stamina") / 100.0) * 10.0
        current_stamina = minf(current_stamina + recovery_rate * delta, max_stamina)

    current_stamina = maxf(current_stamina, 0)

func _attempt_pass() -> void:
    if not has_ball:
        return

    var target = _find_best_pass_target()
    if target:
        var ball = MatchEngine.ball
        var direction = (target.global_position - global_position).normalized()
        var power = _calculate_pass_power(target)
        var accuracy = _calculate_pass_accuracy()

        ball.kick(direction, power, accuracy)
        _release_ball()
        pass_made.emit(target)

func _find_best_pass_target() -> FieldPlayer:
    var teammates = MatchEngine.get_teammates(self)
    var best_target: FieldPlayer = null
    var best_score: float = -1

    for teammate in teammates:
        var score = _evaluate_pass_option(teammate)
        if score > best_score:
            best_score = score
            best_target = teammate

    return best_target

func _evaluate_pass_option(target: FieldPlayer) -> float:
    var distance = global_position.distance_to(target.global_position)
    var angle_to_goal = _get_angle_to_goal(target)
    var is_marked = TacticsManager.is_player_marked(target)

    var score = 0.0
    score += (1.0 - distance / 50.0) * 0.3  # Closer is better
    score += angle_to_goal * 0.4  # Better angle to goal
    score += (1.0 if not is_marked else 0.0) * 0.3  # Unmarked is better

    return score

func _calculate_pass_power(target: FieldPlayer) -> float:
    var distance = global_position.distance_to(target.global_position)
    var base_power = 10.0 + (distance / 50.0) * 20.0
    var power_modifier = player_data.get_attribute("short_passing") / 100.0 * 0.3 + 0.7
    return base_power * power_modifier

func _calculate_pass_accuracy() -> float:
    var passing_skill = player_data.get_attribute("short_passing")
    return 0.5 + (passing_skill / 100.0) * 0.5

func _attempt_shot() -> void:
    if not has_ball:
        return

    var goal_position = MatchEngine.get_opponent_goal(team_id).global_position
    var direction = (goal_position - global_position).normalized()

    var power = _calculate_shot_power()
    var accuracy = _calculate_shot_accuracy()

    var ball = MatchEngine.ball
    ball.kick(direction, power, accuracy, true)
    _release_ball()
    shot_taken.emit()

func _calculate_shot_power() -> float:
    var power_attr = player_data.get_attribute("shot_power")
    return 15.0 + (power_attr / 100.0) * 20.0

func _calculate_shot_accuracy() -> float:
    var finishing = player_data.get_attribute("finishing")
    var composure = player_data.get_attribute("composure")
    return ((finishing + composure) / 200.0) * 0.6 + 0.4

func _attempt_tackle() -> void:
    if has_ball:
        return

    var tackle_skill = player_data.get_attribute("standing_tackle")
    var success_chance = tackle_skill / 100.0

    # Find nearest opponent with ball
    var target = MatchEngine.get_ball_carrier()
    if target and global_position.distance_to(target.global_position) < 2.0:
        if randf() < success_chance:
            target._lose_ball()
            _collect_ball()

func _collect_ball() -> void:
    has_ball = true
    MatchEngine.ball.attach_to(ball_holder)
    ball_received.emit()

func _release_ball() -> void:
    has_ball = false

func _lose_ball() -> void:
    has_ball = false
    MatchEngine.ball.detach()

func _get_angle_to_goal(player: FieldPlayer) -> float:
    var goal_pos = MatchEngine.get_opponent_goal(team_id).global_position
    var direction_to_goal = (goal_pos - player.global_position).normalized()
    var player_facing = -player.transform.basis.z
    return (direction_to_goal.dot(player_facing) + 1.0) / 2.0

func get_fatigue_level() -> float:
    return 1.0 - (current_stamina / max_stamina)
```

### Goalkeeper Controller

```gdscript
# goalkeeper.gd
class_name Goalkeeper
extends FieldPlayer

var dive_direction: Vector3 = Vector3.ZERO
var is_diving: bool = false
var dive_cooldown: float = 0.0

const DIVE_DURATION: float = 1.0
const DIVE_SPEED: float = 8.0

func _physics_process(delta: float) -> void:
    if is_diving:
        _process_dive(delta)
    else:
        super._physics_process(delta)

    dive_cooldown = maxf(0, dive_cooldown - delta)

func _handle_player_input(delta: float) -> void:
    super._handle_player_input(delta)

    if Input.is_action_just_pressed("dive_left"):
        _start_dive(Vector3.LEFT)
    elif Input.is_action_just_pressed("dive_right"):
        _start_dive(Vector3.RIGHT)

func _handle_ai(delta: float) -> void:
    var ball = MatchEngine.ball

    # Position between ball and goal
    var goal_pos = MatchEngine.get_team_goal(team_id).global_position
    var ball_pos = ball.global_position

    var ideal_pos = goal_pos + (ball_pos - goal_pos).normalized() * 3.0
    ideal_pos.y = 0

    move_direction = (ideal_pos - global_position).normalized()

    # Dive decision
    if ball.is_shot and _should_dive(ball):
        var dive_dir = _calculate_dive_direction(ball)
        _start_dive(dive_dir)

func _should_dive(ball: Ball) -> bool:
    if is_diving or dive_cooldown > 0:
        return false

    var distance = global_position.distance_to(ball.global_position)
    var ball_speed = ball.linear_velocity.length()

    return distance < 15.0 and ball_speed > 10.0

func _calculate_dive_direction(ball: Ball) -> Vector3:
    var ball_trajectory = ball.linear_velocity.normalized()
    var to_ball = (ball.global_position - global_position).normalized()

    # Predict where ball will cross goal line
    var time_to_goal = _estimate_time_to_goal(ball)
    var predicted_pos = ball.global_position + ball.linear_velocity * time_to_goal

    return (predicted_pos - global_position).normalized()

func _estimate_time_to_goal(ball: Ball) -> float:
    var goal_pos = MatchEngine.get_team_goal(team_id).global_position
    var distance = ball.global_position.distance_to(goal_pos)
    var speed = ball.linear_velocity.length()
    return distance / maxf(speed, 1.0)

func _start_dive(direction: Vector3) -> void:
    is_diving = true
    dive_direction = direction.normalized()
    dive_cooldown = 2.0
    # Play dive animation

func _process_dive(delta: float) -> void:
    velocity = dive_direction * DIVE_SPEED
    move_and_slide()

    # Check for save
    var ball = MatchEngine.ball
    if global_position.distance_to(ball.global_position) < 1.5:
        _make_save()

func _make_save() -> void:
    var ball = MatchEngine.ball
    ball.stop()
    _collect_ball()
    is_diving = false
```

---

## 4. Match Engine

### Match Controller

```gdscript
# match_engine.gd
extends Node

signal goal_scored(team: int, scorer: FieldPlayer)
signal half_time
signal full_time
signal foul_committed(player: FieldPlayer, severity: String)

var home_team: TeamData
var away_team: TeamData
var players: Array[FieldPlayer] = []
var ball: Ball

var match_time: float = 0.0
var half_length: float = 360.0  # 6 minutes per half
var current_half: int = 1
var scores: Array[int] = [0, 0]
var is_playing: bool = false

@onready var referee: Referee = $Referee
@onready var tactics_manager: TacticsManager = $TacticsManager

func initialize(home: TeamData, away: TeamData, settings: MatchSettings) -> void:
    home_team = home
    away_team = away
    half_length = settings.half_length

    _spawn_players()
    _spawn_ball()
    tactics_manager.initialize(home, away)

func _spawn_players() -> void:
    var home_formation = home_team.formation
    var away_formation = away_team.formation

    for i in range(11):
        var home_player = _create_player(home_team.players[i], 0, home_formation.positions[i])
        var away_player = _create_player(away_team.players[i], 1, away_formation.positions[i])
        players.append(home_player)
        players.append(away_player)

func _create_player(data: PlayerData, team: int, position: Vector3) -> FieldPlayer:
    var scene = preload("res://scenes/components/player.tscn") if data.position != "GK" \
                else preload("res://scenes/components/goalkeeper.tscn")
    var player = scene.instantiate()
    player.initialize(data, team)
    player.global_position = position * (1 if team == 0 else -1)
    $Teams.get_child(team).add_child(player)
    return player

func _spawn_ball() -> void:
    ball = preload("res://scenes/components/ball.tscn").instantiate()
    ball.global_position = Vector3.ZERO
    ball.goal_scored.connect(_on_goal_scored)
    add_child(ball)

func _process(delta: float) -> void:
    if not is_playing:
        return

    match_time += delta

    if match_time >= half_length:
        _end_half()

func start_match() -> void:
    is_playing = true
    _kickoff(0)

func _kickoff(team: int) -> void:
    ball.reset_position()
    _reset_player_positions()

    var kickoff_player = _get_closest_player_to_ball(team)
    kickoff_player._collect_ball()

func _reset_player_positions() -> void:
    var home_formation = home_team.formation
    var away_formation = away_team.formation

    for i in range(players.size()):
        var team = i / 11
        var index = i % 11
        var formation = home_formation if team == 0 else away_formation
        players[i].global_position = formation.positions[index] * (1 if team == 0 else -1)

func _end_half() -> void:
    is_playing = false
    match_time = 0.0

    if current_half == 1:
        current_half = 2
        half_time.emit()
        # Swap sides
        await get_tree().create_timer(5.0).timeout
        _swap_sides()
        is_playing = true
        _kickoff(1)
    else:
        full_time.emit()
        GameManager.end_match(_create_result())

func _swap_sides() -> void:
    for player in players:
        player.global_position *= -1

func _on_goal_scored(team: int) -> void:
    scores[team] += 1
    var scorer = ball.last_toucher
    goal_scored.emit(team, scorer)

    is_playing = false
    await get_tree().create_timer(3.0).timeout

    _kickoff(1 - team)
    is_playing = true

func get_teammates(player: FieldPlayer) -> Array[FieldPlayer]:
    return players.filter(func(p): return p.team_id == player.team_id and p != player)

func get_opponents(player: FieldPlayer) -> Array[FieldPlayer]:
    return players.filter(func(p): return p.team_id != player.team_id)

func get_ball_carrier() -> FieldPlayer:
    for player in players:
        if player.has_ball:
            return player
    return null

func get_team_goal(team: int) -> Goal:
    return $Goals.get_child(team)

func get_opponent_goal(team: int) -> Goal:
    return $Goals.get_child(1 - team)

func _get_closest_player_to_ball(team: int) -> FieldPlayer:
    var team_players = players.filter(func(p): return p.team_id == team)
    var closest: FieldPlayer = null
    var min_dist: float = INF

    for player in team_players:
        var dist = player.global_position.distance_to(ball.global_position)
        if dist < min_dist:
            min_dist = dist
            closest = player

    return closest

func _create_result() -> MatchResult:
    var result = MatchResult.new()
    result.home_score = scores[0]
    result.away_score = scores[1]
    result.home_team = home_team
    result.away_team = away_team
    return result
```

---

## 5. Tactics System

### Tactics Manager

```gdscript
# tactics_manager.gd
class_name TacticsManager
extends Node

var home_tactics: TeamTactics
var away_tactics: TeamTactics

var player_zones: Dictionary = {}  # Player -> Zone
var marking_assignments: Dictionary = {}  # Player -> Player

func initialize(home: TeamData, away: TeamData) -> void:
    home_tactics = home.tactics
    away_tactics = away.tactics
    _assign_zones()

func _assign_zones() -> void:
    for player in MatchEngine.players:
        var tactics = home_tactics if player.team_id == 0 else away_tactics
        var position = player.player_data.position
        player_zones[player] = _get_zone_for_position(position, tactics)

func _get_zone_for_position(position: String, tactics: TeamTactics) -> Rect2:
    var formation = tactics.formation
    var index = formation.position_names.find(position)
    if index >= 0:
        return formation.zones[index]
    return Rect2(Vector2(-25, -40), Vector2(50, 80))

func get_player_action(player: FieldPlayer) -> AIDecision:
    var decision = AIDecision.new()

    if player.has_ball:
        decision = _get_on_ball_decision(player)
    else:
        decision = _get_off_ball_decision(player)

    return decision

func _get_on_ball_decision(player: FieldPlayer) -> AIDecision:
    var decision = AIDecision.new()
    var tactics = _get_player_tactics(player)

    # Check for shot opportunity
    if _should_shoot(player):
        decision.action = "shoot"
        return decision

    # Check for pass
    var pass_target = _find_pass_target(player)
    if pass_target and _should_pass(player, pass_target):
        decision.action = "pass"
        decision.target = pass_target.global_position
        return decision

    # Dribble forward
    var goal_pos = MatchEngine.get_opponent_goal(player.team_id).global_position
    decision.direction = (goal_pos - player.global_position).normalized()
    decision.action = "move"

    return decision

func _get_off_ball_decision(player: FieldPlayer) -> AIDecision:
    var decision = AIDecision.new()
    var tactics = _get_player_tactics(player)

    # Get zone position
    var zone = player_zones[player]
    var zone_center = Vector3(zone.position.x + zone.size.x / 2, 0, zone.position.y + zone.size.y / 2)

    # Adjust for ball position
    var ball_pos = MatchEngine.ball.global_position
    var adjusted_target = _adjust_position_for_ball(zone_center, ball_pos, tactics)

    decision.target = adjusted_target
    decision.direction = (adjusted_target - player.global_position).normalized()
    decision.action = "move"

    return decision

func _should_shoot(player: FieldPlayer) -> bool:
    var goal_pos = MatchEngine.get_opponent_goal(player.team_id).global_position
    var distance = player.global_position.distance_to(goal_pos)

    if distance > 30:
        return false

    var shooting_skill = player.player_data.get_attribute("long_shots")
    var threshold = 20 + (100 - shooting_skill) / 5

    return distance < threshold

func _should_pass(player: FieldPlayer, target: FieldPlayer) -> bool:
    var pressure = _calculate_pressure(player)
    return pressure > 0.5 or randf() < 0.3

func _calculate_pressure(player: FieldPlayer) -> float:
    var opponents = MatchEngine.get_opponents(player)
    var pressure = 0.0

    for opponent in opponents:
        var distance = player.global_position.distance_to(opponent.global_position)
        if distance < 5:
            pressure += (5 - distance) / 5

    return minf(pressure, 1.0)

func _find_pass_target(player: FieldPlayer) -> FieldPlayer:
    var teammates = MatchEngine.get_teammates(player)
    var best: FieldPlayer = null
    var best_score: float = -1

    for teammate in teammates:
        var score = _evaluate_pass(player, teammate)
        if score > best_score:
            best_score = score
            best = teammate

    return best

func _evaluate_pass(from: FieldPlayer, to: FieldPlayer) -> float:
    var distance = from.global_position.distance_to(to.global_position)
    var angle = _get_pass_angle(from, to)
    var is_marked = is_player_marked(to)

    var score = 0.0
    score += (1 - distance / 60) * 0.3
    score += angle * 0.4
    score += (0.0 if is_marked else 1.0) * 0.3

    return score

func _get_pass_angle(from: FieldPlayer, to: FieldPlayer) -> float:
    var goal_pos = MatchEngine.get_opponent_goal(from.team_id).global_position
    var to_teammate = (to.global_position - from.global_position).normalized()
    var to_goal = (goal_pos - from.global_position).normalized()
    return (to_teammate.dot(to_goal) + 1) / 2

func _adjust_position_for_ball(base_pos: Vector3, ball_pos: Vector3, tactics: TeamTactics) -> Vector3:
    var adjusted = base_pos

    # Shift toward ball based on tactics
    var ball_attraction = tactics.compactness * 0.3
    adjusted = adjusted.lerp(ball_pos, ball_attraction)

    return adjusted

func is_player_marked(player: FieldPlayer) -> bool:
    var opponents = MatchEngine.get_opponents(player)
    for opponent in opponents:
        if opponent.global_position.distance_to(player.global_position) < 3:
            return true
    return false

func _get_player_tactics(player: FieldPlayer) -> TeamTactics:
    return home_tactics if player.team_id == 0 else away_tactics

class AIDecision:
    var action: String = "idle"
    var direction: Vector3 = Vector3.ZERO
    var target: Vector3 = Vector3.ZERO
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Physics | 60 FPS |
| AI decisions | 10 Hz |
| Animation blending | Smooth |
| Commentary | Non-blocking |

---

*This technical design provides a foundation for simulation sports games in Godot 4.6 / 4.7. Expand with specific sport rules, advanced AI, and online multiplayer based on your requirements.*
