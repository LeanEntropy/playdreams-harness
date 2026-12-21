# Card Battler - Technical Design (Metagame Systems)

> **Related:** See [card-games__card-battler.md](card-games__card-battler.md) for core gameplay systems, architecture, target system, and effect executor.

---

## 8. UI Implementation

### Game HUD

```gdscript
# game_hud.gd
extends Control

@onready var player_mana_label: Label = $PlayerMana
@onready var enemy_mana_label: Label = $EnemyMana
@onready var player_health_label: Label = $PlayerHealth
@onready var enemy_health_label: Label = $EnemyHealth
@onready var turn_label: Label = $TurnLabel
@onready var timer_label: Label = $TimerLabel
@onready var end_turn_button: Button = $EndTurnButton
@onready var game_log: RichTextLabel = $GameLog

func _ready() -> void:
    GameManager.turn_started.connect(_on_turn_started)
    GameManager.game_ended.connect(_on_game_ended)
    end_turn_button.pressed.connect(_on_end_turn_pressed)

func _process(delta: float) -> void:
    if GameManager.current_state == GameManager.GameState.PLAYING:
        timer_label.text = "%d" % ceili(GameManager.time_remaining)

        if GameManager.time_remaining <= 15:
            timer_label.modulate = Color.RED
        else:
            timer_label.modulate = Color.WHITE

func _on_turn_started(player_id: int) -> void:
    turn_label.text = "Turn %d" % GameManager.current_turn
    end_turn_button.disabled = player_id != GameManager.PlayerID.PLAYER
    _update_mana_display()
    _update_health_display()

func _update_mana_display() -> void:
    var player = GameManager.players[GameManager.PlayerID.PLAYER]
    var enemy = GameManager.players[GameManager.PlayerID.ENEMY]

    player_mana_label.text = "%d/%d" % [player.current_mana, player.max_mana]
    enemy_mana_label.text = "%d/%d" % [enemy.current_mana, enemy.max_mana]

func _update_health_display() -> void:
    var player = GameManager.players[GameManager.PlayerID.PLAYER]
    var enemy = GameManager.players[GameManager.PlayerID.ENEMY]

    player_health_label.text = str(player.hero.health)
    enemy_health_label.text = str(enemy.hero.health)

func _on_end_turn_pressed() -> void:
    GameManager.end_turn()

func _on_game_ended(winner_id: int) -> void:
    var message = "Victory!" if winner_id == GameManager.PlayerID.PLAYER else "Defeat!"
    add_log_message("[center][b]%s[/b][/center]" % message)

func add_log_message(message: String) -> void:
    game_log.append_text(message + "\n")
```

### Card UI Controller

```gdscript
# card_ui.gd
extends Control

signal card_selected(card: CardBase)
signal card_targeting(card: CardBase)
signal card_played(card: CardBase, target: Variant)

var selected_card: CardBase = null
var valid_targets: Array = []
var is_targeting: bool = false

@onready var target_arrow: Line2D = $TargetArrow

func _ready() -> void:
    target_arrow.visible = false

func _input(event: InputEvent) -> void:
    if not is_targeting:
        return

    if event is InputEventMouseMotion:
        _update_target_arrow()

    if event is InputEventMouseButton:
        if event.button_index == MOUSE_BUTTON_LEFT and event.pressed:
            _try_play_card()
        elif event.button_index == MOUSE_BUTTON_RIGHT and event.pressed:
            _cancel_targeting()

func start_targeting(card: CardBase) -> void:
    selected_card = card
    is_targeting = true
    valid_targets = card.get_targets()
    target_arrow.visible = true
    card_targeting.emit(card)

    _highlight_valid_targets(true)

func _update_target_arrow() -> void:
    if not selected_card:
        return

    target_arrow.clear_points()
    target_arrow.add_point(selected_card.global_position)
    target_arrow.add_point(get_global_mouse_position())

func _try_play_card() -> void:
    var target = _get_target_at_mouse()

    if selected_card is SpellCard:
        if selected_card.requires_target() and target == null:
            return

    if GameManager.play_card(selected_card, target):
        card_played.emit(selected_card, target)
        _cancel_targeting()

func _get_target_at_mouse() -> Variant:
    var mouse_pos = get_global_mouse_position()

    for target in valid_targets:
        if target is Minion or target is Hero:
            var rect = target.get_global_rect()
            if rect.has_point(mouse_pos):
                return target

    return null

func _cancel_targeting() -> void:
    _highlight_valid_targets(false)
    selected_card = null
    is_targeting = false
    valid_targets.clear()
    target_arrow.visible = false

func _highlight_valid_targets(highlight: bool) -> void:
    for target in valid_targets:
        if target.has_method("set_highlighted"):
            target.set_highlighted(highlight)
```

---

*This technical design covers the UI systems for card battler games. See [card-games__card-battler.md](card-games__card-battler.md) for core gameplay, card systems, combat, target system, and effect executor.*
