// The playable scene. It owns the deterministic sim and mirrors it onto Phaser
// sprites every frame — rendering is a read-only view of sim state, never the
// source of truth. Juice (particles, shake, pops) is fired from drained sim
// events, so it can never change the outcome of a run. In testMode the RAF loop
// stops stepping the sim; only advance() (via __GAME_TEST__.advanceTime) does.

import Phaser from "phaser";
import { TUNING } from "../config/tuning";
import { FixedClock } from "../core/clock";
import { getEnv } from "../core/env";
import { reducedMotion, setReducedMotion } from "../core/motion";
import { Simulation } from "../game/sim";
import type { SimEvent } from "../game/types";
import { Hud } from "../render/hud";
import { THEME } from "../render/theme";
import { Feel } from "../systems/feel";
import { InputSystem } from "../systems/input";

export class PlayScene extends Phaser.Scene {
  private sim!: Simulation;
  private clock!: FixedClock;
  private controls!: InputSystem;
  private hud!: Hud;
  private feel!: Feel;
  private testMode = false;
  private ready = false;

  private playerSprite!: Phaser.GameObjects.Image;
  private hazardSprite!: Phaser.GameObjects.Image;
  private readonly pickupSprites: Phaser.GameObjects.Image[] = [];
  private sparks!: Phaser.GameObjects.Particles.ParticleEmitter;

  constructor() {
    super("Play");
  }

  create(): void {
    const env = getEnv();
    this.testMode = env.testMode;
    this.sim = new Simulation(env.seed);
    this.clock = new FixedClock(TUNING.sim.hz);
    this.controls = new InputSystem(this);
    this.feel = new Feel(this);
    // M switches reduced motion. Put the same call behind a button in your settings menu.
    this.input.keyboard?.on("keydown-M", () => setReducedMotion(!reducedMotion()));

    const w = TUNING.design.width;
    const h = TUNING.design.height;

    this.add.tileSprite(0, 0, w, h, "tile").setOrigin(0, 0).setDepth(-10);
    this.add
      .graphics()
      .lineStyle(4, THEME.wall, 1)
      .strokeRect(2, 2, w - 4, h - 4)
      .setDepth(-5);

    for (let i = 0; i < TUNING.pickup.count; i += 1) {
      this.pickupSprites.push(this.add.image(0, 0, "pickup").setDepth(5));
    }
    this.hazardSprite = this.add.image(0, 0, "hazard").setDepth(6);
    this.playerSprite = this.add.image(0, 0, "player").setDepth(10);

    this.sparks = this.add
      .particles(0, 0, "spark", {
        speed: { min: 60, max: 240 },
        lifespan: 420,
        scale: { start: 1, end: 0 },
        alpha: { start: 1, end: 0 },
        blendMode: "ADD",
        emitting: false,
      })
      .setDepth(20);

    this.hud = new Hud(this);
    this.syncView();
    this.hud.update(this.sim.state);
    this.ready = true;
  }

  update(_time: number, deltaMs: number): void {
    const playMs = this.feel.update(deltaMs); // less than deltaMs during a hit freeze
    if (!this.testMode) {
      this.clock.advance(playMs, (dt) => this.sim.step(this.controls.sample(false), dt));
    }
    this.syncView();
    this.hud.update(this.sim.state);
  }

  // --- __GAME_TEST__ surface (see core/testApi.ts) ---------------------------

  renderText(): string {
    return this.ready ? this.sim.toText() : "{}";
  }

  checkInvariants(): string[] {
    return this.ready ? this.sim.checkInvariants() : [];
  }

  advance(ms: number): void {
    if (!this.ready) {
      return;
    }
    this.clock.advance(ms, (dt) => this.sim.step(this.controls.sample(true), dt));
    this.syncView();
    this.hud.update(this.sim.state);
  }

  injectInput(action: string, opts?: Record<string, unknown>): void {
    if (this.ready) {
      this.controls.inject(action, opts);
    }
  }

  reseed(seed: number): void {
    if (!this.ready) {
      return;
    }
    this.sim.reset(seed);
    this.clock.reset();
    this.syncView();
    this.hud.update(this.sim.state);
  }

  // --- rendering -------------------------------------------------------------

  private syncView(): void {
    const s = this.sim.state;
    this.playerSprite.setPosition(s.player.x, s.player.y);
    this.playerSprite.setAlpha(s.player.hitCooldown > 0 ? 0.5 : 1);
    this.hazardSprite.setPosition(s.hazard.x, s.hazard.y);

    for (let i = 0; i < this.pickupSprites.length; i += 1) {
      const pickup = s.pickups[i];
      const sprite = this.pickupSprites[i];
      if (sprite === undefined) {
        continue;
      }
      if (pickup?.active) {
        sprite.setPosition(pickup.x, pickup.y).setVisible(true);
      } else {
        sprite.setVisible(false);
      }
    }

    for (const event of this.sim.drainEvents()) {
      this.playEvent(event);
    }
  }

  private playEvent(event: SimEvent): void {
    switch (event.type) {
      case "pickup":
        if (event.x !== undefined && event.y !== undefined) {
          this.sparks.explode(TUNING.feel.small.sparks, event.x, event.y);
          this.popText(event.x, event.y, "+1", THEME.win);
        }
        this.feel.hit("small", this.playerSprite);
        break;
      case "hazardHit":
        this.feel.hit("normal", this.playerSprite, {
          x: this.playerSprite.x - this.hazardSprite.x,
          y: this.playerSprite.y - this.hazardSprite.y,
        });
        if (event.x !== undefined && event.y !== undefined) {
          this.sparks.explode(TUNING.feel.normal.sparks, event.x, event.y);
          this.popText(event.x, event.y, `-${TUNING.hazard.penaltySeconds}s`, THEME.lose);
        }
        break;
      case "win":
        this.feel.hit("big", this.playerSprite);
        this.sparks.explode(TUNING.feel.big.sparks, this.playerSprite.x, this.playerSprite.y);
        break;
      default:
        break;
    }
  }

  private popText(x: number, y: number, label: string, color: string): void {
    const text = this.add
      .text(x, y, label, {
        fontFamily: THEME.font,
        fontSize: "30px",
        color,
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(30);
    this.tweens.add({
      targets: text,
      y: y - 70,
      alpha: 0,
      duration: 650,
      ease: "Cubic.out",
      onComplete: () => text.destroy(),
    });
  }
}
