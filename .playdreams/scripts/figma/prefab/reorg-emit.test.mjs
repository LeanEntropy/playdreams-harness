import assert from "node:assert/strict";
import { test } from "node:test";
import { emitReorgChunks, emitReorgJs } from "./reorg-emit.mjs";

const COMPS = [
  { name: "Button01_l_BtnText_Blue", category: "button", w: 370, h: 160 },
  { name: "Button01_l_BtnText_Red", category: "button", w: 370, h: 160 },
  { name: "Popup01_Basic_White", category: "popup", w: 700, h: 900 },
];

test("emitReorgJs: moves by name, native sections, headers, never recreates", () => {
  const js = emitReorgJs(
    "GUI Pro — SuperCasual",
    [{ n: "Button01_l_BtnText_Blue", x: 0, y: 140, s: "Buttons" }],
    [{ name: "Buttons", x: 0, y: 0, w: 2000, h: 800 }],
    [{ t: "Button01", x: 0, y: 60, size: 40 }],
  );
  assert.match(js, /await figma\.setCurrentPageAsync\(page\)/);
  assert.doesNotMatch(js, /figma\.currentPage =/);
  assert.match(js, /figma\.createSection\(\)/);
  assert.match(js, /compByName\[p\.n\]/); // find existing component BY NAME
  assert.match(js, /sec\.appendChild\(comp\)/); // adopt, keep absolute coords
  assert.match(js, /return \{ moved, missing, sections/);
  assert.doesNotMatch(js, /createComponent/); // never recreates
  assert.doesNotMatch(js, /upload/i); // no image uploads
});

test("emitReorgChunks: chunk 0 carries sections+headers; all under 45000; deterministic", () => {
  const chunks = emitReorgChunks(COMPS, { page: "GUI Pro — SuperCasual" });
  assert.ok(chunks.length >= 1);
  assert.match(chunks[0].js, /"Buttons"/); // section names present in chunk 0
  assert.match(chunks[0].js, /§|Button01/); // group header present in chunk 0
  for (const c of chunks) assert.ok(c.js.length < 45000, `chunk ${c.js.length} >= 45000`);
  assert.equal(JSON.stringify(emitReorgChunks(COMPS)), JSON.stringify(emitReorgChunks(COMPS)));
});

test("emitReorgChunks: large set splits, every script < 45000, no component lost", () => {
  const many = [];
  for (let i = 0; i < 300; i++)
    many.push({ name: `Button01_l_BtnText_C${i}`, category: "button", w: 370, h: 160 });
  for (let i = 0; i < 60; i++)
    many.push({ name: `Popup0${i % 9}_Basic_C${i}`, category: "popup", w: 700, h: 900 });
  const chunks = emitReorgChunks(many, { page: "P", maxChars: 8000 }); // tight cap forces many chunks
  assert.ok(chunks.length >= 2);
  for (const c of chunks) assert.ok(c.js.length < 45000, `chunk ${c.js.length} >= 45000`);
  const all = chunks.flatMap((c) => c.names);
  assert.equal(all.length, many.length);
  assert.equal(new Set(all).size, many.length);
  // only chunk 0 creates sections/headers
  assert.match(chunks[0].js, /createSection/);
  for (let i = 1; i < chunks.length; i++) assert.match(chunks[i].js, /const SECTIONS = \[\]/);
});
