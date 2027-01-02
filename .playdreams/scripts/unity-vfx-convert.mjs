// unity-vfx-convert.mjs — the decidable part of porting a Unity ParticleSystem to Godot CPUParticles2D.
// Pure functions, zero deps. The non-decidable fits (Limit Velocity dampen -> linear damping, random
// velocity-over-lifetime) are prose in engines/godot/agent-extensions/_godot-vfx-effects.md.
//
// Two scale spaces, never mixed:
//   world  — Unity units -> Godot px via k = viewportHeightPx / (2 x orthographicSize). Gravity lives here.
//   canvas — Unity canvas (reference) px -> Godot px via godotWidth / canvasRefWidth. startSpeed/startSize live here.

const UNITY_GRAVITY = 9.81; // m/s^2, Physics2D default
const REL_TOL = 0.005; // 0.5% — numbers are hand-copied from inspectors
const FPS = 60;

function positive(name, v) {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
    throw new Error(`unity-vfx-convert: ${name} must be a positive number, got ${v}`);
  }
  return v;
}

function close(a, b) {
  return Math.abs(a - b) <= REL_TOL * Math.max(Math.abs(a), Math.abs(b));
}

/** Godot px per Unity world unit for an orthographic camera filling the viewport height. */
export function pxPerUnit(viewportHeightPx, orthographicSize) {
  return (
    positive("viewportHeightPx", viewportHeightPx) /
    (2 * positive("orthographicSize", orthographicSize))
  );
}

/** Unity canvas reference px -> Godot px. */
export function canvasRatio(godotWidth, canvasRefWidth) {
  return positive("godotWidth", godotWidth) / positive("canvasRefWidth", canvasRefWidth);
}

/** Unity gravityModifier -> Godot px/s^2. World-space: scaled by k, NEVER by the canvas ratio. */
export function gravityPxPerSec2(gravityModifier, k) {
  return gravityModifier * UNITY_GRAVITY * positive("k", k);
}

/**
 * Assert the world and canvas scales agree; throws loudly on mismatch.
 * cfg: { viewportHeightPx, orthographicSize, canvasRefWidth, canvasRefHeight, godotWidth,
 *        measuredPxPerUnit?, sprite?: { canvasPx, worldUnits } }
 * Returns { k, ratio }.
 */
export function crossCheck(cfg) {
  const k = pxPerUnit(cfg.viewportHeightPx, cfg.orthographicSize);
  const ratio = canvasRatio(cfg.godotWidth, cfg.canvasRefWidth);
  const refH = positive("canvasRefHeight", cfg.canvasRefHeight);
  if (
    cfg.measuredPxPerUnit !== undefined &&
    !close(positive("measuredPxPerUnit", cfg.measuredPxPerUnit), k)
  ) {
    throw new Error(
      `unity-vfx-convert cross-check failed: measured ${cfg.measuredPxPerUnit} px/unit != camera k ${k.toFixed(3)}`,
    );
  }
  // One canvas px expressed in world units, then to Godot px, must equal the canvas ratio.
  const viaWorld = 1 * ((2 * cfg.orthographicSize) / refH) * (cfg.measuredPxPerUnit ?? k);
  if (!close(viaWorld, ratio)) {
    throw new Error(
      `unity-vfx-convert cross-check failed: canvas px via world = ${viaWorld.toFixed(4)} but canvas ratio = ${ratio.toFixed(4)} (aspect or camera mismatch)`,
    );
  }
  if (cfg.sprite) {
    const viaCanvas = positive("sprite.canvasPx", cfg.sprite.canvasPx) * ratio;
    const viaUnits = positive("sprite.worldUnits", cfg.sprite.worldUnits) * k;
    if (!close(viaCanvas, viaUnits)) {
      throw new Error(
        `unity-vfx-convert cross-check failed: sprite maps to ${viaCanvas.toFixed(2)} px via canvas but ${viaUnits.toFixed(2)} px via world`,
      );
    }
  }
  return { k, ratio };
}

/** Bake Unity simulationSpeed in: lifetimes / s, speeds x s, gravity x s^2. */
export function applySimulationSpeed({ lifetime, speed, gravity }, simulationSpeed = 1) {
  const s = positive("simulationSpeed", simulationSpeed);
  return { lifetime: lifetime / s, speed: speed * s, gravity: gravity * s * s };
}

/**
 * Convert the decidable ParticleSystem fields to CPUParticles2D values. Runs crossCheck first.
 * ps: { startLifetime, startSpeed, startSize, gravityModifier = 0, simulationSpeed = 1 }
 * Returns { lifetime, initialVelocity, scale, gravity, k, ratio } (gravity is +y px/s^2).
 */
export function convertParticleSystem(cfg, ps) {
  const { k, ratio } = crossCheck(cfg);
  const timed = applySimulationSpeed(
    {
      lifetime: ps.startLifetime,
      speed: ps.startSpeed * ratio,
      gravity: gravityPxPerSec2(ps.gravityModifier ?? 0, k),
    },
    ps.simulationSpeed ?? 1,
  );
  return {
    lifetime: timed.lifetime,
    initialVelocity: timed.speed,
    scale: ps.startSize * ratio,
    gravity: timed.gravity,
    k,
    ratio,
  };
}

/**
 * Timing check: percentage (0-100) of pieces gone at time t, from a 60 fps simulated trajectory.
 * A piece is gone when its lifetime has elapsed or it has left `bounds`.
 * pieces: [{ lifetime, x?, y?, vx?, vy? }] in Godot px and px/s (+y down).
 * opts: { gravity? (px/s^2, +y), damping? (px/s^2, Godot linear damping), bounds?: {minX,maxX,minY,maxY} }
 */
export function percentGoneAt(pieces, t, opts = {}) {
  if (pieces.length === 0) return 0;
  const g = opts.gravity ?? 0;
  const damping = opts.damping ?? 0;
  const b = opts.bounds;
  const dt = 1 / FPS;
  let gone = 0;
  for (const p of pieces) {
    if (t >= p.lifetime) {
      gone++;
      continue;
    }
    if (!b) continue;
    let x = p.x ?? 0;
    let y = p.y ?? 0;
    let vx = p.vx ?? 0;
    let vy = p.vy ?? 0;
    let out = false;
    for (let age = 0; age < t - 1e-9; age += dt) {
      const step = Math.min(dt, t - age);
      vy += g * step;
      if (damping > 0) {
        const sp = Math.hypot(vx, vy);
        const next = Math.max(0, sp - damping * step);
        const f = sp > 0 ? next / sp : 0;
        vx *= f;
        vy *= f;
      }
      x += vx * step;
      y += vy * step;
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) {
        out = true;
        break;
      }
    }
    if (out) gone++;
  }
  return (gone / pieces.length) * 100;
}
