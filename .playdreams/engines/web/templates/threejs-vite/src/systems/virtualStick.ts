// Floating virtual stick for touch devices, as a DOM overlay (the 3D scene has no
// 2D layer to draw into). Touch anywhere to plant the stick; drag to steer; a
// quick touch that barely moves counts as a tap (restart on the game-over screen).
// MOUSE input is ignored (pointerType !== "touch") — desktop steers with the
// keyboard, so a desktop click never restarts by accident. Adapted from the
// LeanEntropy/threejs-phaser-game-skills fork's pointer model (MIT).

import { TUNING } from "../config/tuning";

const S = TUNING.touch;

export class VirtualStick {
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private pointerId = -1;
  private originX = 0;
  private originY = 0;
  private vecX = 0;
  private vecY = 0;
  private moved = 0;
  private downAt = 0;
  private tapQueued = false;

  constructor(private readonly container: HTMLElement) {
    this.base = document.createElement("div");
    this.base.className = "stick-base";
    this.knob = document.createElement("div");
    this.knob.className = "stick-knob";
    this.base.appendChild(this.knob);
    this.base.hidden = true;
    container.appendChild(this.base);

    container.addEventListener("pointerdown", this.onDown);
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    window.addEventListener("pointercancel", this.onUp);
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (e.pointerType !== "touch" || this.pointerId !== -1) {
      return;
    }
    this.pointerId = e.pointerId;
    this.originX = e.clientX;
    this.originY = e.clientY;
    this.moved = 0;
    this.downAt = performance.now();
    this.base.style.left = `${e.clientX}px`;
    this.base.style.top = `${e.clientY}px`;
    this.base.hidden = false;
    this.moveKnob(0, 0);
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) {
      return;
    }
    let dx = e.clientX - this.originX;
    let dy = e.clientY - this.originY;
    const dist = Math.hypot(dx, dy);
    this.moved = Math.max(this.moved, dist);
    if (dist > S.stickRadius) {
      dx = (dx / dist) * S.stickRadius;
      dy = (dy / dist) * S.stickRadius;
    }
    this.moveKnob(dx, dy);

    const mag = Math.min(1, dist / S.stickRadius);
    if (mag < S.deadZone) {
      this.vecX = 0;
      this.vecY = 0;
    } else {
      const dir = dist || 1;
      this.vecX = (dx / dir) * mag;
      this.vecY = (dy / dir) * mag;
    }
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) {
      return;
    }
    if (this.moved < S.tapMaxMove && performance.now() - this.downAt < S.tapMaxMs) {
      this.tapQueued = true;
    }
    this.pointerId = -1;
    this.vecX = 0;
    this.vecY = 0;
    this.base.hidden = true;
  };

  private moveKnob(dx: number, dy: number): void {
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  }

  /** Ground-plane vector: x = left/right, y = forward/back (mapped to sim z). */
  vector(): { x: number; y: number } {
    return { x: this.vecX, y: this.vecY };
  }

  consumeTap(): boolean {
    const tapped = this.tapQueued;
    this.tapQueued = false;
    return tapped;
  }

  dispose(): void {
    this.container.removeEventListener("pointerdown", this.onDown);
    window.removeEventListener("pointermove", this.onMove);
    window.removeEventListener("pointerup", this.onUp);
    window.removeEventListener("pointercancel", this.onUp);
    this.base.remove();
  }
}
