// The whole game, as pure logic. No three.js, no rendering, no wall-clock time —
// just state advanced in fixed steps. renderGameToText() serialises from here,
// so tests read authoritative sim state rather than pixels. Determinism comes
// from: fixed dt (see FixedClock) + all randomness through the seeded Rng. The
// field is a flat ground plane; the player, orbs and hazard move in (x, z).

import { TUNING } from "../config/tuning";
import { Rng } from "../core/rng";
import type { InputIntent, SimEvent, SimState } from "./types";

const T = TUNING;

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function clampUnit(v: number): number {
  if (v < -1) return -1;
  if (v > 1) return 1;
  return v;
}

export class Simulation {
  readonly state: SimState;

  constructor(seed: number) {
    this.state = Simulation.createState(seed);
  }

  private static createState(seed: number): SimState {
    const rng = new Rng(seed);
    const cx = T.design.width / 2;
    const cz = T.design.depth / 2;
    const player = { x: cx, z: cz, vx: 0, vz: 0, hitCooldown: 0 };

    const pickups = [];
    for (let i = 0; i < T.pickup.count; i += 1) {
      const spot = Simulation.scatter(rng, cx, cz);
      pickups.push({ x: spot.x, z: spot.z, active: true });
    }

    const hz = Simulation.scatter(rng, cx, cz);
    const angle = rng.range(0, Math.PI * 2);
    const hazard = {
      x: hz.x,
      z: hz.z,
      vx: Math.cos(angle) * T.hazard.speed,
      vz: Math.sin(angle) * T.hazard.speed,
    };

    return {
      frame: 0,
      mode: "playing",
      score: 0,
      timeLeft: T.round.durationSeconds,
      seed,
      player,
      pickups,
      hazard,
      peakSpeed: 0,
      knockbacks: 0,
      events: [],
    };
  }

  // Rejection-sample a point inside the play margins and away from the player
  // start, so nothing spawns unreachable-in-a-wall or on top of the player.
  private static scatter(rng: Rng, px: number, pz: number): { x: number; z: number } {
    const margin = T.spawn.margin;
    const minDistSq = T.spawn.minPlayerDistance ** 2;
    let x = px;
    let z = pz;
    for (let tries = 0; tries < 32; tries += 1) {
      x = rng.range(margin, T.design.width - margin);
      z = rng.range(margin, T.design.depth - margin);
      const dx = x - px;
      const dz = z - pz;
      if (dx * dx + dz * dz >= minDistSq) {
        break;
      }
    }
    return { x, z };
  }

  reset(seed: number = this.state.seed): void {
    const fresh = Simulation.createState(seed);
    Object.assign(this.state, fresh);
    this.state.events.push({ type: "reset" });
  }

  step(input: InputIntent, dt: number): void {
    const s = this.state;
    s.frame += 1;

    if (s.mode !== "playing") {
      if (input.restart) {
        this.reset();
      }
      return;
    }

    s.timeLeft -= dt;
    if (s.timeLeft <= 0) {
      s.timeLeft = 0;
      s.mode = "lost";
      s.events.push({ type: "lose" });
      return;
    }

    this.updatePlayer(input, dt);
    this.updateHazard(dt);
    this.resolveHazard();
    this.resolvePickups();

    if (s.score >= T.pickup.count) {
      s.mode = "won";
      s.events.push({ type: "win" });
    }
  }

  private updatePlayer(input: InputIntent, dt: number): void {
    const p = this.state.player;
    let ix = clampUnit(input.x);
    let iz = clampUnit(input.z);
    const len = Math.hypot(ix, iz);
    if (len > 1) {
      ix /= len;
      iz /= len;
    }

    const k = Math.min(1, T.player.accel * dt);
    p.vx += (ix * T.player.maxSpeed - p.vx) * k;
    p.vz += (iz * T.player.maxSpeed - p.vz) * k;
    p.x += p.vx * dt;
    p.z += p.vz * dt;

    const r = T.player.radius;
    if (p.x < r) {
      p.x = r;
      p.vx = 0;
    } else if (p.x > T.design.width - r) {
      p.x = T.design.width - r;
      p.vx = 0;
    }
    if (p.z < r) {
      p.z = r;
      p.vz = 0;
    } else if (p.z > T.design.depth - r) {
      p.z = T.design.depth - r;
      p.vz = 0;
    }

    if (p.hitCooldown > 0) {
      p.hitCooldown = Math.max(0, p.hitCooldown - dt);
    }

    // Watermark for the feel invariant (see Game.checkInvariants). Recorded here,
    // after integration and wall clamping, so it is the speed the player actually
    // travelled at — not the speed that was asked for.
    const speed = Math.hypot(p.vx, p.vz);
    if (speed > this.state.peakSpeed) {
      this.state.peakSpeed = speed;
    }
  }

