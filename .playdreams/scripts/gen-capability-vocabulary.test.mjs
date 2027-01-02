// @policy-exempt: unit test of the vocabulary generator; it reads only its own temp fixture trees
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildVocabulary, runCli, VOCABULARY_PATH } from "./gen-capability-vocabulary.mjs";

const REPO = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../..");
const TMP = nodePath.join(REPO, ".tmp");
nodeFs.mkdirSync(TMP, { recursive: true });
const roots = [];
after(() => {
  for (const r of roots) nodeFs.rmSync(r, { recursive: true, force: true });
});

function fixture(files) {
  const root = nodeFs.mkdtempSync(nodePath.join(TMP, "c3-vocab-"));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const abs = nodePath.join(root, rel);
    nodeFs.mkdirSync(nodePath.dirname(abs), { recursive: true });
    nodeFs.writeFileSync(abs, text);
  }
  return root;
}

const DOCS = {
  ".playdreams/harness-doctrine.md": "Bake the atlas. `codeword` here.\n```\nfenceword\n```\n",
  ".playdreams/agent-extensions/_a.md":
    "bake ATLAS twice twice `codeword`\n~~~js\nfenceword\n~~~\n",
  ".playdreams/skills/s/SKILL.md":
    "Bake, atlas! twice. ``code `codeword` span``\n```\nfenceword\n```\n",
  ".playdreams/personas/p/P.md": "rarely here once\n",
  ".playdreams/contexts/c.md": "Rig-based rig\n",
  ".playdreams/engines/godot/agent-extensions/_e.md": "rig based don't\n",
  ".playdreams/engines/unity/U.md": "rig based don't\n",
  ".playdreams/agent-extensions/_b.md": "don't\n",
  ".playdreams/scripts/notes.md": "bake atlas twice rig\n",
  ".playdreams/agent-extensions/data.json": '{"rig": "bake twice"}\n',
};

describe("buildVocabulary", () => {
  it("keeps words in 3 or more docs, lower-cased and sorted", () => {
    const words = buildVocabulary(fixture(DOCS));
    assert.deepEqual(words, ["atlas", "bake", "based", "don", "rig", "t"]);
  });
  it("counts a word once per document, not per occurrence", () => {
    assert.ok(!buildVocabulary(fixture(DOCS)).includes("twice"));
  });
  it("excludes words inside code spans and fences", () => {
    const words = buildVocabulary(fixture(DOCS));
    for (const w of ["codeword", "fenceword", "code", "span", "js"])
      assert.ok(!words.includes(w), w);
  });
  it("reads only prose docs of the shipped doc trees and the doctrine", () => {
    const root = fixture({
      ".playdreams/scripts/a.md": "outside",
      ".playdreams/scripts/b.md": "outside",
      ".playdreams/var/c.md": "outside",
      ".playdreams/skills/x/node_modules/d.md": "outside",
    });
    assert.deepEqual(buildVocabulary(root), []);
  });
  it("is deterministic", () => {
    const root = fixture(DOCS);
    assert.deepEqual(buildVocabulary(root), buildVocabulary(root));
  });
});

describe("runCli", () => {
  const silent = () => {};
  it("writes the vocabulary file, one word per line", () => {
    const root = fixture(DOCS);
    assert.equal(runCli([], { root, log: silent }), 0);
    const text = nodeFs.readFileSync(nodePath.join(root, VOCABULARY_PATH), "utf8");
    assert.equal(text, "atlas\nbake\nbased\ndon\nrig\nt\n");
  });
  it("--check exits 0 when fresh and 1 when stale or missing", () => {
    const root = fixture(DOCS);
    assert.equal(runCli(["--check"], { root, log: silent }), 1);
    runCli([], { root, log: silent });
    assert.equal(runCli(["--check"], { root, log: silent }), 0);
    nodeFs.writeFileSync(nodePath.join(root, ".playdreams/personas/q.md"), "rarely\n");
    nodeFs.writeFileSync(nodePath.join(root, ".playdreams/contexts/d.md"), "rarely\n");
    assert.equal(runCli(["--check"], { root, log: silent }), 1);
  });
});
