// What the studio's Godot pictures read of a game without starting Godot (godot-project-files.mjs).
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { godotEditorOpen, projectStamp, stampChanges } from "./godot-project-files.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("an open Godot is found by its project, and an unreadable one counts", async () => {
  // Off Windows the same command lines with that system's paths.
  const windows = process.platform === "win32";
  const native = (line) =>
    windows || line === null ? line : line.replace(/C:(?=[\\/])/g, "").replaceAll("\\", "/");
  const open = (...lines) =>
    godotEditorOpen(native("C:/Games/Fox"), { list: async () => lines.map(native) });
  for (const line of [
    '"C:\\Godot.exe" --path C:\\games\\fox --editor',
    '"C:\\Godot.exe" -e --path "C:/Games/Fox/"',
    '"C:\\Godot.exe" "C:\\Games\\Fox\\project.godot"',
  ])
    assert.equal(await open(line), true, String(line));
  // Its folder cannot be told from the outside: maybe this one, and it is said so.
  for (const line of [
    '"C:\\Godot.exe" --editor',
    '"C:\\Godot.exe" --path . --editor',
    '"C:\\Godot.exe" --editor --path "..\\Fox"',
    '"C:\\Godot.exe" -e project.godot',
    '"C:\\Godot.exe" --path C:\\Games\\Fox', // the game itself, being played
    ...(windows ? ['"C:\\Godot.exe" --path \\Games\\Fox -e'] : []), // on the current drive
    null,
  ])
    assert.equal(await open(line), "maybe", String(line));
  assert.equal(await open(null, '"C:\\Godot.exe" -e --path "C:/Games/Fox"'), true);
  for (const line of [
    '"C:\\Godot.exe" --path C:\\Games\\Wolf --editor',
    '"C:\\Godot.exe" --project-manager',
    '"C:\\Godot.exe" --path "C:\\Games\\Fox" --script "C:\\h\\godot\\character_preview.gd"',
  ])
    assert.equal(await open(line), false, line);
  assert.equal(await open(), false);
  assert.equal(await godotEditorOpen("C:/x", { list: () => Promise.reject(Error()) }), "maybe");
});

test("the stamp follows Godot's own view of the project", async () => {
  const root = makeTempDir("godot-stamp-");
  const put = (rel, text = "x") => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  for (const f of [
    "a.gd",
    "sub/b.png",
    ".git/x",
    ".godot/editor/x",
    ".godot/imported/b.ctex",
    "off/.gdignore",
    "off/c.gd",
    "work/d.gd",
    "n.md",
  ])
    put(f);
  const first = await projectStamp(root, { skip: [join(root, "work")] });
  assert.deepEqual([...first.keys()].sort(), [".godot/imported/b.ctex", "a.gd", "sub/b.png"]);
  put("a.gd", "longer");
  put("new.gd");
  const second = await projectStamp(root, { skip: [join(root, "work")] });
  assert.deepEqual(stampChanges(first, second), ["a.gd", "new.gd"]);
  assert.deepEqual(stampChanges(second, first), ["a.gd", "new.gd"]);
});

test("the stamp sees changes in linked folders, and no loop holds it", async () => {
  const root = makeTempDir("godot-links-");
  const [game, shared] = [join(root, "game"), join(root, "shared")];
  for (const dir of [join(game, "work"), join(shared, "deep")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(shared, "deep/coat.gdshader"), "x");
  writeFileSync(join(game, "work/own.gd"), "x");
  const link = (to, at) => symlinkSync(to, at, "junction");
  link(shared, join(game, "shared"));
  link(shared, join(game, "again"));
  link(shared, join(shared, "deep/self"));
  link(game, join(shared, "back"));
  link(root, join(game, "up"));
  link(join(game, "work"), join(game, "linked-work")); // the game uses it, though `work` is skipped
  link(join(root, "none"), join(game, "broken"));
  const stamp = () => projectStamp(game, { skip: [join(game, "work")] });
  const first = await stamp();
  assert.equal(first.size, 2, [...first.keys()].join());
  assert.deepEqual(stampChanges(first, await stamp()), []);
  writeFileSync(join(shared, "deep/coat.gdshader"), "longer");
  writeFileSync(join(game, "work/own.gd"), "longer");
  assert.equal(stampChanges(first, await stamp()).length, 2);
});
