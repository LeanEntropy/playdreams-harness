// Floating virtual stick for touch devices. Touch anywhere to plant the stick;
// drag to steer; a quick touch that barely moves counts as a tap (used to
// restart on the game-over screen). Mouse input is ignored here — desktop steers
// with the keyboard — so a desktop click never triggers a restart by accident.

import type Phaser from "phaser";
import { TUNING } from "../config/tuning";
import { THEME } from "../render/theme";

const S = TUNING.touch;

export class VirtualStick {
  private readonly base: Phaser.GameObjects.Arc;
  private readonly knob: Phaser.GameObjects.Arc;
  private pointerId = -1;
  private originX = 0;
  private originY = 0;
  private vecX = 0;
  private vecY = 0;
  private tapQueued = false;

  constructor(scene: Phaser.Scene) {
    scene.input.addPointer(2);
    this.base = scene.add
      .circle(0, 0, S.stickRadius, THEME.player, 0.12)
      .setVisible(false)
      .setScrollFactor(0)
      .setDepth(1000);
    this.knob = scene.add
      .circle(0, 0, S.stickRadius * 0.45, THEME.player, 0.35)
      .setVisible(false)
      .setScrollFactor(0)
      .setDepth(1001);

    scene.input.on("pointerdown", this.onDown, this);
    scene.input.on("pointermove", this.onMove, this);
    scene.input.on("pointerup", this.onUp, this);
  }

  private onDown(pointer: Phaser.Input.Pointer): void {
    if (!pointer.wasTouch || this.pointerId !== -1) {
      return;
    }
    this.pointerId = pointer.id;
    this.originX = pointer.x;
    this.originY = pointer.y;
    this.base.setPosition(pointer.x, pointer.y).setVisible(true);
    this.knob.setPosition(pointer.x, pointer.y).setVisible(true);
  }

  private onMove(pointer: Phaser.Input.Pointer): void {
    if (pointer.id !== this.pointerId) {
      return;
    }
    let dx = pointer.x - this.originX;
    let dy = pointer.y - this.originY;
    const dist = Math.hypot(dx, dy);
    if (dist > S.stickRadius) {
      dx = (dx / dist) * S.stickRadius;
      dy = (dy / dist) * S.stickRadius;
    }
    this.knob.setPosition(this.originX + dx, this.originY + dy);

    const mag = Math.min(1, dist / S.stickRadius);
    if (mag < S.deadZone) {
      this.vecX = 0;
      this.vecY = 0;
    } else {
      const dir = dist || 1;
      this.vecX = (dx / dir) * mag;
      this.vecY = (dy / dir) * mag;
    }
  }

  private onUp(pointer: Phaser.Input.Pointer): void {
    if (pointer.id !== this.pointerId) {
      return;
    }
    if (pointer.getDistance() < S.tapMaxMove && pointer.getDuration() < S.tapMaxMs) {
      this.tapQueued = true;
    }
    this.pointerId = -1;
    this.vecX = 0;
    this.vecY = 0;
    this.base.setVisible(false);
    this.knob.setVisible(false);
  }

  vector(): { x: number; y: number } {
    return { x: this.vecX, y: this.vecY };
  }

  consumeTap(): boolean {
    const tapped = this.tapQueued;
    this.tapQueued = false;
    return tapped;
  }
}
