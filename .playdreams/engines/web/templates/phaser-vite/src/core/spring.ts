// A damped spring around zero. Kick it, step it every frame, and add its value to
// whatever should move (a scale, a position). Pure numbers, no Phaser.

const STEP = 1 / 240;
const SETTLED = 0.001;

export class Spring {
  value = 0;
  private velocity = 0;
  private readonly omega: number;

  /**
   * `speed`: swings per second, 4 to 6 for things the player moves.
   * `damping`: 0.4 bouncy, 0.6 lively, 1 exact.
   */
  constructor(
    speed = 5,
    private readonly damping = 0.6,
  ) {
    this.omega = 2 * Math.PI * speed;
  }

  /** Jump to `value` and swing back to zero from there. */
  set(value: number): void {
    this.value = value;
    this.velocity = 0;
  }

  /** Small equal steps, so the motion is the same on a 60 Hz and a 144 Hz screen. */
  step(seconds: number): void {
    if (this.value === 0 && this.velocity === 0) {
      return;
    }
    const steps = Math.max(1, Math.ceil(seconds / STEP));
    const dt = seconds / steps;
    for (let i = 0; i < steps; i += 1) {
      const pull = -this.omega * this.omega * this.value;
      this.velocity += (pull - 2 * this.damping * this.omega * this.velocity) * dt;
      this.value += this.velocity * dt;
    }
    if (Math.abs(this.value) < SETTLED && Math.abs(this.velocity) < SETTLED * this.omega) {
      this.set(0);
    }
  }
}
