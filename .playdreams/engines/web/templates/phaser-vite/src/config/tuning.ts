// Single source of truth for every gameplay constant. Promotion to Godot/Unity
// extracts this file verbatim, so keep it pure data (no imports, no logic) and
// keep the names stable. All positions/sizes are in DESIGN-space pixels; all
// speeds are pixels/second; all durations are seconds.

export const TUNING = {
  // Fixed design resolution. The world IS this rectangle (single-screen arena),
  // so world bounds never change with the viewport — that keeps the sim
  // deterministic regardless of device. FIT scaling letterboxes to fit.
  design: { width: 720, height: 1280 },

  // Deterministic sim: 60 Hz fixed timestep, default seed for testMode.
  sim: { hz: 60, defaultSeed: 42 },

  player: {
    radius: 26,
    maxSpeed: 330, // px/s at full stick
    accel: 16, // velocity approach rate (1/s); higher = snappier
  },

  pickup: {
    radius: 18,
    count: 6, // also the target score to win
  },

  hazard: {
    radius: 26,
    speed: 150, // px/s, bounces off walls
    penaltySeconds: 4, // time drained on contact
    knockback: 400, // px/s impulse pushing the player away
    hitCooldown: 0.8, // invulnerability window after a hit (s)
  },

  round: {
    durationSeconds: 30, // reach the target score before this hits zero
  },

  spawn: {
    margin: 96, // keep spawned entities this far from the walls
    minPlayerDistance: 190, // never spawn on top of the player start
  },

  touch: {
    stickRadius: 96, // virtual-stick base radius (design px)
    deadZone: 0.12, // ignore tiny stick displacements
    tapMaxMove: 18, // pointer travel under this = a tap, not a drag (design px)
    tapMaxMs: 300, // pointer held under this long = a tap
  },

  // Impact effects (systems/feel.ts), by size of hit. Pixels are design pixels. Display
  // only: these never change the sim. Guide: _game-feel.md.
  feel: {
    small: { freezeMs: 0, shakePx: 1.5, shakeMs: 100, squash: 0.9, sparks: 5 },
    normal: { freezeMs: 40, shakePx: 5, shakeMs: 200, squash: 0.75, sparks: 8 },
    big: { freezeMs: 90, shakePx: 13, shakeMs: 400, squash: 0.6, sparks: 18 },
  },

  hud: {
    margin: 28, // inset from the safe-area edge (design px)
  },
} as const;

export type Tuning = typeof TUNING;
