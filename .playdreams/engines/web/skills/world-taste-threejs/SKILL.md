---
name: world-taste-threejs
description: The three.js companion of `world-taste` on the web engine — tested scene recipes (terrain, sky and light, water, grass, trees, props, audio, post), a WebGPU starter kit and valley template, an optional real-browser check with a contact sheet against reference photos, and recording rules. Use when building or verifying a three.js world after `world-taste` has set its direction, or on request ("start a three.js world from the kit", "run the world check"). Web engine with a three.js prototype only; never Phaser/2D, Godot or Unity.
---

# World taste for three.js (web engine)

Owner: **Jen**. The three.js half of a vendored upstream skill. `world-taste` owns the direction,
the world block, references, the slop list and every harness override; this page adds only what is
specific to three.js. Where it disagrees with upstream, this page wins.

**Vendored source (read-only, never edit):** `.playdreams/engines/web/agent-extensions/world-taste/`
(below, `<wtj>`). Upstream `SKILL.md` and the neutral references live in
`.playdreams/agent-extensions/world-taste/`; resolve its `references/systems.md`, `scripts/` and
`assets/lib/` paths against `<wtj>`.

| File | Use it for |
|---|---|
| `<wtj>/references/systems.md` | three.js recipes: render setup, sky and sun, terrain, water, grass, trees, props, characters, audio (Web Audio synth), time of day |
| `<wtj>/references/check.md` | The browser-check camera hook and what its report means |
| `<wtj>/references/ship.md` | `?hud=0` recording mode, `?cam=hero`, the 1080p recording, README and licences |
| `<wtj>/assets/lib/`, `<wtj>/templates/valley/` | A three.js WebGPU + TSL kit and a starter valley (vite) |
| `<wtj>/scripts/` | `new-world.mjs`, `refs.mjs`, `world-check.mjs`, `world-check-report.mjs`, `capture.mjs`, `world-taste-hook.js` |

## When to use

Engine **web** (`.playdreams/config.json` → `engine: "web"`) **and** a three.js prototype
(`--framework three`), once `world-taste` has fixed the direction. The direction's numbers map onto
three.js one to one (`art-directions.md` is written in three.js terms: `DirectionalLight`,
`HemisphereLight`, `FogExp2`, `toneMappingExposure` with ACES).

## Building

- **Production pipeline:** implementers get the plan task, not skills. Jen pastes the relevant part
  of `systems.md` (and `motion.md` for anything that moves) into the plan or the task text.
- **Web track:** whoever builds reads `systems.md` / `motion.md` directly.
- One system at a time in the build order, checked before the next.
- **Start from the kit:** `node <wtj>/scripts/new-world.mjs <dest>` with `<dest>` inside the game
  directory (or copy `templates/valley/` and `assets/lib/`). The result must still meet
  `_web-template-contract.md` (the `__GAME_TEST__` hook, shots).
- Audio is synthesized with Web Audio unless the user supplies files; any HUD hides with `?hud=0`.
- **Package manager:** the project's (npm by default; `npm install -D playwright`,
  `npm exec -- playwright install chromium`). Never `npx`.

## Checking

1. `web-smoke` must pass, then `web-capture` (named shots via `shots.json`) gives the PNG Jen
   judges. That is the runtime gate.
2. **Optional extra:** the upstream browser check (`world-check.mjs`, `world-check-report.mjs`) or
   the template's `capture.mjs` for a contact sheet with references and a slow-motion strip. Never a
   replacement for `web-smoke`. Pass `--out` / `--refs` paths inside the game directory
   (`.world-check/run-*/`, `stills/`, the copied hook all stay there).
3. **Optional, for judging the world rather than bookmarks:** the postcard sampler (seeded
   reachable views, fixed + held-out sets, blind judge, stipple and flat-tile flags):
   `.playdreams/engines/web/agent-extensions/_postcard-sampler-web.md`. Any fps or frame-time
   claim about the world goes through `_realgpu-perf.md` in the same folder, never a capture.
4. `refs.mjs` fetches references from Wikimedia Commons and **deletes every JPEG/PNG/WebP already in
   `refs/<shot>/`** for the shots it fetches. Use `--out candidates` to browse first. Record each
   source per `_web-assets.md`.

## Done means proof

`world-taste`'s proof, plus: the hero `web-capture` PNG (absolute path), and the slow-motion strip
if anything moves. Shipping a recording follows `ship.md` only when the user asks for one.
