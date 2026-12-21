// Third-person chase camera. Smoothly follows a ground target with a fixed
// up-and-behind offset (framerate-independent exponential smoothing), plus a
// decaying camera shake for impact juice. Shake is a time-based wobble (no
// Math.random), so it is view-only and never perturbs the deterministic sim.
// Adapted from the LeanEntropy/threejs-phaser-game-skills fork (MIT).

import * as THREE from "three";
import { TUNING } from "../config/tuning";

export class CameraRig {
  private readonly offset: THREE.Vector3;
  private readonly desired = new THREE.Vector3();
  private readonly shakeVec = new THREE.Vector3();
  private shakeMag = 0;
  private shakeTime = 0;
  private posed = false;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    const o = TUNING.camera.offset;
    this.offset = new THREE.Vector3(o.x, o.y, o.z);
  }

  snapTo(target: THREE.Vector3): void {
    this.desired.copy(target).add(this.offset);
    this.camera.position.copy(this.desired);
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
    this.shakeMag = 0;
    this.camera.position.copy(pos);
    this.camera.lookAt(look);
  }

  addShake(magnitude: number): void {
    this.shakeMag = Math.max(this.shakeMag, magnitude);
  }

  update(dt: number, target: THREE.Vector3): void {
    if (this.posed) {
      return;
    }
    this.desired.copy(target).add(this.offset);
    const factor = 1 - Math.exp(-dt / Math.max(0.001, TUNING.camera.lag));
    this.camera.position.lerp(this.desired, factor);

    if (this.shakeMag > 0.0001) {
      this.shakeTime += dt;
      this.shakeVec.set(
        Math.sin(this.shakeTime * 91) * this.shakeMag,
        Math.cos(this.shakeTime * 77) * this.shakeMag * 0.6,
        Math.sin(this.shakeTime * 63) * this.shakeMag,
      );
      this.camera.position.add(this.shakeVec);
      this.shakeMag = Math.max(0, this.shakeMag - dt * 1.6);
    }

    this.camera.lookAt(target);
  }
}
