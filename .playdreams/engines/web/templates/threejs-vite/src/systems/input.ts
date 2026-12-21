// Merges every input source into one InputIntent so gameplay stays
// source-agnostic. In live play: keyboard (arrows + WASD) + the touch stick,
// R (or a touch tap) to restart. In testMode: ONLY the injected intent, so
// __GAME_TEST__.injectInput drives the game deterministically with no live
// keyboard/pointer noise. The intent axes are (x, z) on the ground plane.

import type { InputIntent } from "../game/types";
import { VirtualStick } from "./virtualStick";

export class InputSystem {
  private readonly keys = new Set<string>();
  private readonly stick: VirtualStick;
  private readonly injected: InputIntent = { x: 0, z: 0, restart: false };
  private restartQueued = false;

  constructor(container: HTMLElement) {
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    this.stick = new VirtualStick(container);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "KeyR" && !this.keys.has("KeyR")) {
      this.restartQueued = true; // edge-triggered: one restart per press
    }
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  /** Test seam: set the held direction / queue a restart. */
  inject(action: string, _opts?: Record<string, unknown>): void {
    switch (action) {
      case "left":
        this.injected.x = -1;
        break;
      case "right":
        this.injected.x = 1;
        break;
      case "up":
        this.injected.z = -1;
        break;
      case "down":
        this.injected.z = 1;
        break;
      case "stop":
        this.injected.x = 0;
        this.injected.z = 0;
        break;
      case "tap":
        this.injected.restart = true;
        break;
      default:
        break;
    }
  }

  sample(testMode: boolean): InputIntent {
    if (testMode) {
      const intent: InputIntent = {
        x: this.injected.x,
        z: this.injected.z,
        restart: this.injected.restart,
      };
      this.injected.restart = false; // one-shot
      return intent;
    }

    let x = 0;
    let z = 0;
    if (this.keys.has("ArrowLeft") || this.keys.has("KeyA")) x -= 1;
    if (this.keys.has("ArrowRight") || this.keys.has("KeyD")) x += 1;
    if (this.keys.has("ArrowUp") || this.keys.has("KeyW")) z -= 1;
    if (this.keys.has("ArrowDown") || this.keys.has("KeyS")) z += 1;

    const stick = this.stick.vector();
    x += stick.x;
    z += stick.y;

    const restart = this.restartQueued || this.stick.consumeTap();
    this.restartQueued = false;
    return { x, z, restart };
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.stick.dispose();
  }
}
