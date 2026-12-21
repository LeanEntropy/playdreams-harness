import "./styles.css";
import Phaser from "phaser";
import { getEnv } from "./core/env";
import { installErrorTrap } from "./core/errors";
import { installTestApi } from "./core/testApi";
import { createGameConfig } from "./game/config";

// Boot order matters: trap errors before anything can throw, parse env once,
// create the game, then install the test API against it.
installErrorTrap();
getEnv();

const game = new Phaser.Game(createGameConfig());
installTestApi(game);
