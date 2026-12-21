# Godot Engine Module

This directory is the **Godot engine module** of the PlayDreams framework. It
holds everything that is specific to building games in Godot: agent
extensions, the targeted-version + risk record, and any engine-specific
recipes that don't belong at the cross-engine top level.

## Layout

- `VERSION.md` — Godot version this project targets + a post-cutoff risk
  timeline. Code-writing agents must read it before suggesting any Godot API.
- `agent-extensions/` — Godot-specific on-demand and auto-loaded extension
  files (coding standards, shader recipes, GUT testing, addon-library helper,
  performance patterns, godot-docs pointer, godot-engineering MCP helper).

## When this loads

Today, this module is referenced explicitly from CLAUDE.md. The engine-adapter
loader that activates the right engine module based on `.playdreams/config.json`
is a future work-stream (strategic plan #5). Until that lands, the orchestrator
loads what CLAUDE.md tells it to load.

## When this expands

Sibling modules `.playdreams/engines/unity/` and `.playdreams/engines/threejs/`
are scaffolded only when needed. They share the same shape: `VERSION.md` +
`agent-extensions/` + (eventually) engine-specific MCP set.

Character Studio runtime: `node .playdreams/scripts/characters-engine.mjs install` copies the addon into `<gameDir>/addons/playdreams_characters` (`check` reports pass / fail / absent).
