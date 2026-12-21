import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { classifyLines, indexChecks, insideDir, parseEntry } from "./auto-memory-index.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const rows = (s) => classifyLines(Buffer.from(s, "utf8"));

test("only the exact entry shape parses; every rejected target shape is unparsed", () => {
  assert.deepEqual(parseEntry("- [T](a.md) — hook"), { title: "T", target: "a.md" });
  const bad = [
    "sub/a.md",
    "sub\\a.md",
    "../a.md",
    "a..md",
    "a%20.md",
    "a.md?x",
    "a.md#h",
    "a(1).md",
    "a.txt",
  ];
  for (const t of bad) assert.equal(parseEntry(`- [T](${t}) — hook`), null, t);
  assert.equal(parseEntry("- [T](a.md) - hook"), null, "hyphen is not the em-dash separator");
  assert.equal(parseEntry("* [T](a.md) — hook"), null);
});

test("classification: leading heading, blanks, parsed, and later headings are unparsed", () => {
  const r = rows("# Index\n\n- [A](a.md) — x\n## Later\nfree text\n");
  assert.deepEqual(
    r.map((x) => x.kind),
    ["heading", "blank", "parsed", "unparsed", "unparsed"],
  );
});

test("bytes per line include the newline; BOM stays in line 1's bytes but not its body", () => {
  const r = classifyLines(Buffer.from("\uFEFF- [A](a.md) — é\r\n- [B](b.md) — x", "utf8"));
  assert.equal(r[0].kind, "parsed");
  assert.equal(r[0].body, "- [A](a.md) — é");
  assert.equal(r[0].bytes, Buffer.byteLength("\uFEFF- [A](a.md) — é\r\n", "utf8"));
  assert.equal(r[1].bytes, Buffer.byteLength("- [B](b.md) — x", "utf8"));
});

test("checks: over-budget, duplicate, same-target, missing — on parsed lines only", () => {
  const dir = makeTempDir("pd-ami-");
  writeFileSync(join(dir, "a.md"), "a");
  const long = `- [L](a.md) — ${"é".repeat(60)}`; // 2 bytes per é
  const text = `- [A](a.md) — x\n- [A](a.md) — x\n- [A2](a.md) — y\n- [M](m.md) — z\n${long}\nfree\nfree\n`;
  const r = rows(text);
  const c = indexChecks(r, dir, { maxLineBytes: 120 });
  assert.equal(c.exactDuplicate, 1);
  assert.equal(c.sameTarget, 2, "A2 and L both name a.md again");
  assert.equal(c.missing, 1);
  assert.equal(c.overBudget, 1);
  assert.equal(c.unparsed, 2, "the duplicate free lines are unparsed, not duplicates");
  assert.equal(r[1].flag, "exact-duplicate");
  assert.ok(c.coverage < 1);
});

test("byte budget boundary: 120 bytes passes, 121 fails", () => {
  const dir = makeTempDir("pd-ami-b-");
  const at = (n) => `- [A](a.md) — ${"x".repeat(n - Buffer.byteLength("- [A](a.md) — \n"))}\n`;
  assert.equal(indexChecks(rows(at(120)), dir, { maxLineBytes: 120 }).overBudget, 0);
  assert.equal(indexChecks(rows(at(121)), dir, { maxLineBytes: 120 }).overBudget, 1);
});

test("a symlinked target is unverifiable", (t) => {
  const dir = makeTempDir("pd-ami-l-");
  const outside = makeTempDir("pd-ami-o-");
  writeFileSync(join(outside, "x.md"), "x");
  try {
    symlinkSync(join(outside, "x.md"), join(dir, "s.md"));
  } catch {
    t.skip("creating a file symlink needs privilege on this machine");
    return;
  }
  assert.equal(indexChecks(rows("- [S](s.md) — x\n"), dir, {}).unverifiable, 1);
});

test("coverage counts parsed, blank and the leading heading as understood", () => {
  const dir = makeTempDir("pd-ami-c-");
  mkdirSync(dir, { recursive: true });
  assert.equal(indexChecks(rows("# I\n\n- [A](a.md) — x\n"), dir, {}).coverage, 1);
});

test("insideDir: the dir itself and siblings are not inside", () => {
  assert.equal(insideDir(join("r", "d", "f.md"), join("r", "d")), true);
  assert.equal(insideDir(join("r", "d"), join("r", "d")), false);
  assert.equal(insideDir(join("r", "e", "f.md"), join("r", "d")), false);
});

test("insideDir: a `..name` child is inside; `..` itself is not", () => {
  assert.equal(insideDir(join("r", "d", "..f.md"), join("r", "d")), true);
  assert.equal(insideDir(join("r", "d", "..x", "f.md"), join("r", "d")), true);
  assert.equal(insideDir(join("r", "f.md"), join("r", "d")), false);
});
