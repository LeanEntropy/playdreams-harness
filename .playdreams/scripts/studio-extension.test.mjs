// @policy-exempt: reads the shipped templates and hashes only as input for a temporary project
import assert from "node:assert/strict";
import { cpSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importsIn } from "../studio-plugins/characters/client/module-imports.js";
import { CLOAK, GAME } from "../studio-plugins/characters/tests/extension-fixtures.mjs";
import { createExtension } from "./lib/studio-extension-new.mjs";
import { HARNESS, project } from "./lib/studio-extension-testkit.mjs";
import { put, STUDIO, text } from "./lib/studio-protect-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { check } from "./studio-extension.mjs";

const make = (root, engine, more = {}) =>
  createExtension({ root, engine, name: "wind-sway", ...more });

test("new on web: a valid extension whose effect the studio's frame accepts, and check passes", async () => {
  const root = project("web");
  const made = make(root, "web");
  assert.deepEqual(made.written, [
    `${GAME}/local-wind-sway/extension.json`,
    "prototypes/fox-run/src/wind-sway.js",
    "prototypes/fox-run/src/wind-sway.d.ts",
  ]);
  const card = JSON.parse(text(root, made.written[0]));
  assert.deepEqual(
    [card.id, card.label, card.preview.stage],
    ["local-wind-sway", "Wind sway", made.written[1]],
  );
  assert.deepEqual(importsIn(text(root, made.written[1])), []);
  for (const f of made.written) assert.doesNotMatch(text(root, f), /__[A-Z]+__/);
  const { verdict, rows } = await check({ root });
  assert.deepEqual([verdict.status, rows.length, rows[0].id], ["pass", 1, "local-wind-sway"]);
});

test("new on unity: the class, the file and the id agree", async () => {
  const root = project("unity");
  const made = make(root, "unity", { label: "Wind (grass)" });
  assert.equal(made.written[1], "Game/Assets/Scripts/WindSwayEffect.cs");
  const code = text(root, made.written[1]);
  assert.match(code, /class WindSwayEffect : MonoBehaviour, ICharacterExtension/);
  assert.match(code, /ExtensionId => "local-wind-sway"/);
  assert.doesNotMatch(code, /__[A-Z]+__/);
  assert.equal((await check({ root })).verdict.status, "pass");
});

test("new refuses, and writes nothing: a taken name or file, a bad name, a path outside, godot", () => {
  const root = project("web");
  put(root, "prototypes/fox-run/src/wind-sway.d.ts", "mine");
  const cases = [
    [make(root, "web"), /wind-sway\.d\.ts is already there\. Nothing was written/],
    [make(root, "web", { name: "Wet Coat" }), /short name in lower case/],
    [make(root, "web", { name: undefined }), /short name/],
    [make(root, "web", { label: "<b>" }), /--label/],
    [make(root, "web", { effect: "../out.js" }), /not a project path/],
    [make(root, "web", { effect: ".playdreams/x.js" }), /may not be in \.playdreams/],
    [make(root, "web", { effect: "prototypes/fox-run/src/a.ts" }), /must be a \.js file/],
    [make(root, "godot"), /no Godot template/],
    [make(root, null), /engine is not known/],
    [
      make(project("unity"), "unity", { effect: "Game/Assets/Other.cs" }),
      /must end in WindSwayEffect\.cs/,
    ],
  ];
  for (const [result, reason] of cases) {
    assert.equal(result.ok, false);
    assert.match(result.error, reason);
  }
  assert.equal(existsSync(join(root, GAME)), false);
  assert.equal(text(root, "prototypes/fox-run/src/wind-sway.d.ts"), "mine");
});

test("check: a broken file, a lost effect and an API this studio dropped each fail by name", async () => {
  const root = project("web");
  make(root, "web");
  const file = `${GAME}/local-wind-sway/extension.json`;
  const card = JSON.parse(text(root, file));
  const bad = async (value, reason) => {
    put(root, file, value);
    const { verdict, rows } = await check({ root });
    assert.equal(verdict.status, "fail");
    assert.match(rows[0].reason, reason);
  };
  await bad("{", /not a JSON object/);
  await bad(JSON.stringify({ ...card, api: 99 }), /API 99/);
  put(root, file, JSON.stringify(card));
  rmSync(join(root, "prototypes/fox-run/src/wind-sway.js"));
  assert.equal((await check({ root })).verdict.status, "fail");
});

