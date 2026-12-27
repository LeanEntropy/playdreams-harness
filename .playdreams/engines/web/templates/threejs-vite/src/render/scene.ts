// The 3D view. Owns a THREE.Scene and MIRRORS the sim onto meshes every frame —
// rendering is a read-only view of sim state, never the source of truth. All
// geometry is procedural (zero binary assets). Juice (orb collect-pop, emissive
// pulse, invulnerability blink) reads sim state / drained events and never writes
// back, so gameplay stays deterministic. Sim space is [0,width]x[0,depth]; the
// view re-centres it on the world origin.

import * as THREE from "three";
import { TUNING } from "../config/tuning";
import { reducedMotion } from "../core/motion";
import type { SimState } from "../game/types";
import { disposeObject3D } from "./dispose";
import { THEME } from "./theme";

const HALF_W = TUNING.design.width / 2;
const HALF_D = TUNING.design.depth / 2;
const PLAYER_Y = TUNING.player.capsuleLength / 2 + TUNING.player.capsuleRadius;
const POP_SECONDS = 0.24;
const FLASH_SECONDS = 0.09;
const BLINKS_PER_SECOND = 3; // more than 3 flashes in a second is unsafe

interface OrbView {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  popT: number;
  popping: boolean;
  wasActive: boolean;
}

export class ArenaView {
  readonly scene = new THREE.Scene();
  private readonly root = new THREE.Group(); // disposable game objects, rebuilt on reseed
  private player!: THREE.Mesh;
  private playerMat!: THREE.MeshStandardMaterial;
  private hazard!: THREE.Mesh;
  private orbs: OrbView[] = [];
  private playerPulse = 0;
  private playerFlash = 0;
  private elapsed = 0;

  constructor() {
    this.scene.background = new THREE.Color(THEME.background);
    this.scene.fog = new THREE.Fog(THEME.fog, 36, 78);
    this.addLights();
    this.addStaticEnvironment();
    this.scene.add(this.root);
  }

  private addLights(): void {
    this.scene.add(new THREE.HemisphereLight(THEME.skyTop, THEME.skyGround, 1.0));
    const key = new THREE.DirectionalLight(THEME.keyLight, 1.7);
    key.position.set(7, 15, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const cam = key.shadow.camera;
    cam.near = 1;
    cam.far = 64;
    cam.left = -HALF_W - 4;
    cam.right = HALF_W + 4;
    cam.top = HALF_D + 4;
    cam.bottom = -HALF_D - 4;
    cam.updateProjectionMatrix();
    this.scene.add(key);
  }

  private addStaticEnvironment(): void {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(TUNING.design.width, TUNING.design.depth),
      new THREE.MeshStandardMaterial({ color: THEME.ground, roughness: 0.95, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const grid = new THREE.GridHelper(
      TUNING.design.width,
      TUNING.design.width,
      THEME.gridLine,
      THEME.gridLine,
    );
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.4;
    grid.position.y = 0.02;
    this.scene.add(grid);

    const wallMat = new THREE.MeshStandardMaterial({
      color: THEME.wall,
      emissive: THEME.wallEmissive,
      emissiveIntensity: 0.6,
      roughness: 0.6,
    });
    const t = 0.4;
    const h = 1.2;
    const spans = [
      { w: TUNING.design.width + t, d: t, x: 0, z: -HALF_D },
      { w: TUNING.design.width + t, d: t, x: 0, z: HALF_D },
      { w: t, d: TUNING.design.depth + t, x: -HALF_W, z: 0 },
      { w: t, d: TUNING.design.depth + t, x: HALF_W, z: 0 },
    ];
    for (const s of spans) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(s.w, h, s.d), wallMat);
      wall.position.set(s.x, h / 2, s.z);
      wall.receiveShadow = true;
      this.scene.add(wall);
    }
  }

  /** (Re)build the dynamic entities from a fresh state. Disposes the old set. */
  build(state: SimState): void {
    if (this.root.children.length > 0) {
      disposeObject3D(this.root);
      this.root.clear();
    }

    this.playerMat = new THREE.MeshStandardMaterial({
      color: THEME.player,
      emissive: THEME.playerEmissive,
      emissiveIntensity: 0.35,
      roughness: 0.4,
      metalness: 0.1,
    });
    this.player = new THREE.Mesh(
      new THREE.CapsuleGeometry(TUNING.player.capsuleRadius, TUNING.player.capsuleLength, 6, 16),
      this.playerMat,
    );
    this.player.castShadow = true;
    this.root.add(this.player);

    this.hazard = new THREE.Mesh(
      new THREE.IcosahedronGeometry(TUNING.hazard.meshRadius, 0),
      new THREE.MeshStandardMaterial({
        color: THEME.hazard,
        emissive: THEME.hazardEmissive,
        emissiveIntensity: 0.75,
        roughness: 0.35,
        flatShading: true,
      }),
    );
    this.hazard.castShadow = true;
    this.root.add(this.hazard);

    this.orbs = state.pickups.map((pk) => {
      const mat = new THREE.MeshStandardMaterial({
        color: THEME.orb,
        emissive: THEME.orbEmissive,
        emissiveIntensity: 0.85,
        roughness: 0.3,
      });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(TUNING.pickup.orbRadius, 20, 14), mat);
      mesh.castShadow = true;
      this.root.add(mesh);
      return { mesh, mat, popT: 0, popping: false, wasActive: pk.active };
    });

    this.playerPulse = 0;
    this.playerFlash = 0;
    this.sync(state, 0);
  }

