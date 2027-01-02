// Every reason that a user reads when Godot draws no picture (design 2026-12-23, 4.5), with a stand-in
// for the protected program.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bad, ROW, setup } from "./characters-godot-preview-fixture.mjs";
import { godotSession, plainAnswer } from "./characters-godot-session.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

test("Windows does not say whose folder to use", {
  skip: process.platform !== "win32",
}, async () => {
  const { ready } = godotSession({ bin: "godot", gameDir: makeTempDir("no-home-"), home: null });
  assert.match((await ready).error, /could not be started safely .* whose folder to use\.$/);
});

const said = (over) => (p, r) => p.say({ id: r.id, ...over });
for (const [name, options, expected, offered] of [
  [
    "Godot is not found",
    { bin: () => null },
    "Godot was not found. Set its path in the project settings.",
  ],
  [
    "Godot is too old to run the script",
    { ready: (p) => void setTimeout(p.end), header: "4.5.1.stable" },
    "This needs Godot 4.6 or newer. Found 4.5.",
  ],
  [
    "the game was never imported",
    { imported: () => ({ project: true, godotDir: false, missing: [] }) },
    "Godot has not imported this game yet.",
    "import",
  ],
  [
    "a script class is not registered",
    { imported: () => ({ project: true, godotDir: true, missing: ["Coat"] }) },
    "Godot does not know the script class Coat yet.",
    "import",
  ],
  [
    "a file is not imported",
    bad("not_imported", "res://a/fox.glb"),
    "Godot has not imported fox.glb yet.",
    "import",
  ],
  [
    "a source changed since its import",
    bad("changed", "res://a/coat.png"),
    "coat.png changed since Godot imported it.",
    "import",
  ],
  [
    "with the editor open",
    { ...bad("changed", "res://a/coat.png"), editorOpen: async () => true },
    "coat.png changed since Godot imported it. Switch to the open Godot editor, which imports by itself.",
  ],
  [
    "with an editor that may be open",
    { ...bad("changed", "res://a/coat.png"), editorOpen: async () => "maybe" },
    "coat.png changed since Godot imported it. Godot may have this game open in another window. Switch to it, and it imports by itself, or close it and try again.",
  ],
  [
    "a file is missing",
    bad("missing", "res://a/coat.png"),
    "The scene needs a/coat.png, which was not found.",
  ],
  [
    "the scene has a script error",
    { ready: { errors: [ROW] } },
    "characters/coat.gd:12: Invalid call",
  ],
  [
    "the scene does not load",
    { ready: { loaded: false } },
    "characters/fox.tscn could not be loaded.",
  ],
  [
    "the start takes too long",
    { ready: () => null, startMs: 40 },
    "Godot took too long and was stopped.",
  ],
  [
    "the game quits at the start",
    { ready: (p) => void setTimeout(p.end) },
    "The game closed before the picture was drawn.",
  ],
  [
    "the game crashes at the start",
    { ready: (p) => void setTimeout(() => p.end(true)) },
    "The game crashed while starting. Last lines: Godot log line",
  ],
  [
    "the clip is missing",
    { act: said({ error: "no_clip" }) },
    "The model in this scene has no clip Walk.",
  ],
  [
    "the component is missing",
    { act: said({ error: "no_component" }) },
    "This scene has no node for Wet coat.",
  ],
  [
    "the component fails",
    { act: said({ error: "script", errors: [ROW] }) },
    "characters/coat.gd:12: Invalid call",
  ],
  [
    "nothing was drawn",
    { act: said({ error: "blank" }) },
    "Godot drew nothing. Last lines: Godot log line",
  ],
  ["the picture was not saved", { act: said({ ok: true }) }, "Godot could not save the picture."],
  ["the game quits", { act: (p) => p.end() }, "The game closed before the picture was drawn."],
  [
    "the game crashes",
    { act: (p) => p.end(true) },
    "The game crashed while drawing. Last lines: Godot log line",
  ],
])
  test(`the reason is shown, and the next request works: ${name}`, async () => {
    const s = setup(options);
    const r = await s.draw();
    assert.deepEqual(
      [r.ok, r.error, r.code === "CAN_IMPORT"],
      [false, expected, offered === "import"],
    );
    assert.equal(r.png, undefined);
    const again = await s.draw({ seconds: 1 });
    assert.equal(again.error, expected, "asked again, not stuck");
    await s.preview.close();
    assert.equal(
      s.programs.some((p) => p.state === "open"),
      false,
    );
  });

test("an answer that the game made up breaks nothing and leaves no Godot open", async () => {
  const odd = {
    bad: "x",
    errors: { length: 1 },
    start_errors: null,
    version: { a: 1 },
    model: "<b>",
    loaded: 1,
  };
  assert.deepEqual(plainAnswer(odd), {
    ok: false,
    same: undefined,
    loaded: false,
    error: "",
    version: "",
    model: "",
    path: "",
    errors: [],
    start_errors: [],
    bad: [],
  });
  const s = setup({ ready: odd });
  assert.equal((await s.draw()).ok, false);
  const t = setup({ act: (p, r) => p.say({ id: r.id, error: "script", errors: 5 }) });
  assert.equal((await t.draw()).code, "SCRIPT");
  const u = setup({ act: (p, r) => p.say({ id: r.id, error: "constructor" }) });
  assert.equal((await u.draw()).code, "NOT_SAVED");
  for (const p of [...s.programs, ...t.programs, ...u.programs]) assert.equal(p.state, "closed");
});

test("no Godot starts when the studio's session key cannot be closed to it", async () => {
  const asked = [];
  const s = setup({ hide: (file) => asked.push(file) && false });
  const r = await s.draw();
  assert.deepEqual([r.ok, r.code], [false, "NOT_STARTED"]);
  assert.match(r.error, /session key could not be protected/);
  assert.deepEqual(asked, [join(s.root, STORE_REL, "session-token")]);
  assert.equal(s.programs[0].sent.length, 0);
});

test("on Mac and Linux it says so and makes no folder", async () => {
  const home = join(makeTempDir("no-windows-"), "home");
  const s = godotSession({
    bin: "/godot",
    gameDir: "/game",
    scene: { id: "fox", file: "res://fox.tscn" },
    platform: "linux",
    home,
  });
  const r = await s.ready;
  assert.deepEqual([r.ok, r.code], [false, "NOT_PROTECTED"]);
  assert.match(r.error, /for Windows only/);
  assert.deepEqual([await s.close(), existsSync(home)], [true, false]);
});
