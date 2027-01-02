# Tycoon/Construction Management Metagame Design (Godot 4.6 / 4.7)

> **Related:** See [casual__simulation__tycoon-crafting.md](casual__simulation__tycoon-crafting.md) for core gameplay systems, architecture, and scene tree.

## Overview

Metagame systems for tycoon games: staff management, research/unlock progression, and save/load.

---

## Staff Manager

```gdscript
extends Node

signal staff_hired(staff: Staff)
signal staff_fired(staff: Staff)
signal staff_quit(staff: Staff)

var all_staff: Array[Staff] = []

func hire_staff(data: StaffData) -> Staff:
    if not EconomyManager.can_afford(data.hiring_cost):
        return null

    EconomyManager.spend(data.hiring_cost, "hiring", data.display_name)

    var staff = _create_staff(data)
    all_staff.append(staff)
    staff_hired.emit(staff)

    return staff

func _create_staff(data: StaffData) -> Staff:
    var staff_scene = preload("res://scenes/entities/staff.tscn")
    var staff = staff_scene.instantiate()
    staff.data = data
    get_tree().current_scene.add_child(staff)
    return staff

func fire_staff(staff: Staff) -> void:
    all_staff.erase(staff)
    if staff.assigned_building:
        staff.assigned_building.unassign_staff(staff)
    staff_fired.emit(staff)
    staff.queue_free()

func get_all_staff() -> Array[Staff]:
    return all_staff

func get_staff_by_type(type: String) -> Array[Staff]:
    var result: Array[Staff] = []
    for staff in all_staff:
        if staff.data.staff_type == type:
            result.append(staff)
    return result

func get_unassigned_staff() -> Array[Staff]:
    var result: Array[Staff] = []
    for staff in all_staff:
        if staff.assigned_building == null:
            result.append(staff)
    return result

func auto_assign_staff() -> void:
    var unassigned = get_unassigned_staff()
    var understaffed_buildings = BuildingSystem.get_understaffed_buildings()

    for building in understaffed_buildings:
        for required_type in building.data.staff_required:
            for staff in unassigned:
                if staff.data.staff_type == required_type:
                    building.assign_staff(staff)
                    unassigned.erase(staff)
                    break

func update_staff_happiness() -> void:
    for staff in all_staff:
        staff.update_happiness()

        if staff.happiness <= 0:
            staff_quit.emit(staff)
            all_staff.erase(staff)
            staff.queue_free()
```

---

## Research System

```gdscript
extends Node

signal research_started(research: ResearchData)
signal research_completed(research: ResearchData)
signal research_unlocked(research: ResearchData)

var completed_research: Array[String] = []
var current_research: ResearchData = null
var research_progress: float = 0.0

var available_research: Array[ResearchData] = []

func _ready() -> void:
    _load_research_tree()
    _update_available()

func _load_research_tree() -> void:
    var dir = DirAccess.open("res://resources/research/")
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        while file_name != "":
            if file_name.ends_with(".tres"):
                var research = load("res://resources/research/" + file_name)
                available_research.append(research)
            file_name = dir.get_next()

func _process(delta: float) -> void:
    if current_research:
        research_progress += delta
        if research_progress >= current_research.research_time:
            _complete_research()

func start_research(research: ResearchData) -> bool:
    if current_research:
        return false

    if not _can_research(research):
        return false

    if not EconomyManager.spend(research.cost, "research", research.display_name):
        return false

    current_research = research
    research_progress = 0.0
    research_started.emit(research)

    return true

func _can_research(research: ResearchData) -> bool:
    # Check prerequisites
    for prereq in research.prerequisites:
        if prereq not in completed_research:
            return false

    # Already completed
    if research.id in completed_research:
        return false

    return true

func _complete_research() -> void:
    completed_research.append(current_research.id)

    # Unlock buildings
    for building_id in current_research.unlocks:
        BuildingSystem.unlock_building(building_id)

    # Apply bonuses
    for bonus in current_research.bonuses:
        _apply_bonus(bonus)

    research_completed.emit(current_research)
    current_research = null

    _update_available()

func _apply_bonus(bonus: Dictionary) -> void:
    match bonus.type:
        "income_multiplier":
            EconomyManager.income_multiplier *= bonus.value
        "maintenance_reduction":
            # Apply to all buildings
            pass
        "guest_satisfaction":
            GuestManager.satisfaction_modifier += bonus.value

func _update_available() -> void:
    for research in available_research:
        if _can_research(research):
            research_unlocked.emit(research)

func get_progress() -> float:
    if not current_research:
        return 0.0
    return research_progress / current_research.research_time

func is_unlocked(research_id: String) -> bool:
    return research_id in completed_research
```

---

## Data Formats

### Research Definition

```json
{
    "id": "advanced_rides",
    "display_name": "Advanced Rides",
    "description": "Unlock thrill rides",
    "cost": 5000,
    "research_time": 120,
    "prerequisites": ["basic_rides"],
    "unlocks": ["roller_coaster", "drop_tower"],
    "bonuses": [
        { "type": "guest_satisfaction", "value": 0.1 }
    ]
}
```

---

## Testing Checklist

- [ ] Staff assigns correctly
- [ ] Research unlocks buildings
- [ ] Loans and payments work
- [ ] Save/load preserves state

---

*This metagame document covers staff management and research progression for tycoon games in Godot 4.6 / 4.7.*
