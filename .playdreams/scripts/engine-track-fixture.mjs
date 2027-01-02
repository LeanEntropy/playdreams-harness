// Test helper (never shipped): a fresh install of one engine exactly as the install-into CLI does
// it (install, record the engine, project). Shared by the eject and engine-switch tests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { install } from "./install-into.mjs";
import { setEngineVersion } from "./lib/engine-version.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { build } from "./projection-build.mjs";

export const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// A fixture value, not a harness default (there is none); it keeps the golden hashes stable.
const FIXTURE_VERSION = { godot: "4.7", unity: "6", web: "phaser-4" };

export function installFresh(engine, sourceRoot = SOURCE) {
  const target = makeTempDir(`track-${engine}-`);
  install({ sourceRoot, targetRoot: target, engine, gitTracked: () => [] });
  const cp = path.join(target, ".playdreams", "config.json");
  const fresh = { ...JSON.parse(fs.readFileSync(cp, "utf8")), engineVersions: {} };
  const c = setEngineVersion(fresh, engine, FIXTURE_VERSION[engine]);
  c.engine = engine;
  fs.writeFileSync(cp, `${JSON.stringify(c, null, 2)}\n`);
  build({ root: target });
  return target;
}
