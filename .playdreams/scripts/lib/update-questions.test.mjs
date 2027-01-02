import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent } from "../install-into.mjs";
import { readBaseRecord, writeBaseRecord } from "./install-base.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import {
  answersByFile,
  applyAnswer,
  draftProblem,
  groupItems,
  parseAnswers,
  QUESTIONS_DIR,
  questionItems,
  questionLines,
  saveQuestions,
} from "./update-questions.mjs";

const put = (root, rel, text) => {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), text);
};
const read = (root, rel) => fs.readFileSync(join(root, rel), "utf8");
const A = ".playdreams/scripts/a.mjs";
const B = ".playdreams/scripts/b.mjs";
const C = ".playdreams/scripts/c.mjs";

// a: both sides changed the same line. b: an old release file, held because it imports a. c: alone.
function setup() {
  const dir = makeTempDir("questions-");
  const oldB = 'import { a } from "./a.mjs";\n';
  put(dir, A, "export const a = 2;\n");
  put(dir, `${A}.harness-new`, "export const a = 3;\n");
  put(dir, B, oldB);
  put(dir, `${B}.harness-new`, `${oldB}export const more = a;\n`);
  put(dir, C, "export const c = 2;\n");
  put(dir, `${C}.harness-new`, "export const c = 3;\n");
  const files = { [A]: hashContent("export const a = 1;\n"), [B]: hashContent(oldB) };
  writeBaseRecord(dir, {
    version: "1",
    commit: null,
    files,
    blobs: new Map(),
    pending: { [B]: "x" },
  });
  const entries = [A, B, C].map((file) => ({
    file,
    sidecar: `${file}.harness-new`,
    evidence: "conflict",
    baseText: { [A]: "export const a = 1;\n", [B]: oldB, [C]: "export const c = 1;\n" }[file],
  }));
  const items = questionItems({ dir, entries, stock: { [B]: [hashContent(oldB)] } });
  return { dir, items, groups: groupItems(items, { dir }) };
}

test("files that import each other are one question; the user sees what each side did", () => {
  const { dir, items, groups } = setup();
  assert.deepEqual(
    groups.map((g) => g.map((i) => i.file)),
    [[A, B], [C]],
  );
  assert.deepEqual(
    items.map((i) => [i.held, i.places]),
    [
      [false, 1],
      [true, 0],
      [false, 1],
    ],
  );
  const root = makeTempDir("questions-root-");
  const text = questionLines(saveQuestions(root, dir, groups)).join("\n");
  assert.match(text, /2 question\(s\)/);
  assert.match(text, /changed the same 1 place/);
  assert.match(text, /--answers 1=mine/);
  assert.equal(read(root, `${QUESTIONS_DIR}/new-1.1-a.mjs`), "export const a = 3;\n");
  assert.match(read(root, `${QUESTIONS_DIR}/draft-2-c.mjs`), /<{7} yours/);
});

test("answers come back by file, with the draft the agent finished, and only for the same contents", () => {
  const { dir, groups } = setup();
  const root = makeTempDir("questions-root-");
  saveQuestions(root, dir, groups);
  put(root, `${QUESTIONS_DIR}/draft-2-c.mjs`, "export const c = 5;\n");
  const got = answersByFile(root, parseAnswers("1=new, 2=draft"));
  assert.equal(got.get(A).choice, "new");
  assert.equal(got.get(C).draft, "export const c = 5;\n");
  assert.equal(got.get(C).id, groups[1][0].id);
  assert.throws(() => parseAnswers("1=yes"), /1=mine/);
});

test("mine, new and draft land in the copy, and the next update knows them", () => {
  const { dir, items } = setup();
  const [a, b, c] = items;
  applyAnswer(dir, a, { choice: "mine" });
  applyAnswer(dir, b, { choice: "mine" });
  applyAnswer(dir, c, { choice: "draft", draft: "export const c = 5;\n" });
  assert.equal(read(dir, A), "export const a = 2;\n");
  assert.equal(read(dir, C), "export const c = 5;\n");
  assert.ok(![A, B, C].some((f) => fs.existsSync(join(dir, `${f}.harness-new`))));
  const rec = readBaseRecord(dir);
  assert.equal(rec.files[A], hashContent("export const a = 3;\n"), "settled at the new release");
  assert.equal(rec.files[C], hashContent("export const c = 3;\n"));
  assert.equal(
    rec.files[B],
    hashContent('import { a } from "./a.mjs";\n'),
    "tried again next time",
  );
  assert.equal(rec.pending, undefined);
});

test("an unfinished or broken draft is not used", () => {
  assert.match(draftProblem("a.mjs", "<<<<<<< yours\na\n=======\n", "."), /open places/);
  assert.ok(draftProblem("a.mjs", "export const = 1;\n", "."));
  assert.equal(draftProblem("a.mjs", "export const a = 1;\n", "."), null);
});
