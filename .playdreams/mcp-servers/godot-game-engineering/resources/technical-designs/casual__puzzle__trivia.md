# Trivia Game Technical Design (Godot 4.6 / 4.7)

## Overview

Technical specification for implementing trivia and quiz games in Godot 4.6 / 4.7.

---

## Architecture

### Directory Structure

```
trivia_game/
├── scripts/
│   ├── autoload/
│   │   ├── GameManager.gd
│   │   ├── QuestionDatabase.gd
│   │   └── ScoreManager.gd
│   ├── core/
│   │   ├── TriviaGame.gd
│   │   ├── Question.gd
│   │   └── Timer.gd
│   └── ui/
│       ├── QuestionUI.gd
│       ├── AnswerButton.gd
│       └── ResultsUI.gd
├── scenes/
│   ├── main/
│   │   └── Game.tscn
│   └── ui/
│       └── QuestionScreen.tscn
└── resources/
    └── questions/
```

---

## Core Systems

### 1. Question Data

```gdscript
extends Resource
class_name QuestionData

@export var id: String
@export var category: String
@export var difficulty: int = 1  # 1-4
@export var question_text: String
@export var correct_answer: String
@export var incorrect_answers: Array[String]
@export var fact: String = ""
@export var image_path: String = ""
@export var time_limit: float = 15.0

func get_shuffled_answers() -> Array[String]:
    var answers: Array[String] = incorrect_answers.duplicate()
    answers.append(correct_answer)
    answers.shuffle()
    return answers

func get_correct_index(shuffled: Array[String]) -> int:
    return shuffled.find(correct_answer)

func get_points() -> int:
    return difficulty * 100
```

### 2. Question Database

```gdscript
extends Node

var questions: Dictionary = {}  # category -> Array[QuestionData]
var used_questions: Array[String] = []

func _ready() -> void:
    _load_questions()

func _load_questions() -> void:
    var dir = DirAccess.open("res://resources/questions/")
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.ends_with(".json"):
                _load_question_file("res://resources/questions/" + file_name)
            file_name = dir.get_next()

func _load_question_file(path: String) -> void:
    var file = FileAccess.open(path, FileAccess.READ)
    if file:
        var data = JSON.parse_string(file.get_as_text())
        for q_data in data.questions:
            var question = QuestionData.new()
            question.id = q_data.id
            question.category = q_data.category
            question.difficulty = q_data.difficulty
            question.question_text = q_data.question
            question.correct_answer = q_data.correct
            question.incorrect_answers = q_data.incorrect
            question.fact = q_data.get("fact", "")

            if not questions.has(question.category):
                questions[question.category] = []
            questions[question.category].append(question)

func get_question(category: String = "", difficulty: int = -1) -> QuestionData:
    var pool: Array = []

    if category.is_empty():
        for cat in questions.values():
            pool.append_array(cat)
    elif questions.has(category):
        pool = questions[category]

    if difficulty > 0:
        pool = pool.filter(func(q): return q.difficulty == difficulty)

    # Filter out used questions
    pool = pool.filter(func(q): return q.id not in used_questions)

    if pool.is_empty():
        # Reset used questions if exhausted
        used_questions.clear()
        return get_question(category, difficulty)

    var question = pool[randi() % pool.size()]
    used_questions.append(question.id)
    return question

func get_questions(count: int, category: String = "", difficulty: int = -1) -> Array[QuestionData]:
    var result: Array[QuestionData] = []
    for i in range(count):
        var q = get_question(category, difficulty)
        if q:
            result.append(q)
    return result

func get_categories() -> Array[String]:
    return questions.keys()

func reset_used() -> void:
    used_questions.clear()
```

### 3. Trivia Game Controller

