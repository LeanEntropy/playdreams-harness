---
name: web-validate
description: Validate a web (Phaser/three.js) prototype, on request — typecheck + Biome lint + an advisory scan for deprecated Phaser 3 APIs. Use when the user asks, or when you want a quick compile check after TypeScript edits (engine == web); the Godot analog is `validate`, the Unity analog is `unity-validate`.
---

# Web validate

The web analog of `validate` / `unity-validate`. Static, no browser involved — the type-check +
lint check, not the runtime check (that's `web-smoke`). Runs on request only.

## When to use

- When the user asks for it, or when you want a quick compile check after TypeScript edits.
- Before `web-smoke`, so a smoke run is not spent on code that does not compile.
- Only when `config.json` engine is **web**. For Godot use `validate`, for Unity use `unity-validate`.

## Preconditions

1. **Engine is web** (`.playdreams/config.json` → `engine: "web"`). If not, stop — this is the web
   loop.
2. **An explicit prototype directory.** Every check below runs with an explicit `--dir <abs>` (or
   an equivalent `cwd`) pointing at one prototype's app root (e.g. `prototypes/<slug>/` in the
   workspace repo). There is no implicit "active prototype" — scope-state's active-prototype field
   is a UX default only, never the authority (see `_web-template-contract.md`).
3. **Dependencies installed** in that prototype (`node_modules` present — `npm install` at the
   workspace root if not, per the workspace's npm-workspaces setup).

## Steps

1. **Typecheck** — run the prototype's own script from its directory:
   ```bash
   npm run typecheck --prefix <prototypeDir>
   ```
   This is `tsc --noEmit` per the template contract. Strict mode is on; a stray `any` without a
   justifying comment is a standards violation even if `tsc` doesn't flag it — call it out
   separately from the pass/fail.
2. **Lint** — Biome, not ESLint/Prettier:
   ```bash
   npm run lint --prefix <prototypeDir>
   ```
3. **Advisory scan — deprecated Phaser 3 APIs.** Grep the prototype's `src/` for the v3 patterns
   listed in `agent-extensions/coding-standards.md`'s advisory table (`setPipeline(`, `setTintFill(`,
   `Phaser.Display.Masks.BitmapMask`, `Phaser.Geom.Point`, `Math.PI2`, `Phaser.Struct.Set`,
   `Phaser.Struct.Map`, raw `gl.` calls inside game code, a `DynamicTexture`/`RenderTexture` draw
   without a following `.render()`). This is **grep-level, not a type-aware check** — false
   positives are expected and fine.
   **Warn-only, never blocks.** List any hits with `file:line` and point at
   `agent-extensions/phaser-skills/v3-to-v4-migration/SKILL.md` for the fix — do not fail the check
   on advisory hits alone.

## Output

- **PASS** — 0 type errors AND 0 lint errors. Report any advisory warnings separately (they don't
  change PASS to FAIL).
- **FAIL** — type or lint errors present. List them grouped by file with the tool's own
  `file:line`; the implementation dispatch fixes and re-runs `web-validate` until clean.
- **UNAVAILABLE** — `node_modules` missing / npm scripts absent (a template not honoring the
  contract). Report as infrastructure/contract violation, not a code failure — fix the template
  contract gap first.

## Gotchas

- **Always pass an explicit `--dir`/`--prefix`.** Running from the workspace root without scoping
  to one prototype either fails (no `package.json` at that root) or silently checks the wrong app.
- **Biome, not ESLint/Prettier.** If a prototype grew an `.eslintrc`/`.prettierrc`, that's drift
  from the contract — flag it, don't silently honor it instead of Biome.
- A clean `web-validate` does **not** prove the game runs — it proves it compiles and lints. Runtime
  correctness (does it boot, does gameplay progress, is the console clean at runtime) is
  `web-smoke`'s job.
