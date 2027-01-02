// Installs window.__GAME_TEST__ — the stable, framework-agnostic contract the
// harness web runners and the Playwright suite drive the game through. It is a
// thin adapter over the active PlayScene; all real logic lives in the sim.

import type Phaser from "phaser";
import type { PlayScene } from "../scenes/PlayScene";
import { getErrors } from "./errors";

export interface GameTestApi {
  /** Authoritative sim state as JSON (frame, mode, score, entities, ...). */
  renderGameToText(): string;
  /** Advance the fixed-timestep sim by `ms` (testMode determinism entry point). */
  advanceTime(ms: number): void;
  /** Semantic input: left|right|up|down|stop|tap. */
  injectInput(action: string, opts?: Record<string, unknown>): void;
  /** Reseed and restart the sim. */
  setSeed(seed: number): void;
  /** Uncaught errors / rejections captured since load. */
  getErrors(): string[];
  /**
   * OPTIONAL. This template's feel invariant(s), as violation messages ([] = holds).
   * The harness determinism pass reports "not declared" rather than failing when a
   * template omits it. Must have an EXTERNAL truth (TUNING), not an author threshold.
   */
  checkInvariants?(): string[];
  /**
   * OPTIONAL. Pose the view for a NAMED SHOT from the prototype's shots.json. This
   * 2D template does not implement it — its camera is fixed to the design rect — so
   * only camera-independent shots (viewport, DPR, sim time) are available here, and
   * the runner FAILS a camera shot rather than capturing the wrong framing.
   */
  applyShot?(shot: { id: string }): void;
}

declare global {
  interface Window {
    __GAME_TEST__?: GameTestApi;
  }
}

function playScene(game: Phaser.Game): PlayScene | undefined {
  const scene = game.scene.getScene("Play") as unknown as PlayScene | null;
  return scene ?? undefined;
}

export function installTestApi(game: Phaser.Game): void {
  window.__GAME_TEST__ = {
    renderGameToText: () => playScene(game)?.renderText() ?? "{}",
    advanceTime: (ms) => playScene(game)?.advance(ms),
    injectInput: (action, opts) => playScene(game)?.injectInput(action, opts),
    setSeed: (seed) => playScene(game)?.reseed(seed),
    getErrors: () => getErrors(),
    checkInvariants: () => playScene(game)?.checkInvariants() ?? [],
  };
}
