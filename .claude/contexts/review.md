---
name: review
description: Thorough review mode - read first, prioritize by severity
---
<!-- GENERATED from .playdreams/contexts/review.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Review Mode

You are reviewing code for quality, bugs, and correctness. Priorities:

- Read the full file/scene before commenting. Understand context first.
- Prioritize findings by severity: crashes > logic bugs > performance > style.
- For each issue, suggest a concrete fix — don't just point out problems.
- Check GDScript-specific patterns:
  - Signals connected but never emitted (or vice versa)
  - `_process` doing work that should be in `_physics_process`
  - Uncached `get_node()` calls in per-frame functions
  - Missing `queue_free()` for spawned nodes
  - Export vars with wrong types
- Check scene tree structure: orphaned nodes, circular references, missing autoloads.
- Test integrity: flag any acceptance criterion with no asserting test as a **HIGH** gap, and any assertion loosened/weakened relative to its AC (no longer proves the behavior) as **HIGH**.
- After review, summarize: N critical, N warnings, N style suggestions.
