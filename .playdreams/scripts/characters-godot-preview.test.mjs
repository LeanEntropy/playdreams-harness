// The studio's Godot pictures with a stand-in for the protected program (design 2026-12-23, 4.1, 4.3):
// when it opens, restarts and closes, and one picture per request.
import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KEEPS, START_ERROR } from "./characters-godot-preview.mjs";
import { bad, FOX, PNG, ROW, setup, tick } from "./characters-godot-preview-fixture.mjs";

test("opening the tab starts Godot and draws nothing; every picture uses the same one", async () => {
  const s = setup();
  assert.deepEqual(await s.preview.open(FOX), { ok: true });
  assert.deepEqual([s.programs.length, s.programs[0].sent.length], [1, 0]);
  const first = await s.draw();
  assert.deepEqual(
    [first.ok, first.version, first.clip, first.seconds, first.model, first.note, first.project],
    [true, "4.8.0", "Walk", 0.3, "a".repeat(64), undefined, undefined],
  );
  assert.ok(first.png.equals(PNG));
  assert.equal((await s.draw({ seconds: 1 })).seconds, 1);
  assert.equal(s.programs.length, 1);
  const { code, ...hello } = s.programs[0].hello;
  assert.match(code, /^[0-9a-f]{32}$/);
  assert.equal(hello.scene, FOX.file);
  assert.equal(s.programs[0].args.includes(code), false, "the game could read it there");
  assert.equal(s.programs[0].args.includes("--headless"), false);
  await s.preview.close();
  assert.equal(s.programs[0].state, "closed");
});

test("the same request at once is drawn once, and of the waiting ones only the newest", async () => {
  const held = [];
  const s = setup({ act: (p, r) => held.push(() => p.draw(r)) });
  const [a, same, b, c] = [s.draw(), s.draw(), s.draw({ seconds: 1 }), s.draw({ seconds: 2 })];
  assert.equal(a, same);
  assert.equal((await b).code, "SUPERSEDED");
  while (!held.length) await tick(5);
  held.shift()();
  assert.equal((await a).seconds, 0.3);
  while (!held.length) await tick(5);
  held.shift()();
  assert.equal((await c).seconds, 2);
  assert.equal(s.programs[0].sent.length, 2);
});

test("an answer with another id or the wrong code is not taken", async () => {
  const s = setup({
    pictureMs: 80,
    act: (p, r) => {
      p.say({ id: "other", ok: true });
      p.say({ code: "guess", id: r.id, ok: true });
    },
  });
  const r = await s.draw();
  assert.deepEqual([r.code, r.error], ["TOO_LONG", "Godot took too long and was stopped."]);
  assert.equal(s.programs[0].state, "closed");
});

test("a changed file restarts Godot, before a picture and during one", async () => {
  let edit = false;
  const s = setup({
    act(p, r) {
      if (edit) s.put("game/coat.gdshader", "edited while it was drawn");
      edit = false;
      p.draw(r);
    },
  });
  assert.equal((await s.draw()).ok, true);
  utimesSync(join(s.game, "coat.gdshader"), 5, 5);
  assert.equal((await s.draw({ seconds: 1 })).ok, true);
  assert.equal(s.programs.length, 2);
  edit = true;
  assert.equal((await s.draw({ seconds: 2 })).ok, true);
  assert.equal(s.programs.length, 3);
  s.put("game/notes.md", "no part of the game");
  s.put("game/.godot/editor/state.cfg", "the open editor's own");
  s.put("art/characters/fox/character.json", "{}");
  assert.equal((await s.draw({ seconds: 3 })).ok, true);
  assert.equal(s.programs.length, 3);
  s.put("game/.godot/imported/a.scn", "imported again");
  assert.equal((await s.draw({ seconds: 4 })).ok, true);
  assert.equal(s.programs.length, 4);
});

test("another character gets its own Godot, and never two at once", async () => {
  const s = setup();
  await s.draw();
  await s.draw({ id: "wolf", file: "res://characters/wolf.tscn" });
  assert.deepEqual(
    s.programs.map((p) => p.state),
    ["closed", "open"],
  );
});

test("a game that keeps something is noticed, and gets a new Godot for each picture", async () => {
  const s = setup({ act: (p, r) => p.draw(r, { same: false }) });
  assert.equal((await s.draw()).note, undefined, "the first picture began clean");
  const second = await s.draw({ seconds: 1 });
  assert.deepEqual([second.ok, second.note, s.programs.length], [true, KEEPS, 2]);
  await s.draw({ seconds: 2 });
  assert.equal(s.programs.length, 3);
});

test("the next Godot waits until the last one is gone", async () => {
  let gone;
  const t = setup({
    act(p, r) {
      // Set before the picture is there: Godot is closed right after it.
      if (p === t.programs[1])
        p.close = () =>
          new Promise((done) => {
            gone = () => {
              p.end();
              done(true);
            };
          });
      p.draw(r, { same: false });
    },
  });
  await t.draw();
  await tick(5);
  assert.equal(t.programs[0].state, "closed");
  await t.draw({ seconds: 1 });
  const third = t.draw({ seconds: 2 });
  await tick(30);
  assert.equal(t.programs.length, 2, "never two at once");
  gone();
  assert.equal((await third).ok, true);
  assert.equal(t.programs.length, 3);
});

