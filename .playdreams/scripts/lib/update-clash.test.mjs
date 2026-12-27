import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent } from "../install-into.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { moveClash } from "./update-clash.mjs";

const F = ".playdreams/scripts/contact-sheet.mjs";
const HARNESS = ".playdreams/scripts/uses-it.mjs";
function project(extra = {}) {
  const dir = makeTempDir("clash-");
  const all = { [F]: "mine\n", [HARNESS]: 'import "./contact-sheet.mjs";\n', ...extra };
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(dirname(join(dir, rel)), { recursive: true });
    fs.writeFileSync(join(dir, rel), text);
  }
  const stock = { [HARNESS]: [hashContent(all[HARNESS])] };
  return { dir, files: Object.keys(all), stock };
}

test("a script nothing in the project names moves aside", () => {
  const p = project();
  assert.equal(moveClash({ ...p, file: F }), ".playdreams/scripts/contact-sheet.project.mjs");
  assert.equal(fs.readFileSync(join(p.dir, F.replace(".mjs", ".project.mjs")), "utf8"), "mine\n");
});

test("one that the project names, or a file of another kind, is the user's decision", () => {
  const named = project({
    "package.json": '{"scripts":{"s":"node .playdreams/scripts/contact-sheet.mjs"}}',
  });
  assert.equal(moveClash({ ...named, file: F }), null);
  const game = project({ "Game/shot.gd": "x" });
  assert.equal(moveClash({ ...game, file: "Game/shot.gd" }), null);
});
