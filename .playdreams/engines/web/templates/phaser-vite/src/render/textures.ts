// Procedural placeholder textures generated at boot with Graphics.generateTexture
// so the template ships with ZERO binary assets and still renders a real game.
// Swap these for loaded spritesheets/atlases when real art arrives (drop files
// under public/assets and this.load them in a preload step).

import type Phaser from "phaser";
import { TUNING } from "../config/tuning";
import { THEME } from "./theme";

const P = TUNING.player.radius;
const PK = TUNING.pickup.radius;
const HZ = TUNING.hazard.radius;

export function createPlaceholderTextures(scene: Phaser.Scene): void {
  const g = scene.add.graphics();

  // Player: bright disc with a highlight.
  g.clear();
  g.fillStyle(THEME.player, 1);
  g.fillCircle(P, P, P);
  g.fillStyle(THEME.playerHighlight, 0.9);
  g.fillCircle(P, P * 0.7, P * 0.28);
  g.generateTexture("player", P * 2, P * 2);

  // Pickup: a small glowing coin.
  g.clear();
  g.fillStyle(THEME.pickup, 1);
  g.fillCircle(PK, PK, PK);
  g.fillStyle(THEME.pickupCore, 0.95);
  g.fillCircle(PK, PK, PK * 0.5);
  g.generateTexture("pickup", PK * 2, PK * 2);

  // Hazard: a spiky red disc.
  g.clear();
  g.fillStyle(THEME.hazard, 1);
  g.fillCircle(HZ, HZ, HZ);
  g.fillStyle(THEME.hazardCore, 0.9);
  g.fillCircle(HZ, HZ, HZ * 0.4);
  g.generateTexture("hazard", HZ * 2, HZ * 2);

  // Spark: a soft dot for particle bursts.
  g.clear();
  g.fillStyle(THEME.spark, 1);
  g.fillCircle(6, 6, 6);
  g.generateTexture("spark", 12, 12);

  // Floor tile with a subtle grid line, repeated by a TileSprite.
  const tile = 64;
  g.clear();
  g.fillStyle(THEME.background, 1);
  g.fillRect(0, 0, tile, tile);
  g.lineStyle(1, THEME.grid, 1);
  g.strokeRect(0, 0, tile, tile);
  g.generateTexture("tile", tile, tile);

  g.destroy();
}