  /** Mirror sim state onto the meshes and advance view-only juice by `dt`. */
  sync(state: SimState, dt: number): void {
    this.elapsed += dt;
    const p = state.player;

    this.player.position.set(p.x - HALF_W, PLAYER_Y, p.z - HALF_D);
    if (Math.hypot(p.vx, p.vz) > 0.05) {
      this.player.rotation.y = Math.atan2(p.vx, p.vz);
    }
    if (this.playerPulse > 0) {
      this.playerPulse = Math.max(0, this.playerPulse - dt * 3);
    }
    const calm = reducedMotion(); // then a hit shows as a steady paler colour, no blinking
    const hurt = p.hitCooldown > 0;
    this.playerMat.emissiveIntensity =
      0.35 + this.playerPulse * 1.4 + (this.playerFlash > 0 ? 2.5 : 0) + (hurt && calm ? 0.5 : 0);
    this.playerFlash = Math.max(0, this.playerFlash - dt);
    this.player.scale.setScalar(1 + this.playerPulse * (calm ? 0.12 : 0.25));
    // Blink while invulnerable after a hit — a legible "I got hurt" read. It starts visible,
    // so the flash of the hit is part of the first blink.
    const sinceHit = TUNING.hazard.hitCooldown - p.hitCooldown;
    this.player.visible = !hurt || calm || (sinceHit * BLINKS_PER_SECOND) % 1 < 0.6;

    this.hazard.position.set(
      state.hazard.x - HALF_W,
      TUNING.hazard.meshRadius,
      state.hazard.z - HALF_D,
    );
    this.hazard.rotation.x += dt * 1.4;
    this.hazard.rotation.y += dt * 1.1;

    for (let i = 0; i < this.orbs.length; i += 1) {
      const orb = this.orbs[i];
      const pk = state.pickups[i];
      if (!orb || !pk) {
        continue;
      }
      const bob = Math.sin(this.elapsed * 2 + i) * 0.12;
      orb.mesh.position.set(pk.x - HALF_W, TUNING.pickup.floatHeight + bob, pk.z - HALF_D);
      orb.mesh.rotation.y += dt * 0.9;

      if (!pk.active && orb.wasActive && !orb.popping) {
        orb.popping = true;
        orb.popT = 0;
      }

      if (pk.active) {
        orb.mesh.visible = true;
        orb.mesh.scale.setScalar(1);
        orb.mat.emissiveIntensity = 0.7 + Math.sin(this.elapsed * 3 + i) * 0.25;
      } else if (orb.popping) {
        orb.popT += dt;
        const k = orb.popT / POP_SECONDS;
        if (k >= 1) {
          orb.popping = false;
          orb.mesh.visible = false;
        } else {
          orb.mesh.visible = true;
          orb.mesh.scale.setScalar(1 + k * 1.5);
          orb.mat.emissiveIntensity = 1.5 * (1 - k);
        }
      } else {
        orb.mesh.visible = false;
      }
      orb.wasActive = pk.active;
    }
  }

  /** Fired from a drained `pickup` event: a brief emissive/scale pop on the player. */
  pulsePlayer(): void {
    this.playerPulse = 1;
  }

  /** Fired from a hit or the end of a round: the player lights up once. Never the whole screen. */
  flashPlayer(): void {
    this.playerFlash = FLASH_SECONDS;
  }

  dispose(): void {
    disposeObject3D(this.root);
    disposeObject3D(this.scene);
  }
}