```gdscript
extends Node
class_name TriviaGame

signal question_started(question: QuestionData)
signal answer_selected(answer: String, correct: bool)
signal question_ended(correct: bool, points: int)
signal game_ended(final_score: int, stats: Dictionary)
signal timer_updated(time_remaining: float)
signal streak_updated(streak: int)

@export var questions_per_game: int = 10
@export var base_time: float = 15.0
@export var lives: int = 3

var current_questions: Array[QuestionData] = []
var current_question_index: int = 0
var current_question: QuestionData

var score: int = 0
var streak: int = 0
var best_streak: int = 0
var correct_count: int = 0
var remaining_lives: int = 3

var time_remaining: float = 0.0
var is_answering: bool = false
var answer_timer: Timer

func _ready() -> void:
    answer_timer = Timer.new()
    answer_timer.one_shot = true
    answer_timer.timeout.connect(_on_time_up)
    add_child(answer_timer)

func _process(delta: float) -> void:
    if is_answering:
        time_remaining = answer_timer.time_left
        timer_updated.emit(time_remaining)

func start_game(category: String = "", difficulty: int = -1) -> void:
    current_questions = QuestionDatabase.get_questions(questions_per_game, category, difficulty)
    current_question_index = 0
    score = 0
    streak = 0
    best_streak = 0
    correct_count = 0
    remaining_lives = lives

    _show_next_question()

func _show_next_question() -> void:
    if current_question_index >= current_questions.size():
        _end_game()
        return

    current_question = current_questions[current_question_index]
    time_remaining = current_question.time_limit
    is_answering = true

    answer_timer.wait_time = current_question.time_limit
    answer_timer.start()

    question_started.emit(current_question)

func submit_answer(answer: String) -> void:
    if not is_answering:
        return

    is_answering = false
    answer_timer.stop()

    var is_correct = answer == current_question.correct_answer
    var points = 0

    if is_correct:
        points = _calculate_points()
        score += points
        streak += 1
        best_streak = max(best_streak, streak)
        correct_count += 1
        streak_updated.emit(streak)
    else:
        streak = 0
        streak_updated.emit(streak)
        remaining_lives -= 1

    answer_selected.emit(answer, is_correct)
    question_ended.emit(is_correct, points)

    current_question_index += 1

    if remaining_lives <= 0:
        _end_game()
    else:
        # Delay before next question
        await get_tree().create_timer(2.0).timeout
        _show_next_question()

func _calculate_points() -> int:
    var base_points = current_question.get_points()
    var time_bonus = int(time_remaining / current_question.time_limit * 50)
    var streak_bonus = min(streak, 10) * 25

    return base_points + time_bonus + streak_bonus

func _on_time_up() -> void:
    if is_answering:
        submit_answer("")  # No answer given

func _end_game() -> void:
    var stats = {
        "total_questions": current_questions.size(),
        "correct": correct_count,
        "accuracy": float(correct_count) / current_questions.size(),
        "best_streak": best_streak,
        "final_score": score
    }

    game_ended.emit(score, stats)

func skip_question() -> void:
    if is_answering:
        is_answering = false
        answer_timer.stop()
        current_question_index += 1

        await get_tree().create_timer(0.5).timeout
        _show_next_question()

func use_fifty_fifty() -> Array[String]:
    if not current_question:
        return []

    var answers = current_question.get_shuffled_answers()
    var to_remove: Array[String] = []

    for answer in answers:
        if answer != current_question.correct_answer:
            to_remove.append(answer)
            if to_remove.size() >= 2:
                break

    return to_remove

func use_extra_time(seconds: float) -> void:
    if is_answering:
        var new_time = answer_timer.time_left + seconds
        answer_timer.stop()
        answer_timer.wait_time = new_time
        answer_timer.start()
```

### 4. Question UI

```gdscript
extends Control
class_name QuestionUI

signal answer_submitted(answer: String)

@export var question_label: Label
@export var category_label: Label
@export var timer_bar: ProgressBar
@export var answer_buttons: Array[Button]
@export var result_panel: Panel
@export var fact_label: Label

var current_question: QuestionData
var current_answers: Array[String]
var answered: bool = false

func _ready() -> void:
    TriviaGame.question_started.connect(_on_question_started)
    TriviaGame.timer_updated.connect(_on_timer_updated)
    TriviaGame.answer_selected.connect(_on_answer_selected)

    for i in range(answer_buttons.size()):
        answer_buttons[i].pressed.connect(_on_answer_pressed.bind(i))

func _on_question_started(question: QuestionData) -> void:
    current_question = question
    answered = false
    result_panel.visible = false

    question_label.text = question.question_text
    category_label.text = question.category.capitalize()

    current_answers = question.get_shuffled_answers()

    for i in range(answer_buttons.size()):
        if i < current_answers.size():
            answer_buttons[i].visible = true
            answer_buttons[i].text = current_answers[i]
            answer_buttons[i].disabled = false
            answer_buttons[i].modulate = Color.WHITE
        else:
            answer_buttons[i].visible = false

    timer_bar.max_value = question.time_limit
    timer_bar.value = question.time_limit

func _on_timer_updated(time_remaining: float) -> void:
    timer_bar.value = time_remaining

    if time_remaining < 5:
        timer_bar.modulate = Color.RED
    else:
        timer_bar.modulate = Color.WHITE

func _on_answer_pressed(index: int) -> void:
    if answered:
        return

    answered = true
    var answer = current_answers[index]
    answer_submitted.emit(answer)

func _on_answer_selected(answer: String, correct: bool) -> void:
    # Disable all buttons
    for button in answer_buttons:
        button.disabled = true

    # Highlight correct/wrong
    var correct_index = current_answers.find(current_question.correct_answer)

    for i in range(answer_buttons.size()):
        if current_answers[i] == current_question.correct_answer:
            answer_buttons[i].modulate = Color.GREEN
        elif current_answers[i] == answer:
            answer_buttons[i].modulate = Color.RED

    # Show fact
    if not current_question.fact.is_empty():
        result_panel.visible = true
        fact_label.text = current_question.fact

func disable_answers(answers_to_disable: Array[String]) -> void:
    for i in range(answer_buttons.size()):
        if current_answers[i] in answers_to_disable:
            answer_buttons[i].disabled = true
            answer_buttons[i].modulate = Color(0.5, 0.5, 0.5)
```

