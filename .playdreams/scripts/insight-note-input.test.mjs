import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { splitNote, withNoteInput } from "./insight-note-input.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const noStdin = () => {
  throw new Error("stdin must not be read");
};

test("a note file holding $12.50 survives verbatim", () => {
  const dir = makeTempDir("insight-note-");
  const file = nodePath.join(dir, "note.txt");
  writeFileSync(file, "GenAI art cost $12.50 for 300 images ($0.04/image)\n");
  const out = withNoteInput(["friction", "--note-file", file, "minor"], { readStdin: noStdin });
  assert.deepEqual(out, [
    "friction",
    "GenAI art cost $12.50 for 300 images ($0.04/image)",
    "",
    "minor",
  ]);
});

test("a line of --- splits observation and suggestion (CRLF too)", () => {
  assert.deepEqual(splitNote("obs line 1\r\nobs line 2\r\n---\r\nsuggest $5\r\n"), [
    "obs line 1\nobs line 2",
    "suggest $5",
  ]);
});

test("--stdin reads the note from stdin", () => {
  const out = withNoteInput(["friction", "--stdin"], {
    readFile: () => assert.fail("no file read"),
    readStdin: () => "the gate cost $3\n---\nmake it an offer",
  });
  assert.deepEqual(out, ["friction", "the gate cost $3", "make it an offer"]);
});

test("an empty note file is an error", () => {
  const dir = makeTempDir("insight-note-empty-");
  const file = nodePath.join(dir, "empty.txt");
  writeFileSync(file, "  \n");
  assert.throws(() => withNoteInput(["gotcha", "--note-file", file]), /note text is empty/);
});

test("flag misuse is refused; no flag leaves argv unchanged", () => {
  assert.throws(() => withNoteInput(["gotcha", "--note-file"]), /requires a path/);
  assert.throws(
    () =>
      withNoteInput(["gotcha", "--note-file", "x", "--stdin"], {
        readFile: () => "a",
        readStdin: () => "b",
      }),
    /not both/,
  );
  assert.deepEqual(withNoteInput(["gotcha", "obs", "sug"]), ["gotcha", "obs", "sug"]);
});

// String.prototype.trim treats U+FEFF as whitespace, so splitNote already drops a leading BOM.
test("a UTF-8 BOM at the start of a note file is stripped", () => {
  const out = withNoteInput(["friction", "--note-file", "n.txt"], {
    readFile: () => "\uFEFFobservation\n---\nsuggestion\n",
    readStdin: noStdin,
  });
  assert.deepEqual(out, ["friction", "observation", "suggestion"]);
});
