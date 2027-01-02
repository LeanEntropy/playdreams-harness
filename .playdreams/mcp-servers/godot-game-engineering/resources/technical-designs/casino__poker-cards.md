# Poker/Cards - Technical Design (Gameplay Systems)

> **Related:** See [casino__poker-cards_metagame.md](casino__poker-cards_metagame.md) for tournament system, UI implementation, and meta-progression systems.

## Godot 4.6 / 4.7 Implementation Specification

This document provides technical specifications for the core gameplay systems of poker and card games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Card and Deck System](#3-card-and-deck-system)
4. [Hand Evaluation](#4-hand-evaluation)
5. [Betting System](#5-betting-system)
6. [Game Flow Controller](#6-game-flow-controller)

---

## 1. Architecture Overview

### Project Structure

```
res://
+-- scenes/
|   +-- main_menu.tscn
|   +-- poker_table.tscn
|   +-- tournament_lobby.tscn
|   +-- components/
|       +-- card.tscn
|       +-- player_seat.tscn
|       +-- pot_display.tscn
|       +-- betting_panel.tscn
+-- scripts/
|   +-- autoload/
|   |   +-- game_manager.gd
|   |   +-- hand_evaluator.gd
|   |   +-- chip_manager.gd
|   +-- cards/
|   |   +-- card.gd
|   |   +-- deck.gd
|   |   +-- hand.gd
|   +-- poker/
|   |   +-- poker_table.gd
|   |   +-- player.gd
|   |   +-- pot.gd
|   |   +-- betting_round.gd
|   +-- tournament/
|   |   +-- tournament_manager.gd
|   |   +-- blind_structure.gd
|   +-- ui/
|       +-- table_ui.gd
|       +-- betting_ui.gd
+-- resources/
|   +-- cards/
+-- data/
    +-- hand_rankings.json
    +-- tournaments.json
```

### Scene Tree

```
PokerTable
+-- TableBackground
+-- CommunityCards
|   +-- CardSlots (5)
+-- PlayerSeats
|   +-- Seat1-9
+-- PotDisplay
+-- DealerButton
+-- Timer
+-- UI
    +-- BettingPanel
    +-- ActionButtons
    +-- PlayerInfo
```

### Autoload Singletons

```gdscript
# project.godot autoloads
GameManager = "*res://scripts/autoload/game_manager.gd"
HandEvaluator = "*res://scripts/autoload/hand_evaluator.gd"
ChipManager = "*res://scripts/autoload/chip_manager.gd"
```

---

## 2. Core Systems

### Game Manager

```gdscript
# game_manager.gd
extends Node

signal game_started(table: PokerTable)
signal hand_started(hand_number: int)
signal hand_ended(winners: Array[Player])
signal player_joined(player: Player)
signal player_left(player: Player)

enum GameType { CASH, SIT_AND_GO, MTT }
enum PokerVariant { TEXAS_HOLDEM, OMAHA, STUD }

var current_game_type: GameType = GameType.CASH
var current_variant: PokerVariant = PokerVariant.TEXAS_HOLDEM
var active_tables: Array[PokerTable] = []

func create_table(config: TableConfig) -> PokerTable:
    var table = preload("res://scenes/poker_table.tscn").instantiate()
    table.initialize(config)
    active_tables.append(table)
    return table

func join_table(table: PokerTable, player: Player, seat: int) -> bool:
    if table.is_seat_available(seat):
        table.seat_player(player, seat)
        player_joined.emit(player)
        return true
    return false

func leave_table(table: PokerTable, player: Player) -> void:
    table.remove_player(player)
    player_left.emit(player)
```

### Table Configuration

```gdscript
# table_config.gd
class_name TableConfig
extends Resource

@export var table_name: String = "Table 1"
@export var max_players: int = 9
@export var small_blind: int = 25
@export var big_blind: int = 50
@export var min_buy_in: int = 2000
@export var max_buy_in: int = 10000
@export var ante: int = 0
@export var time_limit: float = 30.0
@export var variant: GameManager.PokerVariant = GameManager.PokerVariant.TEXAS_HOLDEM
```

---

## 3. Card and Deck System

### Card Class

```gdscript
# card.gd
class_name Card
extends Node2D

signal flipped

enum Suit { HEARTS, DIAMONDS, CLUBS, SPADES }
enum Rank { TWO = 2, THREE, FOUR, FIVE, SIX, SEVEN, EIGHT, NINE, TEN, JACK, QUEEN, KING, ACE }

var suit: Suit
var rank: Rank
var is_face_up: bool = false

@onready var front_sprite: Sprite2D = $FrontSprite
@onready var back_sprite: Sprite2D = $BackSprite

func _ready() -> void:
    _update_display()

func initialize(card_suit: Suit, card_rank: Rank) -> void:
    suit = card_suit
    rank = card_rank
    _load_card_texture()

func _load_card_texture() -> void:
    var suit_names = ["hearts", "diamonds", "clubs", "spades"]
    var rank_names = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"]
    var texture_path = "res://assets/cards/%s_%s.png" % [suit_names[suit], rank_names[rank - 2]]

    if ResourceLoader.exists(texture_path):
        front_sprite.texture = load(texture_path)

func _update_display() -> void:
    front_sprite.visible = is_face_up
    back_sprite.visible = not is_face_up

func flip(face_up: bool = true) -> void:
    if is_face_up == face_up:
        return

    is_face_up = face_up
    await _animate_flip()
    flipped.emit()

func _animate_flip() -> void:
    var tween = create_tween()
    tween.tween_property(self, "scale:x", 0, 0.15)
    await tween.finished

    _update_display()

    var tween2 = create_tween()
    tween2.tween_property(self, "scale:x", 1, 0.15)
    await tween2.finished

func get_value() -> int:
    return rank

func get_suit_value() -> int:
    return suit

func to_string() -> String:
    var suit_chars = ["h", "d", "c", "s"]
    var rank_chars = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"]
    return rank_chars[rank - 2] + suit_chars[suit]

static func from_string(card_str: String) -> Dictionary:
    var rank_map = {"2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8,
                    "9": 9, "T": 10, "J": 11, "Q": 12, "K": 13, "A": 14}
    var suit_map = {"h": Suit.HEARTS, "d": Suit.DIAMONDS, "c": Suit.CLUBS, "s": Suit.SPADES}

    return {
        "rank": rank_map.get(card_str[0], 2),
        "suit": suit_map.get(card_str[1], Suit.HEARTS)
    }
```

### Deck Class

```gdscript
# deck.gd
class_name Deck
extends RefCounted

var cards: Array[Card] = []
var dealt_cards: Array[Card] = []

func _init() -> void:
    reset()

func reset() -> void:
    cards.clear()
    dealt_cards.clear()

    for suit in Card.Suit.values():
        for rank in range(Card.Rank.TWO, Card.Rank.ACE + 1):
            var card = Card.new()
            card.initialize(suit, rank)
            cards.append(card)

func shuffle() -> void:
    cards.shuffle()

func deal() -> Card:
    if cards.is_empty():
        return null

    var card = cards.pop_back()
    dealt_cards.append(card)
    return card

func deal_multiple(count: int) -> Array[Card]:
    var result: Array[Card] = []
    for i in range(count):
        var card = deal()
        if card:
            result.append(card)
    return result

func burn() -> void:
    if not cards.is_empty():
        dealt_cards.append(cards.pop_back())

func remaining() -> int:
    return cards.size()
```

### Hand Class

```gdscript
# hand.gd
class_name Hand
extends RefCounted

var cards: Array[Card] = []

func add_card(card: Card) -> void:
    cards.append(card)

func add_cards(new_cards: Array[Card]) -> void:
    cards.append_array(new_cards)

func clear() -> void:
    cards.clear()

func size() -> int:
    return cards.size()

func get_cards() -> Array[Card]:
    return cards.duplicate()

func to_string() -> String:
    var result = ""
    for card in cards:
        result += card.to_string() + " "
    return result.strip_edges()
```

---

## 4. Hand Evaluation

### Hand Evaluator

```gdscript
# hand_evaluator.gd
extends Node

enum HandRank {
    HIGH_CARD = 1,
    ONE_PAIR = 2,
    TWO_PAIR = 3,
    THREE_OF_A_KIND = 4,
    STRAIGHT = 5,
    FLUSH = 6,
    FULL_HOUSE = 7,
    FOUR_OF_A_KIND = 8,
    STRAIGHT_FLUSH = 9,
    ROYAL_FLUSH = 10
}

class HandResult:
    var rank: HandRank
    var hand_cards: Array[Card]  # Best 5 cards
    var kickers: Array[int]
    var description: String

    func compare_to(other: HandResult) -> int:
        if rank != other.rank:
            return rank - other.rank

        # Compare kickers
        for i in range(kickers.size()):
            if i >= other.kickers.size():
                return 1
            if kickers[i] != other.kickers[i]:
                return kickers[i] - other.kickers[i]

        return 0

func evaluate(hole_cards: Array[Card], community_cards: Array[Card]) -> HandResult:
    var all_cards = hole_cards.duplicate()
    all_cards.append_array(community_cards)

    # Generate all 5-card combinations
    var best_result: HandResult = null
    var combinations = _get_combinations(all_cards, 5)

    for combo in combinations:
        var result = _evaluate_five_cards(combo)
        if best_result == null or result.compare_to(best_result) > 0:
            best_result = result

    return best_result

func _get_combinations(cards: Array[Card], size: int) -> Array:
    var result = []
    _combine(cards, size, 0, [], result)
    return result

func _combine(cards: Array[Card], size: int, start: int, current: Array, result: Array) -> void:
    if current.size() == size:
        result.append(current.duplicate())
        return

    for i in range(start, cards.size()):
        current.append(cards[i])
        _combine(cards, size, i + 1, current, result)
        current.pop_back()

func _evaluate_five_cards(cards: Array[Card]) -> HandResult:
    var result = HandResult.new()
    result.hand_cards = cards

    # Sort by rank descending
    cards.sort_custom(func(a, b): return a.rank > b.rank)

    var ranks = cards.map(func(c): return c.rank)
    var suits = cards.map(func(c): return c.suit)

    var is_flush = _is_flush(suits)
    var is_straight = _is_straight(ranks)
    var rank_counts = _count_ranks(ranks)

    # Check hands from highest to lowest
    if is_flush and is_straight:
        if ranks[0] == Card.Rank.ACE:
            result.rank = HandRank.ROYAL_FLUSH
            result.description = "Royal Flush"
        else:
            result.rank = HandRank.STRAIGHT_FLUSH
            result.description = "Straight Flush"
        result.kickers = [ranks[0]]

    elif _has_count(rank_counts, 4):
        result.rank = HandRank.FOUR_OF_A_KIND
        result.description = "Four of a Kind"
        result.kickers = _get_kickers_for_count(rank_counts, 4)

    elif _has_count(rank_counts, 3) and _has_count(rank_counts, 2):
        result.rank = HandRank.FULL_HOUSE
        result.description = "Full House"
        result.kickers = _get_full_house_kickers(rank_counts)

    elif is_flush:
        result.rank = HandRank.FLUSH
        result.description = "Flush"
        result.kickers = ranks

    elif is_straight:
        result.rank = HandRank.STRAIGHT
        result.description = "Straight"
        result.kickers = [ranks[0]]

    elif _has_count(rank_counts, 3):
        result.rank = HandRank.THREE_OF_A_KIND
        result.description = "Three of a Kind"
        result.kickers = _get_kickers_for_count(rank_counts, 3)

    elif _count_pairs(rank_counts) == 2:
        result.rank = HandRank.TWO_PAIR
        result.description = "Two Pair"
        result.kickers = _get_two_pair_kickers(rank_counts)

    elif _has_count(rank_counts, 2):
        result.rank = HandRank.ONE_PAIR
        result.description = "One Pair"
        result.kickers = _get_kickers_for_count(rank_counts, 2)

    else:
        result.rank = HandRank.HIGH_CARD
        result.description = "High Card"
        result.kickers = ranks

    return result

func _is_flush(suits: Array) -> bool:
    return suits.all(func(s): return s == suits[0])

func _is_straight(ranks: Array) -> bool:
    # Check regular straight
    for i in range(1, ranks.size()):
        if ranks[i] != ranks[i-1] - 1:
            # Check wheel (A-2-3-4-5)
            if ranks == [14, 5, 4, 3, 2]:
                return true
            return false
    return true

func _count_ranks(ranks: Array) -> Dictionary:
    var counts = {}
    for rank in ranks:
        counts[rank] = counts.get(rank, 0) + 1
    return counts

func _has_count(counts: Dictionary, target: int) -> bool:
    return counts.values().has(target)

func _count_pairs(counts: Dictionary) -> int:
    return counts.values().count(2)

func _get_kickers_for_count(counts: Dictionary, target: int) -> Array:
    var kickers = []
    var main_rank = 0

    for rank in counts:
        if counts[rank] == target:
            main_rank = rank
            break

    kickers.append(main_rank)

    # Add remaining kickers
    for rank in counts:
        if rank != main_rank:
            kickers.append(rank)

    kickers.sort()
    kickers.reverse()
    return kickers

func _get_full_house_kickers(counts: Dictionary) -> Array:
    var trips = 0
    var pair = 0
    for rank in counts:
        if counts[rank] == 3:
            trips = rank
        elif counts[rank] == 2:
            pair = rank
    return [trips, pair]

func _get_two_pair_kickers(counts: Dictionary) -> Array:
    var pairs = []
    var kicker = 0
    for rank in counts:
        if counts[rank] == 2:
            pairs.append(rank)
        else:
            kicker = rank
    pairs.sort()
    pairs.reverse()
    pairs.append(kicker)
    return pairs
```

---

## 5. Betting System

### Betting Round

```gdscript
# betting_round.gd
class_name BettingRound
extends RefCounted

signal action_required(player: Player, valid_actions: Array)
signal action_taken(player: Player, action: String, amount: int)
signal round_complete

enum Action { FOLD, CHECK, CALL, BET, RAISE, ALL_IN }

var players: Array[Player] = []
var active_players: Array[Player] = []
var current_bet: int = 0
var pot: Pot
var min_raise: int = 0
var current_player_index: int = 0
var last_raiser: Player = null
var round_name: String = ""

func initialize(round_players: Array[Player], game_pot: Pot, starting_bet: int = 0) -> void:
    players = round_players
    active_players = round_players.filter(func(p): return not p.is_folded and p.chips > 0)
    pot = game_pot
    current_bet = starting_bet
    min_raise = starting_bet

func start() -> void:
    if active_players.size() < 2:
        round_complete.emit()
        return

    _request_action()

func _request_action() -> void:
    var player = active_players[current_player_index]
    var valid_actions = _get_valid_actions(player)
    action_required.emit(player, valid_actions)

func _get_valid_actions(player: Player) -> Array:
    var actions = []
    var to_call = current_bet - player.current_bet

    # Always can fold
    actions.append({"action": Action.FOLD, "amount": 0})

    if to_call == 0:
        # Can check
        actions.append({"action": Action.CHECK, "amount": 0})
    else:
        # Can call
        var call_amount = mini(to_call, player.chips)
        actions.append({"action": Action.CALL, "amount": call_amount})

    # Can raise if has enough chips
    var min_raise_to = current_bet + min_raise
    if player.chips > to_call:
        if player.chips >= min_raise_to - player.current_bet:
            actions.append({
                "action": Action.RAISE,
                "min": min_raise_to,
                "max": player.chips + player.current_bet
            })
        # All-in as raise
        actions.append({"action": Action.ALL_IN, "amount": player.chips})

    return actions

func process_action(player: Player, action: Action, amount: int = 0) -> void:
    match action:
        Action.FOLD:
            player.fold()
            active_players.erase(player)

        Action.CHECK:
            pass  # No action needed

        Action.CALL:
            var to_call = mini(current_bet - player.current_bet, player.chips)
            player.bet(to_call)
            pot.add(to_call, player)

        Action.BET, Action.RAISE:
            var raise_amount = amount - player.current_bet
            player.bet(raise_amount)
            pot.add(raise_amount, player)
            min_raise = amount - current_bet
            current_bet = amount
            last_raiser = player

        Action.ALL_IN:
            var all_in_amount = player.chips
            player.bet(all_in_amount)
            pot.add(all_in_amount, player)
            if player.current_bet > current_bet:
                min_raise = player.current_bet - current_bet
                current_bet = player.current_bet
                last_raiser = player

    action_taken.emit(player, Action.keys()[action], amount)
    _advance_action()

func _advance_action() -> void:
    # Check if round is complete
    if _is_round_complete():
        round_complete.emit()
        return

    # Move to next player
    current_player_index = (current_player_index + 1) % active_players.size()
    _request_action()

func _is_round_complete() -> bool:
    # Only one player left
    if active_players.size() <= 1:
        return true

    # All players have acted and bets are equal
    var all_matched = active_players.all(func(p):
        return p.current_bet == current_bet or p.is_all_in
    )

    if all_matched and (last_raiser == null or
        active_players[current_player_index] == last_raiser):
        return true

    return false
```

### Pot Management

```gdscript
# pot.gd
class_name Pot
extends RefCounted

signal pot_updated(total: int)

var main_pot: int = 0
var side_pots: Array[SidePot] = []
var contributions: Dictionary = {}  # Player -> amount

class SidePot:
    var amount: int = 0
    var eligible_players: Array[Player] = []

func add(amount: int, player: Player) -> void:
    contributions[player] = contributions.get(player, 0) + amount
    _recalculate_pots()

func _recalculate_pots() -> void:
    main_pot = 0
    side_pots.clear()

    # Sort players by contribution
    var sorted_players = contributions.keys()
    sorted_players.sort_custom(func(a, b):
        return contributions[a] < contributions[b]
    )

    var previous_level = 0
    for i in range(sorted_players.size()):
        var player = sorted_players[i]
        var level = contributions[player]

        if level > previous_level:
            var pot_amount = (level - previous_level) * (sorted_players.size() - i)

            if side_pots.is_empty():
                main_pot = pot_amount
            else:
                var side = SidePot.new()
                side.amount = pot_amount
                side.eligible_players = sorted_players.slice(i)
                side_pots.append(side)

            previous_level = level

    pot_updated.emit(get_total())

func get_total() -> int:
    var total = main_pot
    for side in side_pots:
        total += side.amount
    return total

func get_main_pot() -> int:
    return main_pot

func get_side_pots() -> Array[SidePot]:
    return side_pots

func distribute(winners: Array[Player]) -> Dictionary:
    var payouts = {}

    # Distribute main pot
    var main_share = main_pot / winners.size()
    for winner in winners:
        payouts[winner] = payouts.get(winner, 0) + main_share

    # Distribute side pots
    for side in side_pots:
        var eligible_winners = winners.filter(func(w): return w in side.eligible_players)
        if eligible_winners.size() > 0:
            var share = side.amount / eligible_winners.size()
            for winner in eligible_winners:
                payouts[winner] = payouts.get(winner, 0) + share

    return payouts

func clear() -> void:
    main_pot = 0
    side_pots.clear()
    contributions.clear()
```

---

## 6. Game Flow Controller

### Poker Table

```gdscript
# poker_table.gd
class_name PokerTable
extends Node2D

signal hand_started(hand_number: int)
signal street_changed(street: String)
signal showdown_started
signal hand_complete(winners: Array)

enum Street { PREFLOP, FLOP, TURN, RIVER, SHOWDOWN }

var config: TableConfig
var players: Array[Player] = []
var deck: Deck
var community_cards: Array[Card] = []
var pot: Pot
var current_street: Street = Street.PREFLOP
var dealer_position: int = 0
var hand_number: int = 0

var betting_round: BettingRound

@onready var community_display: Control = $CommunityCards
@onready var pot_display: Control = $PotDisplay
@onready var dealer_button: Sprite2D = $DealerButton

func initialize(table_config: TableConfig) -> void:
    config = table_config
    deck = Deck.new()
    pot = Pot.new()

func seat_player(player: Player, seat: int) -> void:
    player.seat = seat
    players.append(player)
    players.sort_custom(func(a, b): return a.seat < b.seat)

func remove_player(player: Player) -> void:
    players.erase(player)

func is_seat_available(seat: int) -> bool:
    return not players.any(func(p): return p.seat == seat)

func start_hand() -> void:
    hand_number += 1
    hand_started.emit(hand_number)

    # Reset state
    community_cards.clear()
    pot.clear()
    deck.reset()
    deck.shuffle()

    for player in players:
        player.reset_for_hand()

    # Move dealer button
    _advance_dealer()

    # Post blinds
    _post_blinds()

    # Deal hole cards
    _deal_hole_cards()

    # Start preflop betting
    current_street = Street.PREFLOP
    _start_betting_round()

func _advance_dealer() -> void:
    var active = _get_active_players()
    var current_idx = 0
    for i in range(active.size()):
        if active[i].seat == dealer_position:
            current_idx = i
            break
    dealer_position = active[(current_idx + 1) % active.size()].seat
    _update_dealer_button()

func _post_blinds() -> void:
    var active = _get_active_players()
    var dealer_idx = _get_player_index_by_seat(dealer_position)

    # Small blind
    var sb_idx = (dealer_idx + 1) % active.size()
    var sb_player = active[sb_idx]
    var sb_amount = mini(config.small_blind, sb_player.chips)
    sb_player.post_blind(sb_amount)
    pot.add(sb_amount, sb_player)

    # Big blind
    var bb_idx = (dealer_idx + 2) % active.size()
    var bb_player = active[bb_idx]
    var bb_amount = mini(config.big_blind, bb_player.chips)
    bb_player.post_blind(bb_amount)
    pot.add(bb_amount, bb_player)

func _deal_hole_cards() -> void:
    var active = _get_active_players()

    # Deal 2 cards to each player
    for i in range(2):
        for player in active:
            var card = deck.deal()
            player.receive_card(card)

func _start_betting_round() -> void:
    var active = _get_active_players()

    betting_round = BettingRound.new()
    betting_round.initialize(active, pot, config.big_blind if current_street == Street.PREFLOP else 0)
    betting_round.round_complete.connect(_on_betting_complete)
    betting_round.action_required.connect(_on_action_required)

    betting_round.start()

func _on_action_required(player: Player, valid_actions: Array) -> void:
    # Emit to UI or AI
    pass

func _on_betting_complete() -> void:
    # Reset bets for next street
    for player in players:
        player.current_bet = 0

    _advance_street()

func _advance_street() -> void:
    var active = _get_active_players()

    # Check for early end
    if active.size() <= 1:
        _award_pot(active)
        return

    match current_street:
        Street.PREFLOP:
            current_street = Street.FLOP
            _deal_flop()
        Street.FLOP:
            current_street = Street.TURN
            _deal_turn()
        Street.TURN:
            current_street = Street.RIVER
            _deal_river()
        Street.RIVER:
            current_street = Street.SHOWDOWN
            _showdown()
            return

    street_changed.emit(_street_name())
    _start_betting_round()

func _deal_flop() -> void:
    deck.burn()
    for i in range(3):
        var card = deck.deal()
        community_cards.append(card)
        _display_community_card(card, i)

func _deal_turn() -> void:
    deck.burn()
    var card = deck.deal()
    community_cards.append(card)
    _display_community_card(card, 3)

func _deal_river() -> void:
    deck.burn()
    var card = deck.deal()
    community_cards.append(card)
    _display_community_card(card, 4)

func _showdown() -> void:
    showdown_started.emit()

    var active = _get_active_players()
    var results: Array[Dictionary] = []

    for player in active:
        var hand_result = HandEvaluator.evaluate(player.hole_cards, community_cards)
        results.append({
            "player": player,
            "result": hand_result
        })

    # Sort by hand strength
    results.sort_custom(func(a, b):
        return a["result"].compare_to(b["result"]) > 0
    )

    # Find winners (may be multiple for split pot)
    var winners: Array[Player] = [results[0]["player"]]
    for i in range(1, results.size()):
        if results[i]["result"].compare_to(results[0]["result"]) == 0:
            winners.append(results[i]["player"])
        else:
            break

    _award_pot(winners)

func _award_pot(winners: Array[Player]) -> void:
    var payouts = pot.distribute(winners)

    for player in payouts:
        player.add_chips(payouts[player])

    hand_complete.emit(winners)

func _get_active_players() -> Array[Player]:
    return players.filter(func(p): return not p.is_folded and p.chips > 0)

func _get_player_index_by_seat(seat: int) -> int:
    for i in range(players.size()):
        if players[i].seat == seat:
            return i
    return 0

func _street_name() -> String:
    return Street.keys()[current_street]

func _display_community_card(card: Card, index: int) -> void:
    var slot = community_display.get_child(index)
    slot.add_child(card)
    await card.flip(true)

func _update_dealer_button() -> void:
    # Position dealer button at correct seat
    pass
```

### Player Class

```gdscript
# player.gd
class_name Player
extends RefCounted

signal chips_changed(new_amount: int)
signal cards_received(cards: Array[Card])
signal action_performed(action: String, amount: int)

var player_id: String
var display_name: String
var seat: int = -1
var chips: int = 0
var current_bet: int = 0
var hole_cards: Array[Card] = []
var is_folded: bool = false
var is_all_in: bool = false
var is_sitting_out: bool = false

func initialize(id: String, name: String, starting_chips: int) -> void:
    player_id = id
    display_name = name
    chips = starting_chips

func reset_for_hand() -> void:
    hole_cards.clear()
    current_bet = 0
    is_folded = false
    is_all_in = false

func receive_card(card: Card) -> void:
    hole_cards.append(card)
    cards_received.emit(hole_cards)

func post_blind(amount: int) -> void:
    var actual = mini(amount, chips)
    chips -= actual
    current_bet = actual
    if chips == 0:
        is_all_in = true
    chips_changed.emit(chips)

func bet(amount: int) -> void:
    var actual = mini(amount, chips)
    chips -= actual
    current_bet += actual
    if chips == 0:
        is_all_in = true
    chips_changed.emit(chips)
    action_performed.emit("bet", actual)

func fold() -> void:
    is_folded = true
    action_performed.emit("fold", 0)

func add_chips(amount: int) -> void:
    chips += amount
    chips_changed.emit(chips)

func can_act() -> bool:
    return not is_folded and not is_all_in and chips > 0
```

---

## Performance Guidelines

### Optimization Targets

| System | Target |
|--------|--------|
| Hand evaluation | < 5ms |
| Card animation | 60 FPS |
| Pot calculation | < 1ms |
| UI updates | < 16ms |

---

*This technical design covers the core poker gameplay systems. See [casino__poker-cards_metagame.md](casino__poker-cards_metagame.md) for tournament system and UI implementation.*
