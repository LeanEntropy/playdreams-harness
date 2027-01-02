# Realistic Sports Metagame Technical Design Document

> **Related:** See [sports-driving__sports__realistic-sports.md](sports-driving__sports__realistic-sports.md) for core gameplay systems, architecture, and scene tree.

## Godot 4.6 / 4.7 Implementation Specification

This document covers career mode, commentary, and match HUD systems for realistic sports games.

---

## Table of Contents

1. [Career Mode](#1-career-mode)
2. [Commentary System](#2-commentary-system)
3. [UI Implementation](#3-ui-implementation)

---

## 1. Career Mode

### Career Manager

```gdscript
# career_manager.gd
class_name CareerManager
extends Node

signal season_started(season: int)
signal match_scheduled(match: MatchFixture)
signal transfer_completed(player: PlayerData, from_team: TeamData, to_team: TeamData)

var current_team: TeamData
var current_season: int = 1
var budget: int = 0
var schedule: Array[MatchFixture] = []
var league_table: LeagueTable

var transfer_market: TransferMarket
var youth_academy: YouthAcademy

func initialize(team: TeamData) -> void:
    current_team = team
    budget = team.transfer_budget

    transfer_market = TransferMarket.new()
    youth_academy = YouthAcademy.new()

    _generate_schedule()
    _initialize_league_table()

func _generate_schedule() -> void:
    var league = GameManager.database.get_league(current_team.league_id)
    var teams = league.teams

    # Round-robin scheduling
    for round in range((teams.size() - 1) * 2):
        for i in range(teams.size() / 2):
            var home_idx = (round + i) % (teams.size() - 1)
            var away_idx = (teams.size() - 1 - i + round) % (teams.size() - 1)

            if i == 0:
                away_idx = teams.size() - 1

            var fixture = MatchFixture.new()
            fixture.home_team = teams[home_idx]
            fixture.away_team = teams[away_idx]
            fixture.round = round + 1

            schedule.append(fixture)

func _initialize_league_table() -> void:
    league_table = LeagueTable.new()
    var league = GameManager.database.get_league(current_team.league_id)
    for team in league.teams:
        league_table.add_team(team)

func play_next_match() -> MatchFixture:
    var next_match = _get_next_fixture()
    if next_match:
        match_scheduled.emit(next_match)
    return next_match

func _get_next_fixture() -> MatchFixture:
    for fixture in schedule:
        if not fixture.played:
            return fixture
    return null

func record_result(fixture: MatchFixture, result: MatchResult) -> void:
    fixture.played = true
    fixture.result = result
    league_table.update(result)

func make_transfer_bid(player: PlayerData, amount: int) -> bool:
    if amount > budget:
        return false

    var success = transfer_market.make_bid(current_team, player, amount)
    if success:
        budget -= amount
        transfer_completed.emit(player, player.team, current_team)

    return success

class MatchFixture:
    var home_team: TeamData
    var away_team: TeamData
    var round: int
    var played: bool = false
    var result: MatchResult

class LeagueTable:
    var entries: Array[TableEntry] = []

    func add_team(team: TeamData) -> void:
        var entry = TableEntry.new()
        entry.team = team
        entries.append(entry)

    func update(result: MatchResult) -> void:
        var home_entry = _get_entry(result.home_team)
        var away_entry = _get_entry(result.away_team)

        home_entry.played += 1
        away_entry.played += 1
        home_entry.goals_for += result.home_score
        home_entry.goals_against += result.away_score
        away_entry.goals_for += result.away_score
        away_entry.goals_against += result.home_score

        if result.home_score > result.away_score:
            home_entry.wins += 1
            home_entry.points += 3
            away_entry.losses += 1
        elif result.away_score > result.home_score:
            away_entry.wins += 1
            away_entry.points += 3
            home_entry.losses += 1
        else:
            home_entry.draws += 1
            away_entry.draws += 1
            home_entry.points += 1
            away_entry.points += 1

        _sort_table()

    func _get_entry(team: TeamData) -> TableEntry:
        for entry in entries:
            if entry.team == team:
                return entry
        return null

    func _sort_table() -> void:
        entries.sort_custom(func(a, b):
            if a.points != b.points:
                return a.points > b.points
            var a_gd = a.goals_for - a.goals_against
            var b_gd = b.goals_for - b.goals_against
            return a_gd > b_gd
        )

class TableEntry:
    var team: TeamData
    var played: int = 0
    var wins: int = 0
    var draws: int = 0
    var losses: int = 0
    var goals_for: int = 0
    var goals_against: int = 0
    var points: int = 0
```

---

## 2. Commentary System

### Commentary Manager

```gdscript
# commentary.gd
class_name Commentary
extends Node

signal line_spoken(text: String, priority: int)

var commentary_data: Dictionary = {}
var cooldowns: Dictionary = {}
var last_event: String = ""

const COOLDOWN_TIMES: Dictionary = {
    "goal": 10.0,
    "shot": 5.0,
    "pass": 2.0,
    "tackle": 3.0
}

func _ready() -> void:
    _load_commentary()
    MatchEngine.goal_scored.connect(_on_goal)
    MatchEngine.ball.shot_taken.connect(_on_shot)

func _load_commentary() -> void:
    var file = FileAccess.open("res://data/commentary.json", FileAccess.READ)
    if file:
        var json = JSON.new()
        if json.parse(file.get_as_text()) == OK:
            commentary_data = json.data

func _process(delta: float) -> void:
    for event in cooldowns:
        cooldowns[event] = maxf(0, cooldowns[event] - delta)

func _on_goal(team: int, scorer: FieldPlayer) -> void:
    if _can_speak("goal"):
        var lines = commentary_data.get("goal", [])
        var line = _select_line(lines, {"player": scorer.player_data.name})
        _speak(line, 3)
        cooldowns["goal"] = COOLDOWN_TIMES["goal"]

func _on_shot() -> void:
    if _can_speak("shot"):
        var lines = commentary_data.get("shot", [])
        var line = _select_line(lines, {})
        _speak(line, 2)
        cooldowns["shot"] = COOLDOWN_TIMES["shot"]

func _can_speak(event: String) -> bool:
    return cooldowns.get(event, 0) <= 0

func _select_line(lines: Array, context: Dictionary) -> String:
    if lines.is_empty():
        return ""

    var line = lines[randi() % lines.size()]

    # Replace placeholders
    for key in context:
        line = line.replace("{" + key + "}", str(context[key]))

    return line

func _speak(text: String, priority: int) -> void:
    if text.is_empty():
        return
    line_spoken.emit(text, priority)
```

---

## 3. UI Implementation

### Match HUD

```gdscript
# match_hud.gd
extends Control

@onready var home_score: Label = $Scores/Home
@onready var away_score: Label = $Scores/Away
@onready var time_label: Label = $Time
@onready var radar: Control = $Radar
@onready var stamina_bars: Control = $StaminaBars
@onready var commentary_label: Label = $Commentary

func _ready() -> void:
    MatchEngine.goal_scored.connect(_on_goal)
    Commentary.line_spoken.connect(_on_commentary)

func _process(delta: float) -> void:
    _update_time()
    _update_radar()
    _update_stamina()

func _update_time() -> void:
    var minutes = int(MatchEngine.match_time) / 60
    var seconds = int(MatchEngine.match_time) % 60
    time_label.text = "%d:%02d" % [minutes, seconds]

func _update_radar() -> void:
    radar.update_positions(MatchEngine.players, MatchEngine.ball)

func _update_stamina() -> void:
    var controlled = _get_controlled_player()
    if controlled:
        stamina_bars.value = controlled.current_stamina / controlled.max_stamina * 100

func _on_goal(team: int, scorer: FieldPlayer) -> void:
    if team == 0:
        home_score.text = str(MatchEngine.scores[0])
    else:
        away_score.text = str(MatchEngine.scores[1])

    _animate_score(team)

func _animate_score(team: int) -> void:
    var label = home_score if team == 0 else away_score
    var tween = create_tween()
    tween.tween_property(label, "scale", Vector2(1.5, 1.5), 0.2)
    tween.tween_property(label, "scale", Vector2.ONE, 0.2)

func _on_commentary(text: String, priority: int) -> void:
    commentary_label.text = text
    commentary_label.visible = true

    await get_tree().create_timer(3.0).timeout
    commentary_label.visible = false

func _get_controlled_player() -> FieldPlayer:
    for player in MatchEngine.players:
        if player.is_controlled:
            return player
    return null
```

---

*This metagame document covers career mode, commentary, and match HUD systems for realistic sports games. See [sports-driving__sports__realistic-sports.md](sports-driving__sports__realistic-sports.md) for core gameplay mechanics.*