test("check: nothing to check is never a pass, and another engine's extension says so", async () => {
  const root = project("web");
  assert.equal((await check({ root })).verdict.status, "unverifiable");
  assert.equal((await check({ root, id: "local-no" })).verdict.status, "absent");
  put(root, `${GAME}/${CLOAK.id}/extension.json`, JSON.stringify(CLOAK));
  assert.match((await check({ root, id: CLOAK.id })).verdict.reason, /is for unity/);
});

test("check: an edited stock studio file fails, whatever the extension", async () => {
  const root = project("web");
  make(root, "web");
  cpSync(
    join(HARNESS, ".playdreams/stock-hashes.json"),
    join(root, ".playdreams/stock-hashes.json"),
  );
  put(root, `${STUDIO}/client/main.js`, "// mine\n");
  const { verdict, edited } = await check({ root });
  assert.deepEqual([verdict.status, edited], ["fail", [`${STUDIO}/client/main.js`]]);
});

test("--live passes the drawing's own answer on, and no browser is never a pass", async () => {
  const root = project("web");
  make(root, "web");
  const live = (answer) =>
    check({
      root,
      live: true,
      deps: {
        liveWeb: async ({ source, card }) => {
          assert.match(source, /export function mount/);
          assert.equal(card.fields.length, 1);
          return answer;
        },
      },
    });
  assert.equal((await live({ status: "pass", notes: [] })).verdict.status, "pass");
  assert.equal((await live({ status: "fail", reason: "x" })).verdict.status, "fail");
  assert.equal(
    (await live({ status: "unverifiable", reason: "no" })).verdict.status,
    "unverifiable",
  );
});

test("new refuses a Windows device name, a hidden stream and a linked extensions folder", () => {
  const root = project("web");
  put(root, "prototypes/fox-run/src/main.js", "mine");
  for (const name of ["aux", "nul", "com1"])
    assert.match(make(root, "web", { name }).error, /Windows keeps names/, name);
  const effect = (path) => make(root, "web", { effect: path }).error;
  assert.match(effect("prototypes/fox-run/src/aux.js"), /Windows keeps names/);
  assert.match(effect("prototypes/fox-run/src/main.js:x.js"), /not a project path/);
  assert.match(
    make(project("unity"), "unity", { effect: "Game/a.cs:x/WindSwayEffect.cs" }).error,
    /not a project path/,
  );
  assert.equal(existsSync(join(root, GAME)), false);
  assert.equal(text(root, "prototypes/fox-run/src/main.js"), "mine");
  const away = makeTempDir("studio-ext-away-");
  symlinkSync(away, join(root, GAME), "junction");
  assert.match(make(root, "web").error, /is a link/);
  assert.equal(existsSync(join(away, "local-wind-sway")), false);
  assert.equal(existsSync(join(root, "prototypes/fox-run/src/wind-sway.js")), false);
});

test("new on unity never makes a class that hides one of Unity's or the template's Values", () => {
  for (const [name, wanted] of [
    ["light", "LightEffect"],
    ["cloth", "ClothEffect"],
    ["values", "ValuesEffect"],
  ]) {
    const root = project("unity");
    const made = make(root, "unity", { name });
    assert.equal(made.written[1], `Game/Assets/Scripts/${wanted}.cs`);
    assert.match(text(root, made.written[1]), new RegExp(`class ${wanted} :`));
  }
});

test("the Godot answer names a guide that every install has, and its example is valid", async () => {
  const root = project("godot");
  const [, title, file] = /"(.+)" in (\S+\.md)/.exec(make(root, "godot").error);
  const { managed } = JSON.parse(text(HARNESS, ".playdreams/template-manifest.json"));
  assert(
    managed.directories.some((d) => file.startsWith(d)),
    file,
  );
  const guide = text(HARNESS, file).split(`### ${title}`)[1];
  const example = /```json\r?\n([\s\S]+?)```/.exec(guide)[1];
  put(root, `${GAME}/${JSON.parse(example).id}/extension.json`, example);
  assert.equal((await check({ root })).verdict.status, "pass");
});

test("a huge extension.json is refused without being read", async () => {
  const root = project("web");
  put(root, `${GAME}/local-huge/extension.json`, `{"api":1,"x":"${"x".repeat(40_000)}"}`);
  const { rows } = await check({ root });
  assert.equal(rows[0].status, "fail");
  assert.match(rows[0].reason, /larger than 32 KiB/);
  assert.equal(rows[0].api, undefined, "the API number would mean a second, unlimited read");
});
