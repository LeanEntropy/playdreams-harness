# Progressive Horror Through Typography

## Overview

Typography-based horror uses text corruption, font manipulation, and visual distortion to create psychological tension. Instead of jump scares, this approach slowly degrades the player's interface, making the familiar feel alien. This document analyzes TheTypingExperiment's DDLC-inspired corruption system featuring four character sets, day-based escalation, corruption probability control, and word-level targeting.

## When to Use

- Psychological horror games
- Mystery/thriller games with unreliable narrators
- Any game wanting to break the fourth wall through UI corruption
- Games with text-heavy interfaces that can be subverted

---

## Architecture

```
CorruptionManager (Autoload)
  +-- CORRUPTION_SETS: Dictionary of 4 character maps
  +-- corruption_probability: float (0.0-1.0)
  +-- corruption_intensity: float (0.0-2.0)
  +-- current_corruption_set: String
  +-- corrupted_words_cache: Dictionary (LRU, max 1000)
  |
DayManager (Autoload)
  +-- Configures corruption per day
  +-- Controls which words get corrupted
  |
CorruptionAnimationManager
  +-- Visual effects (screen shake, color shifts)
```

---

## Corruption Character Sets

Four distinct corruption styles create escalating unease:

### 1. Unicode Glitch (Day 3)

Replaces characters with visually similar but "wrong" Unicode variants:

```
"hello world" -> "ħëłłø ẅøŕłԁ"
```

```gdscript
"unicode_glitch": {
    "a": "ą", "b": "ҍ", "c": "ç", "d": "ԁ", "e": "ë",
    "f": "ƒ", "g": "ğ", "h": "ħ", "i": "ï", "j": "ʝ",
    # ... full alphabet
}
```

**Feel**: Something is subtly wrong. Characters look almost right but not quite.

### 2. Block Corruption

Replaces characters with geometric block elements:

```
"hello world" -> "■▯▰▰▲ ◊▲▽▰◇"
```

**Feel**: Text becomes unreadable shapes. Information is lost.

### 3. Symbol Corruption

Replaces characters with mathematical and currency symbols:

```
"hello world" -> "ℏ€λλΩ ωΩ®λ∂"
```

**Feel**: Text becomes occult/arcane. Meaning shifts.

### 4. Zalgo Lite (Day 4)

Adds combining diacritical marks for a "glitched" appearance:

```
"hello world" -> "ḩe̸l̸l̸o̧ w̨o̧r̷l̸d̷"
```

**Feel**: Text is corrupting in real-time, as if being consumed.

---

## Day-Based Escalation

TheTypingExperiment uses a 5-day structure where corruption intensifies each day:

```gdscript
func configure_for_day(day_number: int) -> void:
    match day_number:
        1:  # Normal - no corruption
            set_corruption_enabled(false)
        2:  # CAPS corruption (mildest)
            set_corruption_enabled(true)
            set_corruption_set("unicode_glitch")
            set_corruption_probability(0.0)  # Manual targeting
        3:  # Unicode glitch
            set_corruption_enabled(true)
            set_corruption_set("unicode_glitch")
        4:  # Zalgo lite
            set_corruption_enabled(true)
            set_corruption_set("zalgo_lite")
        5:  # Symbol corruption (most severe)
            set_corruption_enabled(true)
            set_corruption_set("symbol_corruption")
```

### Escalation Timeline

| Day | Corruption Type | Corrupted Words | Intensity | Player Reaction |
|-----|----------------|-----------------|-----------|----------------|
| 1 | None | None | 0% | Normal, establishes baseline |
| 2 | CAPS only | Specific keywords | Low | "That's weird..." |
| 3 | Unicode glitch | More keywords | Medium | "Something is wrong" |
| 4 | Zalgo | Many words | High | "This is unsettling" |
| 5 | Symbols | Most words | Maximum | "I need to escape" |

---

## Word-Level Corruption

### Random Corruption

```gdscript
func apply_corruption_to_text(text: String) -> String:
    if not corruption_enabled:
        return text

    var words = text.split(" ")
    var corrupted_words: PackedStringArray = []

    for word in words:
        if should_corrupt_word():
            corrupted_words.append(corrupt_entire_word(word))
        else:
            corrupted_words.append(word)

    return " ".join(corrupted_words)

func should_corrupt_word() -> bool:
    return randf() < (corruption_probability * corruption_intensity)
```

### Targeted Corruption

For narrative-driven corruption, specific words are corrupted while others remain clean:

