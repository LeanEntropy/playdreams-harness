// "Import in Godot" with a stand-in for Godot (design 2026-12-23, 4.3): every check is made again just
// before the start, it says what changed, and only the page can ask for it.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importGame, usableGodot } from "./characters-godot-import.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { projectRoutes } from "./project-tabs.mjs";

function setup(over = {}) {
  const gameDir = makeTempDir("godot-import-");
  writeFileSync(join(gameDir, "coat.png"), "x");
  const log = [];
  const note = (what, answer) => {
    log.push(what);
    return answer;
  };
  const ask = {
    gameDir,
    bin: join(gameDir, "coat.png"),
    project: "4.8",
    closePreview: async () => note("close", true),
    editorOpen: async () => note("editor", false),
    still: () => note("still", true),
    version: async () => "4.8",
    run: async ({ projectDir }) => {
      log.push("run");
      writeFileSync(join(projectDir, "coat.png.import"), "made");
      mkdirSync(join(projectDir, ".godot"), { recursive: true });
      writeFileSync(join(projectDir, ".godot/cache"), "made");
      return { ok: true };
    },
    ...over,
  };
  return { log, gameDir, run: () => importGame(ask) };
}

test("it closes the studio's Godot, checks, imports and lists what changed", async () => {
  const s = setup();
  assert.deepEqual(await s.run(), {
    ok: true,
    version: "4.8",
    changed: ["coat.png.import"],
    total: 1,
  });
  assert.deepEqual(s.log, ["close", "editor", "still", "run"]);
});

for (const [name, over, code] of [
  ["Godot is not found", { bin: null }, "NO_GODOT"],
  ["Godot has no full path", { bin: "godot.exe" }, "NO_GODOT"],
  ["the open Godot does not close", { closePreview: async () => false }, "STUCK"],
  [
    "an editor was opened after the button was shown",
    { editorOpen: async () => true },
    "EDITOR_OPEN",
  ],
  ["another version would rewrite the files", { version: async () => "4.9" }, "OTHER_VERSION"],
  ["the page shows another project", { still: () => false }, "STALE"],
])
  test(`nothing is imported when ${name}`, async () => {
    const s = setup(over);
    const r = await s.run();
    assert.deepEqual([r.ok, r.code, s.log.includes("run")], [false, code, false]);
  });

test("an editor that only may be open is not called open", async () => {
  const s = setup({ editorOpen: async () => "maybe" });
  const r = await s.run();
  assert.deepEqual([r.code, s.log.includes("run")], ["EDITOR_OPEN", false]);
  assert.match(r.error, /^Godot may have this game open/);
});

test("a failed import says why, and still what changed", async () => {
  const s = setup({
    run: async ({ projectDir }) => {
      writeFileSync(join(projectDir, "half.uid"), "x");
      return { ok: false, reason: "the import pass exited 1" };
    },
  });
  const r = await s.run();
  assert.deepEqual(
    [r.code, r.error, r.changed],
    ["IMPORT", "Godot could not import the game: the import pass exited 1.", ["half.uid"]],
  );
});

test("Godot must be a file with its full local path, wherever the setting comes from", {
  skip: process.platform !== "win32" && "Windows paths",
}, () => {
  const root = makeTempDir("godot-bin-");
  const bin = join(root, "tools", "godot.exe"); // some projects keep it in the repository
  mkdirSync(join(root, "tools"));
  writeFileSync(bin, "x");
  assert.equal(usableGodot(bin), true);
  assert.equal(usableGodot(bin.replaceAll("\\", "/")), true);
  const [drive, rest] = [bin.slice(0, 2), bin.slice(2)];
  for (const path of [
    "godot",
    "godot.exe",
    rest,
    `${drive}godot.exe`,
    "tools\\godot.exe",
    `\\\\localhost\\${drive[0]}$${rest}`,
    `//localhost/${drive[0]}$${rest}`,
    `\\\\?\\${bin}`,
    `\\\\.\\${bin}`,
    join(root, "tools"),
    join(root, "none.exe"),
    "",
    null,
  ])
    assert.equal(usableGodot(path), false, String(path));
});

test("the page key is needed, and no tool can import", async () => {
  const route = projectRoutes.get("POST plugin/characters/extension-import");
  const r = await route(
    { method: "POST", headers: { "x-pd-page-key": "wrong" } },
    { pageKey: "right" },
    new URLSearchParams(),
  );
  assert.deepEqual([r.status, r.code], [403, "BAD_PAGE_KEY"]);
  for (const dir of ["../studio-plugins/characters/mcp/", "./playdreams-mcp/"])
    for (const name of readdirSync(new URL(dir, import.meta.url)).filter(
      (f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"),
    ))
      assert.doesNotMatch(
        readFileSync(new URL(dir + name, import.meta.url), "utf8"),
        /importNow|characters-godot-import/,
        name,
      );
});
