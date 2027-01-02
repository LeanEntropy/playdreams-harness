// time-limits — how long a build or a game start may take. A big game needs many minutes, so a build ends
// only when it shows no sign of life, or at a generous upper limit. Change both in .playdreams/config.json:
//   "timeLimits": { "totalMinutes": 240, "quietMinutes": 15, "gameStartMinutes": 10 }
// gameStartMinutes: one start of the game for a check, a picture or a measurement. A hanging game works
// without end, so there only the time can tell.
// Reaching a limit says nothing about the game: callers report "not finished", never a failure.
import { join } from "node:path";
import { HARNESS_ROOT, readJsonSafe } from "../paths.mjs";

const MINUTE = 60_000;
const DEFAULTS = { totalMinutes: 240, quietMinutes: 15, gameStartMinutes: 10 };
const MAX_MINUTES = 7 * 24 * 60; // beyond about 24 days a timer fires at once

/** { totalMs, quietMs, startMs } of this project. A value that is no positive number counts as not set. */
export function timeLimits(root = HARNESS_ROOT) {
  const set = readJsonSafe(join(root, ".playdreams/config.json"))?.timeLimits ?? {};
  const of = (key) =>
    MINUTE * (Number(set[key]) > 0 ? Math.min(Number(set[key]), MAX_MINUTES) : DEFAULTS[key]);
  return {
    totalMs: of("totalMinutes"),
    quietMs: of("quietMinutes"),
    startMs: of("gameStartMinutes"),
  };
}

/** "90 s", "15 min" */
export const spell = (ms) =>
  ms < 2 * MINUTE ? `${Math.round(ms / 100) / 10} s` : `${Math.round(ms / MINUTE)} min`;

export const LIMIT_HINT =
  'to allow more, set "timeLimits": { "totalMinutes": 480, "quietMinutes": 30 } in .playdreams/config.json';
