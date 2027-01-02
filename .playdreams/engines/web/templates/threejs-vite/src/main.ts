import "./styles.css";
import { getEnv } from "./core/env";
import { installErrorTrap } from "./core/errors";
import { installTestApi } from "./core/testApi";
import { Game } from "./game/Game";

// Boot order matters: trap errors before anything can throw, parse env once,
// create the game, then start the render loop.
installErrorTrap();
const env = getEnv();

const game = new Game(env);
game.start();

if (env.testMode) {
  // Headless compositor warmup (the one non-obvious thing in this template).
  //
  // A Playwright PAGE screenshot of a COLD WebGL canvas comes back blank: in
  // headless Chromium the compositor does not include a freshly-created WebGL
  // layer in a page-surface capture until it has been presenting frames for
  // ~1 second (empirically: <500 ms -> blank, >=1000 ms -> the real scene). The
  // harness capture gate (run-web-capture.mjs) screenshots as soon as
  // window.__GAME_TEST__ appears, so if we install it immediately the gate fires
  // during the cold window and captures an empty frame. Phaser sidesteps this by
  // accident — its heavy boot delays its own test hook past the warmup — so this
  // 3D template does it on purpose. In testMode we render for WARMUP_MS first,
  // THEN expose the test API, which makes the harness wait out the warmup.
  //
  // This is testMode-only, so real play is never delayed. Determinism is
  // unaffected: in testMode the RAF loop renders but never steps the sim (only
  // advanceTime does), so the sim is still at frame 0 when the API appears.
  const WARMUP_MS = 1500;
  window.setTimeout(() => installTestApi(game), WARMUP_MS);
} else {
  installTestApi(game);
}

window.addEventListener("beforeunload", () => game.destroy());