```gdscript
func apply_day_corruption(
    text: String,
    corruption_words: Array,
    corruption_type: String
) -> String:
    var words = text.split(" ")
    var corrupted_words: PackedStringArray = []

    for word in words:
        if word in corruption_words:
            corrupted_words.append(
                _corrupt_word_with_type(word, corruption_type)
            )
        else:
            corrupted_words.append(word)

    return " ".join(corrupted_words)
```

This allows the narrative designer to corrupt only thematically relevant words (e.g., "escape", "help", "truth"), creating meaning through corruption.

---

## Word Corruption with Caching

For consistency, the same word always corrupts to the same output within a session:

```gdscript
func corrupt_entire_word(word: String) -> String:
    var cache_key = word + "_" + current_corruption_set
    if corrupted_words_cache.has(cache_key):
        return corrupted_words_cache[cache_key]

    var corruption_map = CORRUPTION_SETS[current_corruption_set]
    var result = ""
    for i in range(word.length()):
        result += corruption_map.get(word[i], word[i])

    _add_to_cache(cache_key, result)
    return result
```

### Cache Memory Management

LRU-style eviction prevents unbounded memory growth:

```gdscript
const MAX_CACHE_SIZE: int = 1000

func _add_to_cache(key: String, value: String) -> void:
    if corrupted_words_cache.size() >= MAX_CACHE_SIZE:
        # Remove oldest 25%
        var keys_to_remove: Array[String] = []
        var remove_limit = MAX_CACHE_SIZE / 4
        for cache_key in corrupted_words_cache:
            keys_to_remove.append(cache_key)
            if keys_to_remove.size() >= remove_limit:
                break
        for remove_key in keys_to_remove:
            corrupted_words_cache.erase(remove_key)

    corrupted_words_cache[key] = value
```

---

## Configuration

### Corruption Controls

| Parameter | Range | Effect |
|-----------|-------|--------|
| `corruption_enabled` | bool | Master on/off switch |
| `corruption_probability` | 0.0-1.0 | Per-word corruption chance |
| `corruption_intensity` | 0.0-2.0 | Multiplier on probability |
| `current_corruption_set` | String | Which character map to use |

### Pacing Guidelines

| Pacing | Probability | Intensity | Duration |
|--------|------------|-----------|----------|
| Subtle hint | 0.05 | 0.5 | 1-2 words per paragraph |
| Noticeable | 0.15 | 1.0 | 2-4 words per paragraph |
| Alarming | 0.30 | 1.0 | Every third word |
| Overwhelming | 0.50 | 1.5 | Half the text |
| Total | 1.0 | 2.0 | Everything corrupted |

### Narrative Timing

- **Establish normal** (Day 1): The player must know what "normal" looks like before corruption means anything.
- **First hint** (Day 2): One or two words, easy to dismiss as a glitch.
- **Confirmation** (Day 3): Multiple words, player recognizes something is deliberately wrong.
- **Escalation** (Day 4): Different corruption style confirms it is getting worse.
- **Climax** (Day 5): Maximum corruption, player understands urgency.

---

## Preview System

For settings UI and testing, preview corruption without changing active settings:

```gdscript
func preview_corruption(
    text: String,
    corruption_set_name: String = ""
) -> String:
    var original_set = current_corruption_set
    var original_enabled = corruption_enabled

    if not corruption_set_name.is_empty():
        current_corruption_set = corruption_set_name
    corruption_enabled = true

    var result = apply_corruption_to_text(text)

    # Restore
    current_corruption_set = original_set
    corruption_enabled = original_enabled

    return result
```

---

## Integration Notes

- **Signal on corruption**: `corruption_applied` signal emits original and corrupted text, allowing other systems to react (screen flicker, sound distortion).
- **Cache clearing on set change**: When switching corruption sets, clear the cache to prevent stale mappings.
- **Font considerations**: Unicode glitch corruption requires a font with broad Unicode support. Missing glyphs render as boxes, which may or may not be desirable.
- **Accessibility**: Consider providing an option to reduce or disable corruption effects for players with reading difficulties.

## Common Pitfalls

1. **Starting with corruption**: If the game opens with corrupted text, there is no baseline "normal" for comparison. Always establish what clean text looks like first.
2. **Corrupting UI elements**: Menu buttons and critical UI should remain readable. Corrupt narrative text, not functional UI.
3. **Inconsistent word corruption**: Without caching, the same word corrupts differently each frame, creating unreadable flickering instead of unsettling stability.
4. **Too fast escalation**: Moving from clean to fully corrupted in under 5 minutes does not give the player time to feel unease. Spread corruption across 30+ minutes of gameplay.
5. **Only visual corruption**: Typography corruption is most effective when paired with audio distortion, color shifts, and behavioral changes. Corruption in isolation feels like a bug.
