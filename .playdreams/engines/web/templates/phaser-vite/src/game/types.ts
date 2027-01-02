// Pure data shapes for the simulation. No Phaser here — the sim is engine-free
// so it stays deterministic and portable at promotion time.

export type Mode = "playing" | "won" | "lost";

export interface InputIntent {
  /** Horizontal axis, -1..1 (left..right). */
  x: number;
  /** Vertical axis, -1..1 (up..down). */
  y: number;
  /** One-shot: restart when in a won/lost state. */
  restart: boolean;
}

export interface Pickup {
  x: number;
  y: number;
  active: boolean;
}

export interface Hazard {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface Player {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Remaining invulnerability time after a hazard hit (s). */
  hitCooldown: number;
}

export type SimEventType = "pickup" | "win" | "lose" | "hazardHit" | "reset";

export interface SimEvent {
  type: SimEventType;
  x?: number;
  y?: number;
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
  /** Highest player speed seen this run (px/s). Read by the feel invariant. */
  peakSpeed: number;
  /** How many hazard knockbacks have been applied this run. */
  knockbacks: number;
  /** Drained by the renderer each frame to fire juice; never affects the sim. */
  events: SimEvent[];
}
