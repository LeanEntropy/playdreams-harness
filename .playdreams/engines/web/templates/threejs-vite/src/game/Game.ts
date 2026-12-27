// The playable game controller. It owns the deterministic sim and mirrors it onto
// the 3D view every frame — rendering is a read-only view of sim state, never the
// source of truth. Juice (camera shake, player flash and pop) is fired from
// drained sim events, so it can never change the outcome of a run. In testMode the
// RAF loop stops stepping the sim; only advance() (via __GAME_TEST__.advanceTime)
// does. This is the three.js analog of the phaser template's PlayScene.

import * as THREE from "three";
import { TUNING } from "../config/tuning";
import { FixedClock } from "../core/clock";
import type { Env } from "../core/env";
import { Loop } from "../core/loop";
import { reducedMotion, setReducedMotion } from "../core/motion";
import { createRenderer, resizeRenderer } from "../core/renderer";
import type { ShotSpec } from "../core/testApi";
import { Hud } from "../render/hud";
import { ArenaView } from "../render/scene";
import { CameraRig } from "../systems/cameraRig";
import { InputSystem } from "../systems/input";
import { Simulation } from "./sim";
import type { SimEvent, SimState } from "./types";

const HALF_W = TUNING.design.width / 2;
const HALF_D = TUNING.design.depth / 2;

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly rig: CameraRig;
  private readonly arena: ArenaView;
  private readonly sim: Simulation;
  private readonly clock: FixedClock;
  private readonly controls: InputSystem;
  private readonly hud: Hud;
  private readonly loop: Loop;
  private readonly followTarget = new THREE.Vector3();
  private readonly testMode: boolean;
  private ready = false;

  constructor(env: Env) {
    const canvas = document.getElementById("game-canvas");
    const container = document.getElementById("app");
    if (!(canvas instanceof HTMLCanvasElement) || container === null) {
      throw new Error('index.html must contain <main id="app"> and <canvas id="game-canvas">');
    }

    this.testMode = env.testMode;
    this.renderer = createRenderer(canvas);
    this.camera = new THREE.PerspectiveCamera(
      TUNING.camera.fov,
      canvas.clientWidth / Math.max(1, canvas.clientHeight),
      TUNING.camera.near,
      TUNING.camera.far,
    );
    this.rig = new CameraRig(this.camera);
    this.sim = new Simulation(env.seed);
    this.clock = new FixedClock(TUNING.sim.hz);
    this.arena = new ArenaView();
    this.arena.build(this.sim.state);
    this.controls = new InputSystem(container);
    this.hud = new Hud();

    this.rig.snapTo(this.targetFor(this.sim.state));
    resizeRenderer(this.renderer, this.camera);
    this.frameSync(0);

    this.loop = new Loop(
      (dt) => this.update(dt),
      () => this.render(),
    );
    this.ready = true;
  }

  start(): void {
    this.loop.start();
    // M switches reduced motion. Put the same call behind a button in your settings menu.
    window.addEventListener("keydown", this.onKeyDown);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "KeyM" && !e.repeat) {
      setReducedMotion(!reducedMotion());
    }
  };

  private update(dt: number): void {
    if (!this.testMode) {
      this.clock.advance(dt * 1000, (step) => this.sim.step(this.controls.sample(false), step));
    }
    this.frameSync(dt);
  }

  private render(): void {
    resizeRenderer(this.renderer, this.camera);
    this.renderer.render(this.arena.scene, this.camera);
  }

  // Mirror sim -> view, drain and play juice events, follow the camera, update HUD.
  private frameSync(dt: number): void {
    this.arena.sync(this.sim.state, dt);
    for (const event of this.sim.drainEvents()) {
      this.playEvent(event);
    }
    this.rig.update(dt, this.targetFor(this.sim.state));
    this.hud.update(this.sim.state);
  }

  private targetFor(state: SimState): THREE.Vector3 {
    return this.followTarget.set(state.player.x - HALF_W, 0.4, state.player.z - HALF_D);
  }

  private playEvent(event: SimEvent): void {
    switch (event.type) {
      case "pickup":
        this.arena.pulsePlayer();
        this.rig.shake("small");
        break;
      case "hazardHit":
        this.rig.shake("normal");
        this.arena.flashPlayer();
        break;
      case "win":
        this.rig.shake("big");
        this.arena.flashPlayer();
        break;
      case "lose":
        this.rig.shake("normal");
        break;
      default:
        break;
    }
  }

  // --- __GAME_TEST__ surface (see core/testApi.ts) ---------------------------

  renderText(): string {
    return this.ready ? this.sim.toText() : "{}";
  }

  advance(ms: number): void {
    if (!this.ready) {
      return;
    }
    this.clock.advance(ms, (step) => this.sim.step(this.controls.sample(true), step));
    this.frameSync(Math.min(ms / 1000, 0.05));
    this.render();
  }

  checkInvariants(): string[] {
    return this.ready ? this.sim.checkInvariants() : [];
  }

  // Pose the view for a named shot (shots.json -> run-web-capture.mjs --shot).
  // Camera only: the sim is never touched, so a shot cannot change what is being
  // photographed, only where it is photographed from.
  applyShot(shot: ShotSpec): void {
    if (!this.ready) {
      return;
    }
    const cam = shot.camera;
    if (cam?.fov !== undefined) {
      this.camera.fov = cam.fov;
      this.camera.updateProjectionMatrix();
    }
    if (cam?.pos) {
      const pos = new THREE.Vector3(cam.pos[0], cam.pos[1], cam.pos[2]);
      const look = cam.look
        ? new THREE.Vector3(cam.look[0], cam.look[1], cam.look[2])
        : this.targetFor(this.sim.state).clone();
      this.rig.pose(pos, look);
    }
    this.render();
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
    this.arena.build(this.sim.state); // disposes + rebuilds the arena (no GPU leak)
    this.rig.snapTo(this.targetFor(this.sim.state));
    this.frameSync(0);
    this.render();
  }

  destroy(): void {
    this.loop.stop();
    window.removeEventListener("keydown", this.onKeyDown);
    this.controls.dispose();
    this.arena.dispose();
    this.renderer.dispose();
  }
}
