import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { STATUS_LINE_MAX } from "../memory-status.mjs";
import {
  autoMemoryLimits,
  autoMemoryStatus,
  countLines,
  formatStatusLine,
  measureIndex,
} from "./auto-memory.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function store(content) {
  const dir = makeTempDir("pd-am-store-");
  if (content !== undefined) writeFileSync(join(dir, "MEMORY.md"), content);
  return dir;
}
function status(dir, root = makeTempDir("pd-am-root-")) {
  return autoMemoryStatus({ root, homedir: root, env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir } });
}

test("countLines: a trailing newline does not add a line", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\nb"), 2);
});

test("measureIndex counts raw UTF-8 bytes — BOM, CRLF and multi-byte included", () => {
  const buf = Buffer.from("\uFEFF- é\r\n- b\r\n", "utf8");
  assert.deepEqual(measureIndex(buf), { bytes: 14, lines: 2 });
});

test("bytes: silent below warnAt, warns at 80%, NOT loaded at the limit", () => {
  assert.equal(status(store("x".repeat(19999))).line, null);
  const warn = status(store("x".repeat(20000))).line;
  assert.match(warn, /^\[auto-memory\] confirmed index 20\.0KB\/25KB, 1\/200 lines \(80%\)/);
  assert.match(warn, /newest entries stop loading past the limit/);
  assert.match(warn, /run: node \.playdreams\/scripts\/auto-memory\.mjs --audit/);
  assert.match(status(store("x".repeat(25000))).line, /entries near the end are NOT loaded/);
});

test("lines: silent at 159, warns at 160, NOT loaded at 200", () => {
  assert.equal(status(store("x\n".repeat(159))).line, null);
  assert.match(status(store("x\n".repeat(160))).line, /160\/200 lines \(80%\)/);
  assert.match(status(store("x\n".repeat(200))).line, /NOT loaded/);
});

test("the line names the state label, never the directory", () => {
  const dir = store("x".repeat(21000));
  const s = status(dir);
  assert.ok(!s.line.includes(dir));
  assert.equal(s.pct, 84);
});

test("no index or an empty index prints nothing", () => {
  assert.equal(status(store()).line, null);
  assert.equal(status(store("")).line, null);
});

test("PLAYDREAMS_AUTO_MEMORY_DIR set but unusable: one path-free unverifiable line with the fix", () => {
  const root = makeTempDir("pd-am-bad-");
  const file = join(root, "a-file");
  writeFileSync(file, "x");
  for (const v of ["relative/mem", join(root, "nope"), file]) {
    const s = autoMemoryStatus({ root, homedir: root, env: { PLAYDREAMS_AUTO_MEMORY_DIR: v } });
    assert.match(s.line, /^\[auto-memory\] unverifiable — PLAYDREAMS_AUTO_MEMORY_DIR is set but /);
    assert.match(s.line, /auto-memory\.mjs --where/);
    assert.ok(!s.line.includes(root) && !s.line.includes(v), "no path in the line");
    assert.ok(s.line.length <= 300);
  }
  mkdirSync(join(root, ".claude"), { recursive: true });
  const malformed = { env: { PLAYDREAMS_AUTO_MEMORY_DIR: { dir: "x" } } };
  writeFileSync(join(root, ".claude", "settings.local.json"), JSON.stringify(malformed));
  const m = autoMemoryStatus({ root, homedir: root, env: {} });
  assert.match(m.line, /set but not a string/);
});

test("unset, disabled, and resolved-but-empty stores stay silent", () => {
  const root = makeTempDir("pd-am-quiet-");
  assert.equal(autoMemoryStatus({ root, homedir: root, env: {} }).line, null);
  const env = {
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    PLAYDREAMS_AUTO_MEMORY_DIR: join(root, "nope"),
  };
  assert.equal(autoMemoryStatus({ root, homedir: root, env }).line, null);
  assert.equal(status(store("")).line, null);
});

test("limits: config overrides valid numbers only", () => {
  const root = makeTempDir("pd-am-cfg-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const cfg = {
    memory: { autoMemory: { maxBytes: 1000, warnAt: 0.5, maxLines: -3, maxLineBytes: "x" } },
  };
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(cfg));
  const l = autoMemoryLimits(root);
  assert.deepEqual(l, { maxBytes: 1000, maxLines: 200, warnAt: 0.5, maxLineBytes: 120 });
  assert.match(status(store("x".repeat(500)), root).line, /\(50%\)/);
});

test("limits: warnAt above 1 falls back to the default", () => {
  const root = makeTempDir("pd-am-cfg2-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), '{"memory":{"autoMemory":{"warnAt":2}}}');
  assert.equal(autoMemoryLimits(root).warnAt, 0.8);
});
test("below warnAt, an integrity problem still prints, with headroom", () => {
  const dir = store("- [A](a.md) — x\n- [A](a.md) — x\n");
  writeFileSync(join(dir, "a.md"), "a");
  const line = status(dir).line;
  assert.match(line, /; 1 duplicate/);
  assert.match(line, /headroom 20\.0KB\/158 lines/);
  assert.match(line, /the index has broken or duplicate entries/);
});

test("below warnAt, long lines alone print nothing (no nag for style)", () => {
  const dir = store(`- [A](a.md) — ${"x".repeat(300)}\n`);
  writeFileSync(join(dir, "a.md"), "a");
  assert.equal(status(dir).line, null);
});

test("over warnAt, long-line and missing counts join the one line", () => {
  const dir = store(`- [A](a.md) — ${"x".repeat(200)}\n`.repeat(100));
  const line = status(dir).line;
  assert.match(line, /; 100 >120B, 99 duplicate, 1 missing/);
  assert.equal(line.split("\n").length, 1);
});

test("the worst-case line stays within STATUS_LINE_MAX", () => {
  const limits = { maxBytes: 25000, maxLines: 200, warnAt: 0.8, maxLineBytes: 120 };
  const c = {
    overBudget: 999,
    exactDuplicate: 999,
    sameTarget: 999,
    missing: 999,
    unverifiable: 999,
    unparsed: 999,
  };
  const line = formatStatusLine(
    "candidate (settings)",
    { bytes: 9_999_999, lines: 99_999 },
    limits,
    c,
  );
  assert.ok(line.length <= STATUS_LINE_MAX, `${line.length} chars`);
});
