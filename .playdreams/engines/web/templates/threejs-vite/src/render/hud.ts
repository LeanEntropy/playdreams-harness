// DOM-overlay HUD: score, countdown, a hint line, the win/lose banner, and a
// full-screen impact flash. A DOM overlay (rather than in-canvas text) is simpler
// for a 3D scene and trivially testable/inspectable. Safe-area insets are handled
// entirely in CSS (env(safe-area-inset-*)), so this file never computes geometry.

import { TUNING } from "../config/tuning";
import type { Mode, SimState } from "../game/types";
import { THEME } from "./theme";

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node === null) {
    throw new Error(`HUD element #${id} is missing from index.html`);
  }
  return node;
}

export class Hud {
  private readonly score = el("hud-score");
  private readonly timer = el("hud-timer");
  private readonly banner = el("hud-banner");
  private readonly flash = el("flash");
  private lastMode: Mode = "playing";

  update(state: SimState): void {
    this.score.textContent = `Orbs ${state.score}/${TUNING.pickup.count}`;
    this.timer.textContent = `${Math.ceil(state.timeLeft)}s`;
    if (state.mode !== this.lastMode) {
      this.lastMode = state.mode;
      this.applyMode(state.mode);
    }
  }

  private applyMode(mode: Mode): void {
    if (mode === "won") {
      this.showBanner("You win!\nTap / press R", THEME.win);
    } else if (mode === "lost") {
      this.showBanner("Time up!\nTap / press R", THEME.lose);
    } else {
      this.banner.hidden = true;
    }
  }

  private showBanner(text: string, color: string): void {
    this.banner.textContent = text;
    this.banner.style.color = color;
    this.banner.hidden = false;
  }

  /** Brief full-screen colour wash for impacts / win / lose (view-only juice). */
  flashScreen(color: string): void {
    this.flash.style.background = color;
    this.flash.style.opacity = "1";
    // Next frame, transition it back out (CSS handles the fade).
    requestAnimationFrame(() => {
      this.flash.style.opacity = "0";
    });
  }
}
