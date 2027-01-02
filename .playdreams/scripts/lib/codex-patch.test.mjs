// patches.json: what Codex's own patch tool made of 58 patches. events.json: the patches of session A.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NOT_THERE, patchFiles, readPatch } from "./codex-patch.mjs";

const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`../__fixtures__/codex-events/${name}`, import.meta.url), "utf8"),
  );
/** readPatch over made-up files: { name: text }. The names come back as they were given. */
function read(patch, files = {}, cwd = "/game") {
  const all = readPatch(Array.isArray(patch) ? patch.join("\n") : patch, {
    cwd,
    readFile: (p) => files[p.split("/").pop()] ?? null,
  });
  return all.map((e) => ({ ...e, path: e.path.split("/").pop() }));
}

test("the text after a patch is what Codex itself writes", () => {
  const { cases } = fixture("patches.json");
  assert.ok(cases.length > 50);
  for (const c of cases) {
    const files = c.before === null ? {} : { "a.txt": c.before };
    const result = { "a.txt": c.before, "b.txt": null };
    const entries = read(c.patch, files);
    for (const e of entries) result[e.path] = e.after;
    if (c.rejected) continue;
    assert.ok(!entries.some((e) => e.problem), c.name);
    assert.deepEqual(result, c.after, c.name);
  }
});

test("a patch that Codex refuses is a problem here too, or harmless: never another text", () => {
  const { cases } = fixture("patches.json");
  // Codex 0.179.0 is stricter with these two. Its own refusal comes first, no check is needed.
  const read_anyway = ["twoAt", "movePure"];
  for (const c of cases.filter((x) => x.rejected)) {
    const problem = read(c.patch, c.before === null ? {} : { "a.txt": c.before })[0].problem;
    assert.equal(!problem, read_anyway.includes(c.name), `${c.name}: ${problem}`);
  }
});

test("the patches Codex wrote in session A give the files it left behind", () => {
  const patches = fixture("events.json")
    .events.filter((e) => e.hook_event_name === "PreToolUse" && e.tool_name === "apply_patch")
    .map((e) => e.tool_input.command);
  const before = {
    "colors.txt": "red\ngreen\nyellow\n",
    "remove-me.txt": "x\n",
    "old-name.txt": "this file gets a new name\n",
  };
  const after = Object.fromEntries(
    patches.flatMap((p) => read(p, before)).map((e) => [e.path, e.after]),
  );
  assert.deepEqual(after, {
    "new.txt": "a new file\n",
    "colors.txt": "blue\ngreen\nyellow\n",
    "remove-me.txt": null,
    "old-name.txt": null,
    "new-name.txt": "this file gets a new name\n",
  });
});

test("the rename that Codex's tool rejected in session A keeps the whole text", () => {
  const [gone, moved] = read(
    ["*** Begin Patch", "*** Update File: a.txt", "*** Move to: b.txt", "*** End Patch"],
    { "a.txt": "one\r\ntwo" },
  );
  assert.deepEqual([gone.path, gone.kind, gone.after], ["a.txt", "delete", null]);
  assert.equal(moved.before, "one\r\ntwo", "a moved file is compared with itself");
  assert.equal(moved.after, "one\r\ntwo\r\n");
  assert.equal(moved.added, "");
});

test("several files and the same file twice: one entry per file, with every new line", () => {
  const entries = read(
    [
      "*** Begin Patch",
      "*** Update File: a.txt",
      "@@",
      "-one",
      "+1",
      "*** Add File: sub/c.txt",
      "+c",
      "*** Update File: /game/a.txt",
      "@@",
      " two",
      "+2b",
      "*** Delete File: d.txt",
      "*** End Patch",
    ],
    { "a.txt": "one\ntwo\n", "d.txt": "d\n" },
  );
  assert.deepEqual(
    entries.map(({ path, kind, after, added }) => [path, kind, after, added]),
    [
      ["a.txt", "change", "1\ntwo\n2b\n", "1\ntwo\n2b"],
      ["c.txt", "add", "c\n", "c"],
      ["d.txt", "delete", null, ""],
    ],
  );
});

test("a file that is not there, or cannot be read, is named with its problem", () => {
  const change = ["*** Update File: a.txt", "@@", "-x", "+y"];
  assert.equal(read(change)[0].problem, NOT_THERE);
  const locked = readPatch(change.join("\n"), {
    cwd: "/game",
    readFile: () => {
      throw Object.assign(new Error("no"), { code: "EACCES" });
    },
  });
  assert.match(locked[0].problem, /cannot be read \(EACCES\)/);
  assert.equal(locked[0].added, "y", "the new lines are known all the same");
});

test("the names of a patch: every kind of line, also with Windows line ends", () => {
  const text =
    "*** Begin Patch\r\n*** Add File: a b.txt\r\n+*** Add File: no\r\n*** Update File: c\r\n*** Move to: d\r\n*** End Patch";
  assert.deepEqual(patchFiles(text), [
    { path: "a b.txt", isNew: true },
    { path: "c", isNew: false },
    { path: "d", isNew: false },
  ]);
});

test("indented file lines count where Codex takes them, and never inside a changed file", () => {
  const names = (...lines) => patchFiles(lines.join("\n")).map((f) => f.path);
  assert.deepEqual(names("*** Begin Patch", "  *** Update File: a", "@@", "-x"), ["a"]);
  assert.deepEqual(names("*** Delete File: a", "\t*** Delete File: .env"), ["a", ".env"]);
  assert.deepEqual(names("*** Add File: a", "+x", " *** Update File: .env", "@@"), ["a", ".env"]);
  assert.deepEqual(names("*** Update File: a", "@@", " *** Delete File: .env", "+x"), ["a"]);
  assert.deepEqual(names("*** Update File: a", " *** Move to: .env", "+x"), ["a"]);
});
