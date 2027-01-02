// The engine pictures follow the game folder that is set now (review 2026-12-24, finding 2).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { enginePreview } from "./characters-extension-preview.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

/** Every bridge that is made, with the folder it was made for. */
function bridges() {
  const made = [];
  const add = (dir) => {
    const one = { dir, closed: false, calls: [] };
    made.push(one);
    return {
      draw: async () => one.calls.push("draw") && { ok: true, png: PNG },
      importNow: async () => one.calls.push("import") && { ok: true },
      open: async () => ({ ok: true }),
      leave: async () => {},
      close: async () => {
        one.closed = true;
        return true;
      },
    };
  };
  const load = async () => ({
    createGodotPreview: ({ gameDir }) => add(gameDir),
    createCharacterPreview: ({ project: dir }) => add(dir),
  });
  return { made, load };
}
const PNG = encodePng({ width: 80, height: 64, data: Buffer.alloc(80 * 64 * 4, 200) });
const SIZE = { id: "fox", file: "fox", width: 80, height: 64 };

test("a changed game folder is used by the next picture and import, and the old Godot closes", async () => {
  const root = makeTempDir("two-games-");
  mkdirSync(join(root, ".playdreams"));
  const use = (config) =>
    writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify(config));
  const { made, load } = bridges();
  for (const engine of ["godot", "unity"]) {
    made.length = 0;
    for (const gameDir of ["a", "b"]) {
      use({ engine, gameDir });
      const preview = enginePreview(root, engine, { load });
      assert.equal(enginePreview(root, engine), preview, "kept while the setting stays");
      assert.equal((await preview.draw(SIZE)).ok, true);
      await preview.importNow?.({});
    }
    assert.deepEqual(
      made.map((m) => [m.dir, m.calls]),
      ["a", "b"].map((dir) => [
        join(root, dir),
        engine === "godot" ? ["draw", "import"] : ["draw"],
      ]),
    );
    if (engine === "godot") assert.deepEqual([made[0].closed, made[1].closed], [true, false]);
    if (engine === "godot") use({ engine: "unity", gameDir: "b" });
  }
});

test("a prototype that becomes active later gets its preview", async () => {
  const root = makeTempDir("prototypes-");
  for (const dir of [".playdreams", "prototypes"]) mkdirSync(join(root, dir));
  const config = { engine: "godot", gameDirMode: "prototypes-workspace" };
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify(config));
  const { made, load } = bridges();
  assert.equal(enginePreview(root, "godot"), null);
  const registry = { active: "fox", prototypes: { fox: { status: "active" } } };
  writeFileSync(join(root, "prototypes/registry.json"), JSON.stringify(registry));
  assert.notEqual(enginePreview(root, "godot"), null);
  assert.equal((await enginePreview(root, "godot", { load }).draw(SIZE)).ok, true);
  assert.deepEqual(
    made.map((m) => m.dir),
    [join(root, "prototypes", "fox")],
  );
});
