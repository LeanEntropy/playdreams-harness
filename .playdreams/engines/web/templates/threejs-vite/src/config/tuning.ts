// Single source of truth for every gameplay constant. Promotion to Godot/Unity
// extracts this file verbatim, so keep it pure data (no imports, no logic) and
// keep the names stable. The world is a flat XZ arena (Y is up); all positions
// and sizes are in WORLD UNITS, speeds in units/second, durations in seconds.

export const TUNING = {
  // The play field is a fixed square on the ground plane. The sim works in
  // [0, width] x [0, depth] space (origin at a corner, like a 2D grid) so the
  // deterministic logic stays simple; the view re-centres it on the world origin
  // (see render/scene.ts). World bounds never change with the viewport, which is
  // what keeps the sim deterministic across devices.
  design: { width: 24, depth: 24 },

  // Deterministic sim: 60 Hz fixed timestep, default seed for testMode.
  sim: { hz: 60, defaultSeed: 42 },

  player: {
    radius: 0.7, // sim footprint radius (collision)
    maxSpeed: 7, // units/s at full stick
    accel: 14, // velocity approach rate (1/s); higher = snappier
    capsuleRadius: 0.45, // visual capsule
    capsuleLength: 0.9, // visual capsule straight section
  },

  pickup: {
    radius: 0.6, // sim collision radius
    count: 6, // also the target score to win
    orbRadius: 0.5, // visual sphere
    floatHeight: 0.9, // orb hovers this high off the ground
  },

  hazard: {
    radius: 0.85, // sim collision radius
    speed: 3.6, // units/s, bounces off walls
    penaltySeconds: 4, // time drained on contact
    knockback: 9, // units/s impulse pushing the player away
    hitCooldown: 0.8, // invulnerability window after a hit (s)
    meshRadius: 0.8, // visual icosahedron
  },

  round: {
    durationSeconds: 30, // reach the target score before this hits zero
  },

  spawn: {
    margin: 3, // keep spawned entities this far from the walls (units)
    minPlayerDistance: 5, // never spawn on top of the player start (units)
  },

  camera: {
    fov: 55,
    near: 0.1,
    far: 200,
    // Third-person chase offset from the player (world units): up and behind.
    offset: { x: 0, y: 12, z: 13 },
    lag: 0.16, // follow smoothing time-constant (s); lower = snappier
  },

  // Camera shake by size of hit, in world units (0.026 is about one pixel on a screen
  // whose shorter side is 720). Display only. Guide: _game-feel.md.
  feel: {
    small: { shake: 0.04, seconds: 0.1 },
    normal: { shake: 0.14, seconds: 0.2 },
    big: { shake: 0.35, seconds: 0.4 },
  },

  touch: {
    stickRadius: 72, // virtual-stick base radius (CSS px)
    deadZone: 0.12, // ignore tiny stick displacements
    tapMaxMove: 14, // pointer travel under this = a tap, not a drag (CSS px)
    tapMaxMs: 300, // pointer held under this long = a tap
  },

  render: {
    maxDpr: 2, // cap device-pixel-ratio so a 3x phone never blows the fill budget
  },

  hud: {
    margin: 16, // inset from the safe-area edge (CSS px)
  },
} as const;

export type Tuning = typeof TUNING;
