// Delta-clamped requestAnimationFrame loop. A single ceiling on the frame delta
// (0.05 s) stops a backgrounded tab's huge catch-up delta from tunnelling the
// player through walls when the tab regains focus. In testMode this loop only
// RENDERS — the sim is stepped exclusively by advanceTime (see game/Game.ts).
// Lifted from the LeanEntropy/threejs-phaser-game-skills fork (MIT).

export class Loop {
  private frameId = 0;
  private lastTime = 0;
  private running = false;

  constructor(
    private readonly onUpdate: (deltaSeconds: number) => void,
    private readonly onRender: () => void,
  ) {}

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.lastTime = performance.now();
    this.frameId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frameId);
  }

  private readonly tick = (time: number): void => {
    if (!this.running) {
      return;
    }
    const deltaSeconds = Math.min((time - this.lastTime) / 1000, 0.05);
    this.lastTime = time;
    this.onUpdate(deltaSeconds);
    this.onRender();
    this.frameId = requestAnimationFrame(this.tick);
  };
}