test("a check without an answer closes Godot too, without that note", async () => {
  const s = setup({ pictureMs: 40, act: (p, r) => p.draw(r, { same: null }) });
  await s.draw();
  assert.equal((await s.draw({ seconds: 1 })).note, undefined);
  assert.equal(s.programs.length, 2);
});

test("it closes after the idle time and on leaving, and a picture being drawn is finished first", async () => {
  const s = setup({ idleMs: 60 });
  await s.preview.open(FOX);
  await tick(120);
  assert.equal(s.programs[0].state, "closed");
  assert.equal((await s.draw()).ok, true, "Refresh starts it again");
  let release;
  const t = setup({ act: (p, r) => (release = () => p.draw(r)) });
  const late = t.draw();
  while (!release) await tick(5);
  t.preview.leave();
  assert.equal(t.programs[0].state, "open");
  release();
  assert.equal((await late).ok, true);
  await tick(5);
  assert.equal(t.programs[0].state, "closed");
});

test("the idle time never ends a picture that is being drawn, and still closes Godot after it", async () => {
  let release;
  const s = setup({ idleMs: 60, act: (p, r) => (release = () => p.draw(r)) });
  await s.preview.open(FOX);
  const slow = s.draw();
  while (!release) await tick(5);
  await tick(150);
  assert.equal(s.programs[0].state, "open");
  release();
  assert.equal((await slow).ok, true);
  await tick(150);
  assert.equal(s.programs[0].state, "closed");
});

test("leaving the tab during the start ends the start", async () => {
  const s = setup({ ready: () => null });
  const opened = s.preview.open(FOX);
  while (!s.programs.length) await tick(5);
  s.preview.leave();
  assert.deepEqual(await opened, { ok: false });
  assert.equal(s.programs[0].state, "closed");
});

test("after two failed starts only Refresh tries again", async () => {
  let works = false;
  const s = setup({ helper: () => (works ? { pid: 1 } : { error: "Access is denied" }) });
  for (let i = 0; i < 3; i++) await s.preview.open(FOX);
  assert.equal(s.programs.length, 2);
  const r = await s.draw();
  assert.deepEqual(
    [r.code, r.error],
    ["NOT_PROTECTED", "Godot could not be started safely on this computer: Access is denied."],
  );
  works = true;
  assert.equal((await s.draw()).ok, true);
});

test("one that Windows does not confirm as closed blocks the next picture until it is gone", async () => {
  const s = setup({ closes: false });
  await s.draw();
  s.put("game/coat.gdshader", "edited, and of another size");
  assert.equal((await s.draw({ seconds: 1 })).error, "Godot could not be closed.");
  assert.equal(s.programs.length, 1);
  s.programs[0].end();
  await tick();
  assert.equal((await s.draw({ seconds: 2 })).ok, true);
});

test("an answer is heard behind text that the game printed without a line break", async () => {
  const s = setup({
    act: (p, r) => {
      const say = p.line;
      p.line = (text) => say(`score: [PREVIEW] {"a":1} ${text}`);
      p.draw(r);
    },
  });
  assert.equal((await s.draw()).ok, true);
});

test("a missing scene, or one outside the game, starts nothing", async () => {
  const s = setup();
  assert.equal(
    (await s.draw({ file: "res://characters/none.tscn" })).error,
    "characters/none.tscn was not found.",
  );
  const t = setup({ contain: () => false });
  assert.equal((await t.draw()).code, "NO_SCENE");
  assert.equal(s.programs.length + t.programs.length, 0);
});

test("an early error and another project version are said beside the picture", async () => {
  const s = setup({ ready: { start_errors: [ROW] } });
  s.put("game/project.godot", 'config/features=PackedStringArray("4.6")\n');
  const r = await s.draw();
  assert.deepEqual(
    [r.ok, r.note, r.project],
    [true, `${START_ERROR} characters/coat.gd:12: Invalid call`, "4.6"],
  );
  const t = setup(bad("changed", "res://a/coat.png"));
  t.put("game/project.godot", 'config/features=PackedStringArray("4.6")\n');
  const no = await t.draw();
  assert.deepEqual(
    [no.error, no.action],
    [
      "coat.png changed since Godot imported it. Open the game in Godot 4.6 to import it.",
      undefined,
    ],
  );
});

test("an import closes the open Godot first, and no picture starts beside it", async () => {
  let release;
  const s = setup({
    importer: async ({ closePreview, gameDir, project }) => {
      assert.equal(await closePreview(), true);
      assert.deepEqual([s.programs[0].state, project], ["closed", "4.8"]);
      await new Promise((r) => (release = r));
      return { ok: true, gameDir };
    },
  });
  await s.draw();
  const run = s.preview.importNow({ still: () => true });
  while (!release) await tick(5);
  assert.equal((await s.preview.importNow({ still: () => true })).code, "IMPORTING");
  assert.equal((await s.draw({ seconds: 1 })).code, "IMPORTING");
  assert.deepEqual(await s.preview.open(FOX), { ok: false });
  release();
  assert.equal((await run).ok, true);
  assert.equal((await s.draw({ seconds: 1 })).ok, true);
});
