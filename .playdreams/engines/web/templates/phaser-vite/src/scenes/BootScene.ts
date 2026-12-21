import Phaser from "phaser";
import { createPlaceholderTextures } from "../render/textures";

// Generates the procedural textures (synchronous — no files to load) and hands
// straight off to Play. A real prototype would preload atlases/audio here.
export class BootScene extends Phaser.Scene {
  constructor() {
    super("Boot");
  }

  create(): void {
    createPlaceholderTextures(this);
    this.scene.start("Play");
  }
}
