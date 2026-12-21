// Fixed-timestep accumulator. Real frames arrive at a variable delta (RAF) or
// are injected in bulk (advanceTime in testMode); either way the sim only ever
// advances in whole, equal steps. That single rule is what makes the game
// deterministic: the same step count with the same input yields the same state.

export class FixedClock {
  readonly stepMs: number;
  readonly stepSeconds: number;
  private accumulator = 0;
  private static readonly MAX_STEPS_PER_ADVANCE = 600;

  constructor(hz: number) {
    this.stepMs = 1000 / hz;
    this.stepSeconds = 1 / hz;
  }

  /**
   * Fraction of a step left in the accumulator after the last advance(), 0..1.
   * RENDER-SIDE ONLY. This is the clock value, not an interpolation feature: the
   * sim must never read it, because advanceTime determinism depends on render
   * never feeding back into sim state.
   */
  get alpha(): number {
    return this.accumulator / this.stepMs;
  }

  /** Feed elapsed milliseconds; runs `step` once per whole fixed step. */
  advance(deltaMs: number, step: (dtSeconds: number) => void): void {
    this.accumulator += deltaMs;
    let taken = 0;
    while (this.accumulator >= this.stepMs && taken < FixedClock.MAX_STEPS_PER_ADVANCE) {
      step(this.stepSeconds);
      this.accumulator -= this.stepMs;
      taken += 1;
    }
    // Drop the backlog if we hit the ceiling (tab was backgrounded, huge jump)
    // rather than spiralling; better a time skip than a frozen page.
    if (taken >= FixedClock.MAX_STEPS_PER_ADVANCE) {
      this.accumulator = 0;
    }
  }

  reset(): void {
    this.accumulator = 0;
  }
}
