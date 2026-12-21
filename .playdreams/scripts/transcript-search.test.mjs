// What "search our own past sessions" must be true of. Every test is hermetic: synthetic
// transcripts under a run-scoped temp dir, git injected as unavailable, and the store directory
// passed in — nothing here reads the real `~/.claude/projects`.

/** Claude Code's own dir-name rule, written independently of the module under test. */
//
// Redaction, recall, current-session exclusion, wrapper stripping and the tokenizer are in
// transcript-search-recall.test.mjs; the shared store fixtures in
// transcript-search.fixtures.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readTranscriptRows } from "./transcript-index.mjs";
import {
  build,
  dirNameFor,
  entry,
  jsonl,
  makeStore,
  rowsText,
} from "./transcript-search.fixtures.test.mjs";
import { searchIndex } from "./transcript-search.mjs";

// ── 1. scope ─────────────────────────────────────────────────────────────────────────────────
test("SCOPE: a colliding sanitized dir name never leaks another project's transcripts", async () => {
  // `<base>/a-b` and `<base>/a/b` sanitize to the SAME directory name, so both projects' files
  // land in one directory of the store. Only the events' own cwd can tell them apart.
  const base = makeTempDir("ph-ts-collide-");
  const mine = join(base, "a-b");
  const theirs = join(base, "a", "b");
  mkdirSync(mine, { recursive: true });
  mkdirSync(theirs, { recursive: true });
  assert.equal(dirNameFor(mine), dirNameFor(theirs), "the test premise: the names collide");

  const { store, write } = makeStore("ph-ts-collide-home-");
  write(mine, "ours", [entry(mine, "ours", "the hydraulic press mechanic is ours")]);
  write(theirs, "alien", [entry(theirs, "alien", "the hydraulic press mechanic is theirs")]);

  const { manifest } = await build(mine, store);
  const sessions = Object.values(manifest.files).map((f) => f.sessionId);
  assert.deepEqual(sessions, ["ours"]);
  assert.ok(!rowsText(mine).includes("is theirs"), "no row from the other project");
});

test("SCOPE: a worktree of this project IS indexed", async () => {
  const root = makeTempDir("ph-ts-wt-");
  const wt = join(root, ".worktrees", "feature-x");
  mkdirSync(wt, { recursive: true });
  const { store, write } = makeStore("ph-ts-wt-home-");
  write(root, "main-session", [entry(root, "main-session", "root session about tilemaps")]);
  write(wt, "wt-session", [entry(wt, "wt-session", "worktree session about parallax")]);

  const { manifest } = await build(root, store);
  const sessions = Object.values(manifest.files)
    .map((f) => f.sessionId)
    .sort();
  assert.deepEqual(sessions, ["main-session", "wt-session"]);
});

// ── 2. correct session, exact source ─────────────────────────────────────────────────────────
test("CORRECT-SESSION: a hit names the session and the sourcePath:line that produced it", async () => {
  const root = makeTempDir("ph-ts-src-");
  const { store, write } = makeStore("ph-ts-src-home-");
  const file = write(root, "s-alpha", [
    entry(root, "s-alpha", "warm up"),
    entry(root, "s-alpha", "the crash came from quantum_dither_pass", "assistant"),
    entry(root, "s-alpha", "cool down"),
  ]);
  await build(root, store);

  const { hits } = await searchIndex("quantum_dither_pass", { root });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].sessionId, "s-alpha");
  assert.equal(hits[0].role, "assistant");
  // Open the exact line the hit points at and confirm it really is that event.
  const line = readFileSync(file, "utf8").split("\n")[hits[0].line - 1];
  assert.match(JSON.parse(line).message.content[0].text, /quantum_dither_pass/);
  assert.equal(hits[0].source, `${hits[0].sourcePath}:${hits[0].line}`);
});

// ── 3. replacement tracking ──────────────────────────────────────────────────────────────────
test("REPLACEMENT: a shrunk transcript, a deleted one, and an untouched one", async () => {
  const root = makeTempDir("ph-ts-repl-");
  const { store, write } = makeStore("ph-ts-repl-home-");
  const a = write(root, "s-a", [
    entry(root, "s-a", "keep this line about anemometer_probe"),
    entry(root, "s-a", "and this line about barograph_probe"),
  ]);
  const b = write(root, "s-b", [entry(root, "s-b", "a second session about caliper_probe")]);
  await build(root, store);
  assert.ok(rowsText(root).includes("barograph_probe"));

  // Rewritten IN PLACE, smaller: the dropped content must not survive as a stale row.
  writeFileSync(a, jsonl([entry(root, "s-a", "keep this line about anemometer_probe")]));
  rmSync(b);

  const reads = [];
  const counting = (path, o) => {
    reads.push(path);
    return readTranscriptRows(path, o);
  };
  await build(root, store, { readRows: counting });

  const body = rowsText(root);
  assert.ok(!body.includes("barograph_probe"), "the shrunk file's dropped row is gone");
  assert.ok(!body.includes("caliper_probe"), "the deleted file's rows are gone");
  assert.ok(body.includes("anemometer_probe"), "the surviving row is kept");
  const survivor = await searchIndex("anemometer_probe", { root });
  assert.equal(survivor.hits[0].sessionId, "s-a");
  assert.deepEqual(reads, [a], "only the changed file was re-read");
});

test("REPLACEMENT: an unchanged corpus re-reads nothing at all", async () => {
  const root = makeTempDir("ph-ts-noop-");
  const { store, write } = makeStore("ph-ts-noop-home-");
  write(root, "s-x", [entry(root, "s-x", "nothing has changed here")]);
  await build(root, store);
  const reads = [];
  const { stats } = await build(root, store, {
    readRows: (p, o) => {
      reads.push(p);
      return readTranscriptRows(p, o);
    },
  });
  assert.deepEqual(reads, []);
  assert.equal(stats.reused, 1);
});
