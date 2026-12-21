---
name: validate
description: Validate GDScript code before committing. Run after writing or editing any .gd file. Checks for syntax errors, undefined references, and API usage.
---
<!-- GENERATED from .playdreams/engines/godot/skills/validate/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Validate Project

Run validation checks on the Godot project to catch errors before building.

## When to Use

- Before committing code changes
- After making significant modifications
- When the execute-plan skill requires validation
- Anytime you want to verify code is correct

## Validation Steps

### 1. Check API Usage Against CLAUDE.md

Read CLAUDE.md and verify:
- All singleton/autoload references use correct names (compare against `[autoload]` in `project.godot`)
- All method calls use correct signatures
- No conflicts with existing class_name definitions

### 2. Verify File References

For each modified/created file:
- Check that `preload()` and `load()` paths exist
- Verify `extends` references valid classes/scripts
- Ensure instanced scenes exist

### 3. Run the decidable Godot rules (RTL / locale awareness)

```bash
node .playdreams/scripts/godot-decidable-rules.mjs
```

Exit `0` = clean, or skipped because there is no Godot project here; exit `1` = findings, printed with
the fix. **Every finding is advisory** — report them, do not fail validation on them. Add `--json` for a
machine-readable result, `--project <dir>` to scan a tree other than this one.

The headline rule answers one question: **is the application locale pinned?** Godot seeds the app
locale from the *device* locale at startup even in an English-only game with zero translations, and
`root_node_layout_direction` defaults to "from the application locale" — so on a Hebrew or Arabic
device every `Control` mirrors. This shipped to production once. **No screenshot can catch it**, because
every screenshot the harness takes is English — which is exactly why it is a check and not a look.
Background and the fix: `engines/godot/agent-extensions/coding-standards.md` § Right-to-left layout.

### 4. Run the compile gate

Godot-3 syntax, security and the autoload `class_name` collision are already checked by the
write-time hook on every `.gd` write; this gate is compile-truth.

- **Project-wide:** the sanctioned headless import, then a one-file GUT run (bounded; `-gtest` alone).
  Both are Node runners, so the same two lines work in bash, zsh and PowerShell:

```bash
node .playdreams/scripts/godot-import.mjs
node .playdreams/scripts/run-smoke.mjs res://tests/<one_test>.gd --timeout-ms 120000
```

Both resolve `GODOT_BIN` from the harness env layers. `godot-import.mjs`: exit 0 complete, 2
unverifiable. `run-smoke.mjs` with one test file runs `-gtest=<file>` alone, kills the run at the
bound (`status:"timeout"` — a parse-error suspect first) and fails on any `SCRIPT ERROR`, including a
parse error GUT itself exits 0 on. A one-file run writes **no** verify record — only the boot smoke stamps
`smoke`, so a compile check can never stand in for the runtime gate. Never hand-roll `timeout 120 godot …`: `timeout` is not on Windows
or stock macOS.
Never gate on `godot --check-only`: it has an autoload blind spot — it parses a script without
registering autoload singletons, so a script referencing one false-fails, and a pass proves nothing
about scripts that do. If Godot is unavailable, steps 1–3 still apply — report **PARTIAL** (below),
never claim PASS without the compile gate.

## Output Format

Report validation results:
- **PASS**: All checks passed, including the compile gate — safe to proceed. List any advisory
  step-3 findings alongside the PASS; they do not downgrade it.
- **PARTIAL**: Steps 1–3 clean, but the compile gate could not run (no godot binary) — say so explicitly
- **FAIL**: Issues found, list them with file:line references
