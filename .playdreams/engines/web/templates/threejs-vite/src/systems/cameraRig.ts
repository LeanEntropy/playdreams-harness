// Third-person chase camera. Smoothly follows a ground target with a fixed
// up-and-behind offset (framerate-independent exponential smoothing), plus a
// camera shake that fades out, for impact juice. Shake is a time-based wobble (no
// Math.random), so it is view-only and never perturbs the deterministic sim.
// Adapted from the LeanEntropy/threejs-phaser-game-skills fork (MIT).

import * as THREE from "three";
import { TUNING } from "../config/tuning";
import { reducedMotion } from "../core/motion";

export type HitSize = keyof typeof TUNING.feel;

export class CameraRig {
  private readonly offset: THREE.Vector3;
  private readonly desired = new THREE.Vector3();
  private readonly shakeVec = new THREE.Vector3();
  private shakeSize = 0;
  private shakeSeconds = 1;
  private shakeAge = 0;
  private shakeTime = 0;
  private posed = false;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    const o = TUNING.camera.offset;
    this.offset = new THREE.Vector3(o.x, o.y, o.z);
  }

  snapTo(target: THREE.Vector3): void {
    this.desired.copy(target).add(this.offset);
    this.camera.position.copy(this.desired);
    this.stopShake();
    this.camera.lookAt(target);
  }

  /**
   * Pin the camera for a NAMED SHOT (see __GAME_TEST__.applyShot). Follow, shake
   * and smoothing all stop, because a comparison-grade capture must not depend on
   * where the player happens to be. There is no un-pose: a posed page is a capture
   * page, and the runner throws it away afterwards.
   */
  pose(pos: THREE.Vector3, look: THREE.Vector3): void {
    this.posed = true;
    this.stopShake();
    this.camera.position.copy(pos);
    this.camera.lookAt(look);
  }

  /** Shake for one impact. Shakes never add up, and a small one never cuts off a big one. */
  shake(size: HitSize): void {
    const hit = TUNING.feel[size];
    if (reducedMotion() || hit.shake < this.shakeSize * this.fade()) {
      return;
    }
    this.shakeSize = hit.shake;
    this.shakeSeconds = hit.seconds;
    this.shakeAge = 0;
  }

  private fade(): number {
    return Math.max(0, 1 - this.shakeAge / this.shakeSeconds) ** 2;
  }

  private stopShake(): void {
    this.shakeSize = 0;
    this.shakeVec.set(0, 0, 0);
  }

  update(dt: number, target: THREE.Vector3): void {
    if (this.posed) {
      return;
    }
    this.camera.position.sub(this.shakeVec); // follow from the resting place, not the shaken one
    this.desired.copy(target).add(this.offset);
    const factor = 1 - Math.exp(-dt / Math.max(0.001, TUNING.camera.lag));
    this.camera.position.lerp(this.desired, factor);

    this.shakeTime += dt;
    this.shakeAge += dt;
    const reach = this.shakeSize * this.fade();
    this.shakeVec.set(
      Math.sin(this.shakeTime * 91) * reach,
      Math.cos(this.shakeTime * 77) * reach * 0.6,
      Math.sin(this.shakeTime * 63) * reach,
    );
    this.camera.position.add(this.shakeVec);

    this.camera.lookAt(target);
  }
}
