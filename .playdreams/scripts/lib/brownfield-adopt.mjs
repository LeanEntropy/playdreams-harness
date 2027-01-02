// adoptBrownfield with the game's placement read from the project's committed config, so the
// /setup-game CLI cannot adopt a project whose gameDirMode was never recorded.

import { adoptBrownfield } from "../scope-state.mjs";
import { gameDirMode, readConfig } from "./game-dir-config.mjs";

export function adoptBrownfieldAt(root, s, opts = {}, now) {
  return adoptBrownfield(s, { ...opts, gameDirMode: gameDirMode(readConfig(root)) }, now);
}
