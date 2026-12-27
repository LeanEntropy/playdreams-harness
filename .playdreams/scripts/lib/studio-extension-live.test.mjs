import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CLOAK } from "../../studio-plugins/characters/tests/extension-fixtures.mjs";
import {
  changedValues,
  defaults,
  judgeStage,
  liveUnity,
  liveWeb,
  openBrowser,
} from "./studio-extension-live.mjs";
import { project } from "./studio-extension-testkit.mjs";

const FIELDS = [
  { key: "wet", type: "range", label: "Wet", min: 0, max: 1, default: 0 },
  { key: "deep", type: "range", label: "Deep", min: 0, max: 1, default: 1 },
  { key: "on", type: "toggle", label: "On", default: false },
  { key: "tone", type: "colour", label: "Tone", default: "#ff2080" },
  { key: "kind", type: "choice", label: "Kind", options: ["a", "b"], default: "a" },
  { key: "one", type: "choice", label: "One", options: ["a"], default: "a" },
];

test("every field gets another allowed value; a choice of one has none", () => {
  assert.deepEqual(changedValues(FIELDS), {
    wet: 1,
    deep: 0,
    on: true,
    tone: "#20ff80",
    kind: "b",
  });
});

test("the pictures decide: no change fails, a reset that differs fails, a dead field is a note", async () => {
  const card = { fields: FIELDS.slice(0, 3) };
  const judge = (picture, rows = []) =>
    judgeStage({
      card,
      draw: async (v) => Buffer.from(String(picture(v))),
      rows: async () => rows,
    });
  assert.match((await judge(() => 1)).reason, /does nothing/);
  let n = 0;
  assert.match((await judge(() => n++)).reason, /default values/);
  const good = await judge((v) => `${v.wet}${v.deep}`, [{ ok: false, text: "too dark" }]);
  assert.equal(good.status, "pass");
  assert.deepEqual(good.notes, [
    "its own check says: too dark",
    '"On" alone changes nothing you can see',
  ]);
  assert.deepEqual(defaults(card.fields), { wet: 0, deep: 1, on: false });
});

test("--live on unity without a published character is unverifiable and says why", async () => {
  const root = project("unity");
  const answer = await liveUnity({ root, card: { id: CLOAK.id, fields: CLOAK.fields } });
  assert.deepEqual(
    [answer.status, answer.reason],
    ["unverifiable", "there is no published character to draw"],
  );
});

test("--live on unity: the defaults must come back, so an effect that only moves by itself fails", async () => {
  const root = project("unity");
  mkdirSync(join(root, "art/characters/fox"), { recursive: true });
  const live = (picture) => {
    let n = 0;
    const drawPreview = async (_, { values }) => ({
      ok: true,
      png: Buffer.from(String(picture(values, n++))),
    });
    return liveUnity({ root, card: { id: CLOAK.id, fields: CLOAK.fields }, deps: { drawPreview } });
  };
  assert.equal((await live((v) => JSON.stringify(v))).status, "pass");
  const moving = await live((_, n) => n);
  assert.deepEqual([moving.status, /default values/.test(moving.reason)], ["fail", true]);
  assert.match((await live(() => 1)).reason, /is the same/);
});

test("--live on web leaves no browser behind when connecting or serving fails", async () => {
  let killed = 0;
  const chromium = {
    launchServer: async () => ({ wsEndpoint: () => "ws://x", kill: async () => killed++ }),
    connect: async () => {
      throw new Error("no connection");
    },
  };
  await assert.rejects(
    openBrowser("x", () => ({ chromium })),
    /no connection/,
  );
  assert.equal(killed, 3, "one for each browser that was tried");
  const ended = [];
  const answer = await liveWeb({
    root: ".",
    card: { fields: [] },
    deps: {
      home: ".",
      viewerProblem: async () => null,
      openBrowser: async () => ({
        browser: { close: async () => ended.push("close") },
        kill: async () => ended.push("kill"),
      }),
      serve: async () => {
        throw new Error("no port");
      },
    },
  });
  assert.deepEqual([answer.status, ended], ["unverifiable", ["close", "kill"]]);
});
