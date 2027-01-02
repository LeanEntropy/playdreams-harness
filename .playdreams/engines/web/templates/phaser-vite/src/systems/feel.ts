// Impact effects: hit freeze, camera shake, squash and a bright flash. Display only.
// The freeze holds back the time given to the sim and never changes a step, so the
// game plays out the same with every effect on or off. In testMode nothing freezes.
// Sizes live in TUNING.feel; call hit("small" | "normal" | "big") and keep small small.

import Phaser from "phaser";
import { TUNING } from "../config/tuning";
import { reducedMotion } from "../core/motion";
import { Spring } from "../core/spring";

export type HitSize = keyof typeof TUNING.feel;

const FLASH_MS = 90;
const FLASH_PAUSE_MS = 334; // never more than 3 flashes a second

interface Squash {
  readonly spring: Spring;
  readonly restX: number;
  readonly restY: number;
  sideways: boolean;
}

export class Feel {
  private frozenMs = 0;
  private shakePx = 0;
  private shakeMs = 1;
  private shakeAge = 1;
  private clock = 0;
  private lastFlash = Number.NEGATIVE_INFINITY;
  private readonly squashes = new Map<Phaser.GameObjects.Image, Squash>();

  constructor(private readonly scene: Phaser.Scene) {}

  /**
   * One impact. `body` flattens against what it hit and lights up once.
   * `normal` points away from the thing that was hit.
   */
  hit(size: HitSize, body?: Phaser.GameObjects.Image, normal = { x: 0, y: -1 }): void {
    const f = TUNING.feel[size];
    // The longest freeze counts; freezes never add up.
    this.frozenMs = Math.max(this.frozenMs, f.freezeMs);
    this.shake(f.shakePx, f.shakeMs);
    if (body !== undefined) {
      this.squash(body, f.squash, normal);
      if (size !== "small") {
        this.flash(body);
      }
    }
  }

  /** Call once per frame. Returns the part of the frame that is not frozen. */
  update(deltaMs: number): number {
    const held = Math.min(this.frozenMs, deltaMs);
    this.frozenMs -= held;
    const free = deltaMs - held;
    this.clock += deltaMs / 1000;
    this.shakeAge += deltaMs;
    this.placeCamera(); // also during the freeze
    for (const [body, s] of this.squashes) {
      if (!body.active) {
        this.squashes.delete(body);
        continue;
      }
      s.spring.step(Math.min(free, 100) / 1000); // held flat until the freeze ends
      this.shape(body, s);
      if (s.spring.value === 0) {
        this.squashes.delete(body);
      }
    }
    return free;
  }

  private shake(px: number, ms: number): void {
    // A small hit never cuts off a big shake that is still running.
    if (px <= 0 || px < this.shakePx * this.fade() || reducedMotion()) {
      return;
    }
    this.shakePx = px;
    this.shakeMs = ms;
    this.shakeAge = 0;
  }

  private fade(): number {
    return Math.max(0, 1 - this.shakeAge / this.shakeMs) ** 2;
  }

  // Moves the camera's viewport, so it works with startFollow(), which owns the scroll.
  private placeCamera(): void {
    const reach = this.shakePx * this.fade();
    const wave = (shift: number) =>
      0.6 * Math.sin(this.clock * 95 + shift) + 0.4 * Math.sin(this.clock * 151 + shift * 2.3);
    this.scene.cameras.main.setPosition(wave(0) * reach, wave(4) * reach);
  }

  private squash(
    body: Phaser.GameObjects.Image,
    depth: number,
    normal: { x: number; y: number },
  ): void {
    // During a squash the current scale is not the resting one.
    const s = this.squashes.get(body) ?? {
      spring: new Spring(),
      restX: body.scaleX,
      restY: body.scaleY,
      sideways: false,
    };
    s.sideways = Math.abs(normal.x) > Math.abs(normal.y);
    s.spring.set((1 - depth) * (reducedMotion() ? 0.5 : 1));
    this.squashes.set(body, s);
    this.shape(body, s); // now, in the same frame as the flash
  }

  private shape(body: Phaser.GameObjects.Image, s: Squash): void {
    const deep = 1 - s.spring.value;
    const wide = 1 / deep; // the area stays the same
    body.setScale(s.restX * (s.sideways ? deep : wide), s.restY * (s.sideways ? wide : deep));
  }

  private flash(body: Phaser.GameObjects.Image): void {
    const now = this.scene.time.now;
    if (now - this.lastFlash < FLASH_PAUSE_MS) {
      return;
    }
    this.lastFlash = now;
    body.setTint(0xffffff).setTintMode(Phaser.TintModes.FILL);
    this.scene.time.delayedCall(FLASH_MS, () => {
      if (body.active) {
        body.clearTint().setTintMode(Phaser.TintModes.MULTIPLY);
      }
    });
  }
}