  private updateHazard(dt: number): void {
    const h = this.state.hazard;
    const r = T.hazard.radius;
    h.x += h.vx * dt;
    h.z += h.vz * dt;
    if (h.x < r) {
      h.x = r;
      h.vx = Math.abs(h.vx);
    } else if (h.x > T.design.width - r) {
      h.x = T.design.width - r;
      h.vx = -Math.abs(h.vx);
    }
    if (h.z < r) {
      h.z = r;
      h.vz = Math.abs(h.vz);
    } else if (h.z > T.design.depth - r) {
      h.z = T.design.depth - r;
      h.vz = -Math.abs(h.vz);
    }
  }

  private resolveHazard(): void {
    const s = this.state;
    const p = s.player;
    if (p.hitCooldown > 0) {
      return;
    }
    const dx = p.x - s.hazard.x;
    const dz = p.z - s.hazard.z;
    const rr = T.player.radius + T.hazard.radius;
    if (dx * dx + dz * dz > rr * rr) {
      return;
    }

    s.timeLeft = Math.max(0, s.timeLeft - T.hazard.penaltySeconds);
    p.hitCooldown = T.hazard.hitCooldown;
    const dist = Math.hypot(dx, dz) || 1;
    p.vx = (dx / dist) * T.hazard.knockback;
    p.vz = (dz / dist) * T.hazard.knockback;
    s.knockbacks += 1;
    s.events.push({ type: "hazardHit", x: p.x, z: p.z });
    if (s.timeLeft <= 0) {
      s.mode = "lost";
      s.events.push({ type: "lose" });
    }
  }

  private resolvePickups(): void {
    const s = this.state;
    const p = s.player;
    const rr = T.player.radius + T.pickup.radius;
    for (const pk of s.pickups) {
      if (!pk.active) {
        continue;
      }
      const dx = p.x - pk.x;
      const dz = p.z - pk.z;
      if (dx * dx + dz * dz <= rr * rr) {
        pk.active = false;
        s.score += 1;
        s.events.push({ type: "pickup", x: pk.x, z: pk.z });
      }
    }
  }

  /** Take and clear the pending events (renderer-only; does not touch sim). */
  drainEvents(): SimEvent[] {
    const events = this.state.events.slice();
    this.state.events.length = 0;
    return events;
  }

  /**
   * This template's FEEL invariant, checked by the harness smoke pass
   * (__GAME_TEST__.checkInvariants). It has an external truth — TUNING — rather
   * than an author-chosen threshold: the player may never travel faster than
   * `player.maxSpeed`, and after a hazard hit never faster than the knockback
   * impulse that produced it (knockback 9 legitimately exceeds maxSpeed 7).
   * Returns [] when the invariant holds.
   */
  checkInvariants(): string[] {
    const s = this.state;
    const ceiling =
      s.knockbacks > 0 ? Math.max(T.player.maxSpeed, T.hazard.knockback) : T.player.maxSpeed;
    const limit = ceiling * 1.001; // float tolerance, not a tuning knob
    if (s.peakSpeed > limit) {
      return [
        `player peak speed ${round3(s.peakSpeed)} u/s exceeds the ${round3(ceiling)} u/s ceiling ` +
          `(maxSpeed ${T.player.maxSpeed}, knockbacks ${s.knockbacks})`,
      ];
    }
    return [];
  }

  /** The assertion surface for tests: authoritative, rounded, JSON-stable. */
  toText(): string {
    const s = this.state;
    const entities: Array<{ type: string; x: number; z: number }> = [
      { type: "player", x: round3(s.player.x), z: round3(s.player.z) },
    ];
    for (const pk of s.pickups) {
      if (pk.active) {
        entities.push({ type: "pickup", x: round3(pk.x), z: round3(pk.z) });
      }
    }
    entities.push({ type: "hazard", x: round3(s.hazard.x), z: round3(s.hazard.z) });

    return JSON.stringify({
      frame: s.frame,
      mode: s.mode,
      score: s.score,
      target: T.pickup.count,
      timeLeft: round3(s.timeLeft),
      seed: s.seed,
      entities,
    });
  }
}
