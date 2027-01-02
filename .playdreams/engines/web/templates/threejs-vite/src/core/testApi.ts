// Installs window.__GAME_TEST__ — the stable, framework-agnostic contract the
// harness web runners and the Playwright suite drive the game through. It is a
// thin adapter over the Game controller; all real logic lives in the sim.

import type { Game } from "../game/Game";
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
   * OPTIONAL. Pose the view for a NAMED SHOT from the prototype's shots.json, so a
   * capture is comparable run to run. A template without it can only serve
   * camera-independent shots — the runner FAILS a camera shot rather than silently
   * capturing the default framing.
   */
  applyShot?(shot: ShotSpec): void;
}

/** The subset of a shots.json entry a template needs (see .playdreams/scripts/web-shots.mjs). */
export interface ShotSpec {
  id: string;
  camera?: { pos?: [number, number, number]; look?: [number, number, number]; fov?: number };
  apply?: string;
}

declare global {
  interface Window {
    __GAME_TEST__?: GameTestApi;
  }
}

export function installTestApi(game: Game): void {
  window.__GAME_TEST__ = {
    renderGameToText: () => game.renderText(),
    advanceTime: (ms) => game.advance(ms),
    injectInput: (action, opts) => game.injectInput(action, opts),
    setSeed: (seed) => game.reseed(seed),
    getErrors: () => getErrors(),
    checkInvariants: () => game.checkInvariants(),
    applyShot: (shot) => game.applyShot(shot),
  };
}
