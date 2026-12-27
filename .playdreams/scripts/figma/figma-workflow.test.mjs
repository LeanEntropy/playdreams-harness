import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GODOT } from "./figma-export-godot.mjs";
import { UNITY } from "./figma-export-unity.mjs";
import { HandEditError } from "./figma-safe-write.mjs";
import { DIGIT_REF, FRAME_LINK, fakeFigma, JPEG, tempProject } from "./figma-testkit.mjs";
import { exportScreen, readScreen } from "./figma-workflow.mjs";

async function screen(options = {}) {
  const root = tempProject();
  const { fetch, calls } = fakeFigma(options);
  await readScreen(FRAME_LINK, { screen: "Main Menu" }, { root, fetch, env: {} });
  const run = (engine, args = {}) =>
    exportScreen("main_menu", args, engine, { root, fetch, env: {} });
  return { root, run, calls, fetch };
}
const text = (root, path) => readFileSync(join(root, path), "utf8");
const TSCN = "screens/main_menu.tscn";
const NEW = `${TSCN}.figma-new`;

test("every picture a Godot scene names exists on disk, with an extension that matches its bytes", async () => {
  const { root, run } = await screen({ fill: JPEG });
  await run(GODOT);
  const paths = [...text(root, TSCN).matchAll(/path="res:\/\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(paths.length >= 5);
  for (const p of paths) assert.ok(existsSync(join(root, p)), p);
  assert.ok(paths.some((p) => p.endsWith(`_${DIGIT_REF}.jpg`))); // a JPEG fill, ref starts with a digit
});

test("every picture a Unity builder names exists on disk", async () => {
  const { root, run } = await screen();
  await run(UNITY);
  const cs = text(root, "Assets/Editor/Figma/FigmaBuild_MainMenu.cs");
  const paths = [...cs.matchAll(/"(Assets\/UI\/Figma\/main_menu\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(paths.length >= 8);
  for (const p of paths) assert.ok(existsSync(join(root, p)), p);
  assert.ok(existsSync(join(root, "Assets/Editor/Figma/FigmaUi.cs")));
});

test("an unedited scene is updated quietly; line endings do not count as an edit", async () => {
  const { root, run } = await screen();
  const first = await run(GODOT);
  assert.ok(first.done.written.includes(TSCN));
  writeFileSync(join(root, TSCN), text(root, TSCN).replaceAll("\n", "\r\n"));
  assert.deepEqual((await run(GODOT)).done.written, []);
});

test("a hand-edited scene is never replaced without --force, which keeps a backup", async () => {
  const { root, run } = await screen();
  await run(GODOT);
  const edited = `${text(root, TSCN)}\n[node name="Mine" type="Button" parent="."]\n`;
  writeFileSync(join(root, TSCN), edited);
  await assert.rejects(run(GODOT), (e) => e instanceof HandEditError && e.paths[0] === TSCN);
  assert.equal(text(root, TSCN), edited);

  await run(GODOT, { beside: true });
  assert.equal(text(root, TSCN), edited);
  assert.doesNotMatch(text(root, NEW), /Mine/);
  await assert.rejects(run(GODOT), HandEditError); // still protected afterwards

  const { done } = await run(GODOT, { force: true });
  assert.doesNotMatch(text(root, TSCN), /Mine/);
  assert.equal(text(root, done.backups[0]), edited);
});

test("a scene this tool never wrote is protected too", async () => {
  const { root, run } = await screen();
  mkdirSync(join(root, "screens"));
  writeFileSync(join(root, TSCN), "[gd_scene format=3]\n");
  await assert.rejects(run(GODOT), HandEditError);
  assert.equal(existsSync(join(root, "ui")), false); // and nothing else was written either
});

test("read protects hand edits to the canonical file and refuses to swap frames", async () => {
  const { root, fetch } = await screen();
  const file = ".playdreams/figma/main_menu.canonical.json";
  writeFileSync(join(root, file), text(root, file).replace("12,450", "99"));
  const again = (link, args = {}) =>
    readScreen(link, { screen: "main_menu", ...args }, { root, fetch, env: {} });
  await assert.rejects(again(FRAME_LINK), HandEditError);
  await again(FRAME_LINK, { force: true });
  assert.match(text(root, file), /12,450/);
  await assert.rejects(again(FRAME_LINK.replace("KEY1", "KEY2")), /another Figma frame/);
});

test("a second export reuses image fills and works without a token once pictures exist", async () => {
  const { root, run, calls } = await screen();
  await run(GODOT);
  const before = calls.filter((c) => c.url.includes("/fill/")).length;
  await run(GODOT);
  assert.equal(calls.filter((c) => c.url.includes("/fill/")).length, before);
  writeFileSync(join(root, ".env"), "JEN_FIGMA_ENABLED=true\nFIGMA_PAT=\n");
  const { plan } = await run(GODOT);
  assert.ok(plan.notes.some((n) => /reused the earlier picture/.test(n.what)));
});

test("a picture Figma cannot deliver is reported, and the layer stays without a texture", async () => {
  const { root, run } = await screen({ fill: Buffer.from("not an image") });
  const { plan } = await run(GODOT);
  assert.ok(plan.notes.some((n) => n.how === "dropped" && n.what.includes(DIGIT_REF)));
  assert.doesNotMatch(text(root, TSCN), new RegExp(DIGIT_REF));
});

test("--dry-run writes nothing; files go to the configured game folder", async () => {
  const { root, run } = await screen();
  await run(GODOT, { "dry-run": true });
  assert.equal(existsSync(join(root, "screens")), false);
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ gameDir: "Game" }));
  await run(GODOT);
  assert.ok(existsSync(join(root, "Game", TSCN)));
  assert.equal(existsSync(join(root, "screens")), false);
});

test("a file written by the June exporter is refused with the fix", async () => {
  const { root, run } = await screen();
  const file = join(root, ".playdreams/figma/main_menu.canonical.json");
  writeFileSync(file, JSON.stringify({ screen: "main_menu", tree: [] }));
  await assert.rejects(run(GODOT), /run read again/);
});
