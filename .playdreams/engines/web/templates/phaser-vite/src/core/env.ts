// Runtime environment parsed once from the URL query string.
//   ?testMode=1  -> the sim clock is driven ONLY by __GAME_TEST__.advanceTime
//                   (RAF no longer steps gameplay), RNG is seeded, no real-time
//                   variance. This is how automated tests get determinism.
//   ?seed=N      -> override the RNG seed (default 42 in testMode).

import { TUNING } from "../config/tuning";

export interface Env {
  readonly testMode: boolean;
  readonly seed: number;
}

let cached: Env | null = null;

export function parseEnv(search: string = window.location.search): Env {
  const params = new URLSearchParams(search);
  const testMode = params.get("testMode") === "1";
  const rawSeed = params.get("seed");
  const parsed = rawSeed === null ? Number.NaN : Number.parseInt(rawSeed, 10);
  const seed = Number.isFinite(parsed) ? parsed : TUNING.sim.defaultSeed;
  return { testMode, seed };
}

/** Parse-once accessor shared by main.ts and the scenes. */
export function getEnv(): Env {
  if (cached === null) {
    cached = parseEnv();
  }
  return cached;
}
