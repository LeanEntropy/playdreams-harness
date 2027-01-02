import Phaser from "phaser";
import { TUNING } from "../config/tuning";
import { THEME } from "../render/theme";
import { BootScene } from "../scenes/BootScene";
import { PlayScene } from "../scenes/PlayScene";

// The single source of truth for the Phaser game. Renderer is AUTO (WebGL with
// a Canvas fallback). FIT + CENTER_BOTH keeps a fixed design resolution and
// letterboxes to any viewport — desktop or a 390x844 phone — which is also what
// keeps world bounds (and therefore the sim) constant across devices.

export function createGameConfig(): Phaser.Types.Core.GameConfig {
  return {
    type: Phaser.AUTO,
    backgroundColor: THEME.backgroundCss,
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      parent: "app",
      width: TUNING.design.width,
      height: TUNING.design.height,
    },
    render: {
      antialias: true,
      powerPreference: "high-performance",
    },
    // We run our own fixed-timestep sim (see FixedClock), so no Phaser physics.
    callbacks: {
      // The canvas only exists after boot; tag it here for CSS/QA targeting.
      postBoot: (game) => {
        game.canvas.id = "game-canvas";
        game.canvas.setAttribute("aria-label", "Playable game canvas");
      },
    },
    scene: [BootScene, PlayScene],
  };
}
