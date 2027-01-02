// Merges every input source into one InputIntent so gameplay stays
// source-agnostic. In live play: keyboard (arrows + WASD) + the touch stick,
// R (or a touch tap) to restart. In testMode: ONLY the injected intent, so
// __GAME_TEST__.injectInput drives the game deterministically with no live
// keyboard/pointer noise.

import Phaser from "phaser";
import type { InputIntent } from "../game/types";
import { VirtualStick } from "./virtualStick";

type KeyMap = Record<"W" | "A" | "S" | "D" | "R", Phaser.Input.Keyboard.Key>;

export class InputSystem {
  private readonly cursors: Phaser.Types.Input.Keyboard.CursorKeys;
  private readonly keys: KeyMap;
  private readonly stick: VirtualStick;
  private readonly injected: InputIntent = { x: 0, y: 0, restart: false };

  constructor(scene: Phaser.Scene) {
    const keyboard = scene.input.keyboard;
    if (keyboard === null) {
      throw new Error("Keyboard input plugin is not available");
    }
    this.cursors = keyboard.createCursorKeys();
    const Codes = Phaser.Input.Keyboard.KeyCodes;
    this.keys = {
      W: keyboard.addKey(Codes.W),
      A: keyboard.addKey(Codes.A),
      S: keyboard.addKey(Codes.S),
      D: keyboard.addKey(Codes.D),
      R: keyboard.addKey(Codes.R),
    };
    this.stick = new VirtualStick(scene);
  }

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
        this.injected.y = -1;
        break;
      case "down":
        this.injected.y = 1;
        break;
      case "stop":
        this.injected.x = 0;
        this.injected.y = 0;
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
        y: this.injected.y,
        restart: this.injected.restart,
      };
      this.injected.restart = false; // one-shot
      return intent;
    }

    let x = 0;
    let y = 0;
    if (this.cursors.left.isDown || this.keys.A.isDown) x -= 1;
    if (this.cursors.right.isDown || this.keys.D.isDown) x += 1;
    if (this.cursors.up.isDown || this.keys.W.isDown) y -= 1;
    if (this.cursors.down.isDown || this.keys.S.isDown) y += 1;

    const stick = this.stick.vector();
    x += stick.x;
    y += stick.y;

    const restart = Phaser.Input.Keyboard.JustDown(this.keys.R) || this.stick.consumeTap();
    return { x, y, restart };
  }
}
