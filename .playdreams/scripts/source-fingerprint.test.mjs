import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { EngineUnknownError } from "./reference-engine-adapter.mjs";
import { sourceRevision } from "./source-fingerprint.mjs";

test("sourceRevision({root, engine, gameDir}) ignores caches, build output and captures; changes on any source or config input; refuses an unknown engine", () => {
  const root = makeTempDir("fp-");
  const w = (rel, body) => {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  w("game/src/sim.ts", "a");
  w("game/index.html", "<html>");
  w("game/vite.config.ts", "x");
  w("game/package-lock.json", "{}");
  w("game/public/assets/car.png", "png");
  w("docs/GDD.md", "# g");
  const at = () => sourceRevision({ root, engine: "web", gameDir: "game" }).revision;
  const r0 = at();
  w("game/dist/index.js", "built");
  w("game/node_modules/phaser/x.js", "dep");
  w(".playdreams/var/screenshots/web/a.png", "png");
  w("game/screenshots/a.png", "png");
  assert.equal(at(), r0);
  for (const rel of [
    "game/index.html",
    "game/vite.config.ts",
    "game/package-lock.json",
    "game/public/assets/car.png",
  ]) {
    w(rel, `${rel}-changed`);
    assert.notEqual(at(), r0, `${rel} is a build input`);
  }
  assert.throws(
    () => sourceRevision({ root, engine: "unreal", gameDir: "game" }),
    EngineUnknownError,
  );
  rmSync(root, { recursive: true, force: true });
});
