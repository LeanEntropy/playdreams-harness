// Seeded pseudo-random generator (mulberry32). Deterministic: the same seed
// always yields the same stream. ALL gameplay randomness must go through an
// instance of this — never Math.random()/Date.now() in gameplay code, so runs
// are reproducible and promotion can port the exact behaviour.

export class Rng {
  private state: number;

  constructor(seed: number) {
    // Coerce to a 32-bit unsigned integer so equal seeds start identically.
    this.state = seed >>> 0;
  }

  /** Next float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Next float in [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }
}