### 5. Score Manager

```gdscript
extends Node

signal score_updated(score: int)
signal high_score_achieved(score: int)

var current_score: int = 0
var high_scores: Dictionary = {}  # category -> high score

const SAVE_PATH = "user://scores.json"

func _ready() -> void:
    _load_scores()

func add_score(points: int) -> void:
    current_score += points
    score_updated.emit(current_score)

func set_score(score: int) -> void:
    current_score = score
    score_updated.emit(current_score)

func reset_score() -> void:
    current_score = 0
    score_updated.emit(current_score)

func check_high_score(category: String, score: int) -> bool:
    var current_high = high_scores.get(category, 0)

    if score > current_high:
        high_scores[category] = score
        _save_scores()
        high_score_achieved.emit(score)
        return true

    return false

func get_high_score(category: String) -> int:
    return high_scores.get(category, 0)

func _save_scores() -> void:
    var file = FileAccess.open(SAVE_PATH, FileAccess.WRITE)
    file.store_string(JSON.stringify(high_scores))

func _load_scores() -> void:
    if FileAccess.file_exists(SAVE_PATH):
        var file = FileAccess.open(SAVE_PATH, FileAccess.READ)
        high_scores = JSON.parse_string(file.get_as_text())
```

### 6. Multiplayer System

```gdscript
extends Node
class_name TriviaMultiplayer

signal player_answered(player_id: int, correct: bool, time: float)
signal round_ended(results: Dictionary)
signal game_ended(final_standings: Array)

var players: Dictionary = {}  # player_id -> player_data
var current_question: QuestionData
var round_answers: Dictionary = {}

func add_player(player_id: int, player_name: String) -> void:
    players[player_id] = {
        "name": player_name,
        "score": 0,
        "correct": 0,
        "streak": 0
    }

func start_question(question: QuestionData) -> void:
    current_question = question
    round_answers.clear()

func submit_answer(player_id: int, answer: String, time: float) -> void:
    if round_answers.has(player_id):
        return  # Already answered

    var correct = answer == current_question.correct_answer

    round_answers[player_id] = {
        "answer": answer,
        "correct": correct,
        "time": time
    }

    if correct:
        var points = _calculate_multiplayer_points(time)
        players[player_id].score += points
        players[player_id].correct += 1
        players[player_id].streak += 1
    else:
        players[player_id].streak = 0

    player_answered.emit(player_id, correct, time)

    # Check if all players answered
    if round_answers.size() >= players.size():
        _end_round()

func _calculate_multiplayer_points(time: float) -> int:
    var base = 100
    var time_bonus = int((current_question.time_limit - time) * 10)
    return base + time_bonus

func _end_round() -> void:
    var results = {
        "question": current_question,
        "answers": round_answers,
        "standings": _get_standings()
    }
    round_ended.emit(results)

func _get_standings() -> Array:
    var standings = []
    for player_id in players:
        standings.append({
            "id": player_id,
            "name": players[player_id].name,
            "score": players[player_id].score
        })
    standings.sort_custom(func(a, b): return a.score > b.score)
    return standings

func end_game() -> void:
    game_ended.emit(_get_standings())
```

---

## Scene Structure

```
TriviaGame
├── GameController
├── UI (CanvasLayer)
│   ├── QuestionScreen
│   │   ├── CategoryLabel
│   │   ├── QuestionLabel
│   │   ├── TimerBar
│   │   ├── AnswerButtons (4)
│   │   └── FactPanel
│   ├── ScoreDisplay
│   ├── StreakDisplay
│   ├── LivesDisplay
│   └── ResultsScreen
└── Managers
    ├── QuestionDatabase
    └── ScoreManager
```

---

## Question Data Format

```json
{
    "questions": [
        {
            "id": "sci_001",
            "category": "science",
            "difficulty": 2,
            "question": "What is the chemical symbol for gold?",
            "correct": "Au",
            "incorrect": ["Ag", "Go", "Gd"],
            "fact": "Au comes from the Latin 'aurum'."
        }
    ]
}
```

---

## Testing Checklist

- [ ] Questions load correctly
- [ ] Timer functions properly
- [ ] Scoring calculates accurately
- [ ] Streak tracking works
- [ ] Categories filter correctly
- [ ] Fifty-fifty removes answers
- [ ] High scores save/load
- [ ] No duplicate questions in session

---

*This document provides implementation patterns for trivia games in Godot 4.6 / 4.7.*
