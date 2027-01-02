// /art-studio: opens the Art Studio (Gallery), and this session answers its chat as Jen. It ships
// wherever /playdreams-keys does (every track).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const CMD = ".playdreams/commands/art-studio.md";
const body = read(CMD);

test("/art-studio opens the Gallery, then reads the chat in this session", () => {
  assert.match(body, /Call `studio_open` with no route/);
  assert.match(body, /studio\.mjs open --route gallery/);
  assert.doesNotMatch(body, /route: "keys"|--route keys/, "the Gallery, not the Keys page");
  assert.ok(body.indexOf("studio_open") < body.indexOf("chat_read"), "studio first, then the chat");
  assert.match(body, /\.agents\/skills\/jen\/role\.md/);
  assert.match(body, /Nothing wakes you/);
});

test("/art-studio reports in at most three lines and never prints a URL", () => {
  assert.match(body, /at most three short lines/);
  assert.match(body, /"The studio is open in your browser\."/);
  assert.match(body, /never print a URL/i);
});

test("/art-studio ships wherever /playdreams-keys does", () => {
  const manifest = JSON.parse(read(".playdreams/template-manifest.json"));
  assert.ok(manifest.managed.files.includes(CMD), "template-manifest managed.files");
  assert.ok(
    JSON.parse(read(".playdreams/engines/web/track.json")).commands.includes("art-studio.md"),
  );
});
