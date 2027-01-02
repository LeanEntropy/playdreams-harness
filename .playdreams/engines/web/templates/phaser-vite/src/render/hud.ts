// In-canvas HUD: score, countdown, a hint line, and the win/lose banner. It is
// safe-area aware — the #safe-probe element reports env(safe-area-inset-*) in
// viewport pixels, which we convert into design pixels via the FIT scale ratio
// so the HUD clears notches/rounded corners on a phone.

import type Phaser from "phaser";
import { TUNING } from "../config/tuning";
import type { Mode, SimState } from "../game/types";
import { THEME } from "./theme";

const FONT = THEME.font;

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export class Hud {
  private readonly scene: Phaser.Scene;
  private readonly score: Phaser.GameObjects.Text;
  private readonly timer: Phaser.GameObjects.Text;
  private readonly hint: Phaser.GameObjects.Text;
  private readonly status: Phaser.GameObjects.Text;
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private lastMode: Mode = "playing";

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    const label = { fontFamily: FONT, fontSize: "30px", color: THEME.hudText };
    const dim = { fontFamily: FONT, fontSize: "22px", color: THEME.hudDim };

    this.score = scene.add.text(0, 0, "", label).setScrollFactor(0).setDepth(500);
    this.timer = scene.add.text(0, 0, "", label).setOrigin(1, 0).setScrollFactor(0).setDepth(500);
    this.hint = scene.add
      .text(0, 0, "Move: arrows / WASD / drag   -   grab every relay, dodge the hazard", dim)
      .setOrigin(0.5, 1)
      .setScrollFactor(0)
      .setDepth(500);
    this.status = scene.add
      .text(0, 0, "", {
        fontFamily: FONT,
        fontSize: "56px",
        color: THEME.win,
        align: "center",
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(600)
      .setVisible(false);

    this.recomputeInsets();
    this.layout();
    scene.scale.on("resize", this.onResize, this);
  }

  private onResize(): void {
    this.recomputeInsets();
    this.layout();
  }

  private recomputeInsets(): void {
    const probe = document.getElementById("safe-probe");
    const display = this.scene.scale.displaySize;
    const game = this.scene.scale.gameSize;
    if (probe === null || display.width <= 0 || display.height <= 0) {
      this.insets = { top: 0, right: 0, bottom: 0, left: 0 };
      return;
    }
    const style = getComputedStyle(probe);
    const ratioX = game.width / display.width;
    const ratioY = game.height / display.height;
    this.insets = {
      top: (Number.parseFloat(style.paddingTop) || 0) * ratioY,
      right: (Number.parseFloat(style.paddingRight) || 0) * ratioX,
      bottom: (Number.parseFloat(style.paddingBottom) || 0) * ratioY,
      left: (Number.parseFloat(style.paddingLeft) || 0) * ratioX,
    };
  }

  private layout(): void {
    const m = TUNING.hud.margin;
    const w = TUNING.design.width;
    const h = TUNING.design.height;
    this.score.setPosition(m + this.insets.left, m + this.insets.top);
    this.timer.setPosition(w - m - this.insets.right, m + this.insets.top);
    this.hint.setPosition(w / 2, h - m - this.insets.bottom);
    this.status.setPosition(w / 2, h / 2);
  }

  update(state: SimState): void {
    this.score.setText(`Relays ${state.score}/${TUNING.pickup.count}`);
    this.timer.setText(`${Math.ceil(state.timeLeft)}s`);
    if (state.mode !== this.lastMode) {
      this.lastMode = state.mode;
      this.applyMode(state.mode);
    }
  }

  private applyMode(mode: Mode): void {
    if (mode === "won") {
      this.status.setText("You win!\nTap / press R").setColor(THEME.win).setVisible(true);
    } else if (mode === "lost") {
      this.status.setText("Time up!\nTap / press R").setColor(THEME.lose).setVisible(true);
    } else {
      this.status.setVisible(false);
    }
  }
}
