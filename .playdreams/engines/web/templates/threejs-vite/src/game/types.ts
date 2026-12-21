// Pure data shapes for the simulation. No three.js here — the sim is engine-free
// so it stays deterministic and portable at promotion time. The world is a flat
// ground plane, so positions are (x, z); y (up) is a render concern only.

export type Mode = "playing" | "won" | "lost";

export interface InputIntent {
  /** Ground X axis, -1..1 (left..right). */
  x: number;
  /** Ground Z axis, -1..1 (forward..back, i.e. away..toward the camera). */
  z: number;
  /** One-shot: restart when in a won/lost state. */
  restart: boolean;
}

export interface Pickup {
  x: number;
  z: number;
  active: boolean;
}

export interface Hazard {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

export interface Player {
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Remaining invulnerability time after a hazard hit (s). */
  hitCooldown: number;
}

export type SimEventType = "pickup" | "win" | "lose" | "hazardHit" | "reset";

export interface SimEvent {
  type: SimEventType;
  x?: number;
  z?: number;
}

export interface SimState {
  frame: number;
  mode: Mode;
  score: number;
  timeLeft: number;
  seed: number;
  player: Player;
  pickups: Pickup[];
  hazard: Hazard;
  /** Highest player speed seen this run (units/s). Read by the feel invariant. */
  peakSpeed: number;
  /** How many hazard knockbacks have been applied this run. */
  knockbacks: number;
  /** Drained by the renderer each frame to fire juice; never affects the sim. */
  events: SimEvent[];
}
