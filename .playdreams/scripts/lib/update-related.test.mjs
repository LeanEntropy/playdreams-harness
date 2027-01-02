import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { groupItems, questionItems, questionLines } from "./update-questions.mjs";
import { addedNames, relatedItems } from "./update-related.mjs";

const at = (n) => `.playdreams/scripts/${n}.mjs`;
const put = (root, rel, text) => {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), text);
};

// policy: the conflict. gate imports it, helper is imported by it, notes shares a name the project added,
// other has changes of its own that belong to nothing, stock is an untouched importer.
function setup() {
  const [dir, stage] = [makeTempDir("related-"), makeTempDir("related-stage-")];
  const base = 'import { help } from "./helper.mjs";\nexport const policy = () => help(1);\n';
  put(dir, at("policy"), base.replace("help(1)", "help(1, onlyThisStore)"));
  put(dir, `${at("policy")}.harness-new`, base.replace("help(1)", "help(2)"));
  const files = {
    gate: ['import { policy } from "./policy.mjs";\nexport const gate = policy;\n', "// mine\n"],
    helper: ["export const help = (n) => n;\n", "// mine\n"],
    notes: ["export const notes = 1;\n", "export const onlyThisStore = 1;\n"],
    other: ["export const other = 1;\n", "const lines = 1; // onlyThisStore\n"],
    stock: ['import "./policy.mjs";\n', ""],
  };
  for (const [n, [text, mine]] of Object.entries(files)) {
    put(stage, at(n), text);
    put(dir, at(n), text + mine);
  }
  const entry = { file: at("policy"), sidecar: `${at("policy")}.harness-new`, baseText: base };
  const conflicts = questionItems({ dir, entries: [entry] });
  const managed = [...Object.keys(files), "policy"].map(at);
  return { dir, stage, conflicts, managed };
}

test("own changes that import the conflict, are imported by it or share a new name belong to it", () => {
  const s = setup();
  const { items, links } = relatedItems(s);
  assert.deepEqual(
    items.map((i) => i.file),
    ["gate", "helper", "notes"].map(at),
  );
  const groups = groupItems([...s.conflicts, ...items], { dir: s.dir, links });
  assert.equal(groups.length, 1, "one question");
  const text = questionLines(groups.map((g, k) => ({ n: k + 1, items: g }))).join("\n");
  assert.match(text, /gate\.mjs: .*it uses policy\.mjs/);
  assert.match(text, /notes\.mjs: .*onlyThisStore/);
  assert.match(text, /new: the new version of every file/);
  assert.doesNotMatch(text, /other\.mjs|stock\.mjs/);
});

test("without a conflict nothing is related", () => {
  assert.deepEqual(relatedItems({ ...setup(), conflicts: [] }).items, []);
});

test("names in comments and texts, plain words and known names don't count", () => {
  const ours = 'const aName = 1; // bName\nconst s = "cName"; const lines = dName;\n';
  assert.deepEqual([...addedNames(ours, "dName")], ["aName"]);
});
