import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { DOCTRINE_REL, POINTER_DIR, parsePointers, pointerProblems } from "./doctrine-pointers.mjs";

const ROOT = HARNESS_ROOT;

/** An in-memory fs over { rel: text }. */
const memFs = (files) => ({
  readFileSync: (p) => {
    const rel = Object.keys(files).find((r) => join("/p", r) === p);
    if (rel === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return files[rel];
  },
});

const DOC = [
  "## On-demand doctrine",
  "",
  "- `_gotchas.md` — § Game directory · § Shared tree",
  "- `_memory-continuity.md` — § Session memory",
  "",
].join("\n");

test("parsePointers reads one entry per pointer line, sections split on ·", () => {
  assert.deepEqual(parsePointers(DOC), [
    { file: "_gotchas.md", sections: ["Game directory", "Shared tree"] },
    { file: "_memory-continuity.md", sections: ["Session memory"] },
  ]);
  assert.deepEqual(parsePointers("- a bullet that is not a pointer\n"), []);
});

test("pointerProblems: every file present with every named section -> none", () => {
  const fs = memFs({
    [DOCTRINE_REL]: DOC,
    [`${POINTER_DIR}/_gotchas.md`]: "# Gotchas\n\n## Game directory\n\nx\n\n## Shared tree\n",
    [`${POINTER_DIR}/_memory-continuity.md`]: "# M\n\n## Session memory\n",
  });
  assert.deepEqual(pointerProblems("/p", fs), []);
});

test("pointerProblems names a missing file", () => {
  const fs = memFs({
    [DOCTRINE_REL]: DOC,
    [`${POINTER_DIR}/_gotchas.md`]: "## Game directory\n## Shared tree\n",
  });
  assert.deepEqual(pointerProblems("/p", fs), [
    `${POINTER_DIR}/_memory-continuity.md: missing (the doctrine points to it)`,
  ]);
});

test("pointerProblems names a file that lacks a section the pointer names", () => {
  const fs = memFs({
    [DOCTRINE_REL]: DOC,
    [`${POINTER_DIR}/_gotchas.md`]:
      "## Game directory\n\nShared tree is mentioned, not a heading.\n",
    [`${POINTER_DIR}/_memory-continuity.md`]: "## Session memory\n",
  });
  assert.deepEqual(pointerProblems("/p", fs), [
    `${POINTER_DIR}/_gotchas.md: no "Shared tree" section (the doctrine points to it)`,
  ]);
});

test("a sidecar never stands in for the active file", () => {
  const fs = memFs({
    [DOCTRINE_REL]: "- `_gotchas.md` — § Game directory\n",
    [`${POINTER_DIR}/_gotchas.md.harness-new`]: "## Game directory\n",
  });
  assert.equal(pointerProblems("/p", fs).length, 1);
});

test("no doctrine, or a full doctrine with no pointer lines -> none", () => {
  assert.deepEqual(pointerProblems("/p", memFs({})), []);
  assert.deepEqual(pointerProblems("/p", memFs({ [DOCTRINE_REL]: "# Doctrine\n" })), []);
});

test("this repo's doctrine names at least one pointer and every pointer resolves", () => {
  const text = nodeFs.readFileSync(join(ROOT, DOCTRINE_REL), "utf8");
  assert.ok(parsePointers(text).length >= 4, "the On-demand doctrine section lost its pointers");
  assert.deepEqual(pointerProblems(ROOT), []);
});
