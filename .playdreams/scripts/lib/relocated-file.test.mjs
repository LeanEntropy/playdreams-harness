// THE DESIGN-LOG MOVE SAYS WHAT CHANGED. var/state/ is gitignored, var/civi/ is not: a move between
// them changes whether the file is committed, and project files that still name the old path may be
// blocked by layout checks. relocationNotice names the tracked home and every stale reference.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DESIGN_LOG, RELOCATED_FILES } from "../paths.mjs";
import { migrateRelocated, relocationNotice } from "./relocated-file.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const OLD = RELOCATED_FILES[DESIGN_LOG];
const NOTE = `note: ${DESIGN_LOG} is TRACKED (not gitignored) — commit it`;
const HEAD = "update these references — layout checks may block the old path";
const SCRIPT = join(import.meta.dirname, "..", "migrate-layout.mjs");

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function repo({ git = true, refs = {} } = {}) {
  const root = makeTempDir("relocated-notice-");
  put(root, OLD, "# Design Log\n\n## 1. D-0001 Seed\n\n> one\n");
  for (const [rel, text] of Object.entries(refs)) put(root, rel, text);
  if (git) {
    const g = (...a) => execFileSync("git", a, { windowsHide: true, cwd: root, stdio: "ignore" });
    g("init", "-b", "main");
    g("config", "user.name", "Test");
    g("config", "user.email", "test@example.com");
    put(root, "untracked-later.md", "");
    g("add", "--", ...Object.keys(refs), "untracked-later.md");
    g("commit", "-m", "init");
    put(root, "untracked.md", `see ${OLD}\n`); // not tracked: never listed
  }
  return root;
}

test("the move names the tracked home and lists every tracked stale reference", () => {
  const root = repo({
    refs: { "CLAUDE.md": `log: ${OLD}\n`, "docs/notes.md": `read ${OLD}\n`, "a.md": "clean\n" },
  });
  assert.equal(migrateRelocated(root, DESIGN_LOG), OLD, "return value unchanged");
  const n = relocationNotice(root, DESIGN_LOG);
  assert.equal(n.note, NOTE);
  assert.deepEqual(n.staleRefs, ["CLAUDE.md", "docs/notes.md"]);
  assert.deepEqual(n.lines, [NOTE, HEAD, "  CLAUDE.md", "  docs/notes.md"]);
});

test("no stale references: the note alone, no list", () => {
  const root = repo({ refs: { "a.md": "clean\n" } });
  migrateRelocated(root, DESIGN_LOG);
  const n = relocationNotice(root, DESIGN_LOG);
  assert.deepEqual(n.staleRefs, []);
  assert.deepEqual(n.lines, [NOTE]);
});

test("not a git repo: the note still prints, the reference scan is skipped silently", () => {
  const root = repo({ git: false, refs: { "CLAUDE.md": `log: ${OLD}\n` } });
  migrateRelocated(root, DESIGN_LOG);
  assert.deepEqual(relocationNotice(root, DESIGN_LOG).lines, [NOTE]);
});

test("the moved file itself is never listed as a stale reference", () => {
  const root = repo({ refs: { "a.md": "clean\n" } });
  migrateRelocated(root, DESIGN_LOG);
  put(root, DESIGN_LOG, `moved from ${OLD}\n`);
  execFileSync("git", ["add", "--", DESIGN_LOG], { windowsHide: true, cwd: root, stdio: "ignore" });
  assert.deepEqual(relocationNotice(root, DESIGN_LOG).staleRefs, []);
});

test("migrate-layout --apply prints the note and the stale references", () => {
  const root = repo({ refs: { "CLAUDE.md": `log: ${OLD}\n` } });
  const out = execFileSync("node", [SCRIPT, root, "--apply"], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.ok(out.includes(NOTE), out);
  assert.ok(out.includes(HEAD), out);
  assert.match(out, /^\[migrate\] {3}CLAUDE\.md$/m);
});
