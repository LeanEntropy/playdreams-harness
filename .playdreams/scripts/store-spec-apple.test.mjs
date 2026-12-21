import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateChecklist, loadSpec, summarize } from "./store-spec.mjs";
import { APP_LEVEL_FILES, appleListingItems, keywordProblems } from "./store-spec-apple.mjs";

test("space after a comma fails", () => {
  const r = keywordProblems("tile, puzzle");
  assert.ok(r.fails.length > 0);
  assert.match(r.fails.join(" "), /whitespace/);
});

test("whitespace at either end of the field fails", () => {
  assert.ok(keywordProblems(" tile,puzzle").fails.length > 0);
  assert.ok(keywordProblems("tile,puzzle ").fails.length > 0);
});

test("a phrase with an inner space passes", () => {
  assert.deepEqual(keywordProblems("brain training,tile").fails, []);
});

test("an empty term fails", () => {
  assert.match(keywordProblems("tile,,puzzle").fails.join(" "), /empty/);
  assert.match(keywordProblems("tile,").fails.join(" "), /empty/);
});

test("duplicate keyword fails", () => {
  assert.match(keywordProblems("tile,Tile").fails.join(" "), /duplicate/);
});

test("keyword overlapping the name fails", () => {
  const r = keywordProblems("tile,puzzle", { name: "Cozy Tiles" });
  assert.match(r.fails.join(" "), /tile/);
  assert.deepEqual(keywordProblems("puzzle", { name: "Cozy Tiles" }).fails, []);
});

test("keyword overlapping the subtitle fails", () => {
  assert.ok(keywordProblems("relax,puzzle", { subtitle: "Relaxing puzzles" }).fails.length > 0);
});

test("plural keyword warns, does not fail", () => {
  const r = keywordProblems("tiles,puzzle");
  assert.deepEqual(r.fails, []);
  assert.match(r.warns.join(" "), /tiles/);
  // `ss` endings and short words are not plurals.
  assert.deepEqual(keywordProblems("chess,bus").warns, []);
});

test("charsLeft is 100 minus length", () => {
  assert.equal(keywordProblems("tile,puzzle").charsLeft, 89);
  assert.equal(keywordProblems("tile,puzzle\n").charsLeft, 89, "a trailing newline is not a char");
});

const fields = (loc, { name, subtitle, keywords }) => ({
  name: { locales: { [loc]: { text: name } } },
  ...(subtitle ? { subtitle: { locales: { [loc]: { text: subtitle } } } } : {}),
  keywords: { locales: { [loc]: { text: keywords } } },
});

test("missing review_information/notes.txt fails appLevel", () => {
  const appLevel = APP_LEVEL_FILES.filter((f) => f !== "review_information/notes.txt");
  const items = appleListingItems({ present: { appLevel } });
  const item = items.find((i) => i.key === "appLevel");
  assert.equal(item.status, "fail");
  assert.equal(item.required, true);
  assert.match(item.detail, /review_information\/notes\.txt/);
  assert.ok(summarize(items).blocked.includes("appLevel"));
  const all = appleListingItems({ present: { appLevel: APP_LEVEL_FILES } });
  assert.equal(all.find((i) => i.key === "appLevel").status, "ok");
});

test("app-level files are the seven deliver reads from the metadata root", () => {
  assert.deepEqual(APP_LEVEL_FILES, [
    "copyright.txt",
    "primary_category.txt",
    "review_information/email_address.txt",
    "review_information/first_name.txt",
    "review_information/last_name.txt",
    "review_information/phone_number.txt",
    "review_information/notes.txt",
  ]);
});

test("keyword item names the locale, and a plural only warns", () => {
  const present = {
    fields: fields("en-US", { name: "Cozy Tiles", keywords: "tile,puzzles" }),
    appLevel: APP_LEVEL_FILES,
  };
  const kw = appleListingItems({ present }).find((i) => i.key === "keywords");
  assert.equal(kw.status, "fail");
  assert.match(kw.detail, /en-US/);
  const warnOnly = appleListingItems({
    present: { fields: fields("en-US", { name: "Cozy", keywords: "puzzles" }) },
  }).find((i) => i.key === "keywords");
  assert.equal(warnOnly.status, "warn");
  assert.match(warnOnly.detail, /chars left/);
});

test("evaluateChecklist appends the Apple listing items for apple only", () => {
  const apple = evaluateChecklist({ spec: loadSpec("apple"), flow: "update", present: {} });
  assert.ok(apple.items.some((i) => i.key === "appLevel" && i.status === "fail"));
  assert.ok(apple.summary.blocked.includes("appLevel"));
  const play = evaluateChecklist({ spec: loadSpec("play"), flow: "update", present: {} });
  assert.ok(!play.items.some((i) => i.key === "appLevel"));
});
