// THE INDEX'S OWN CONTRACTS: what is in scope (per ROW, not per file), what path identity means
// on each platform, when a source file must be re-read, and what a reader sees when a build dies
// between its two renames. Search behaviour is in transcript-search*.test.mjs; the shared store
// fixtures in transcript-search.fixtures.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { matchProjectDirs } from "../hooks/transcript-locate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  caseFold,
  fileFingerprint,
  indexPaths,
  readTranscriptRows,
  resolveRows,
  withinRoots,
} from "./transcript-index.mjs";
import { build, entry, jsonl, makeStore, rowsText } from "./transcript-search.fixtures.test.mjs";
import { searchIndex } from "./transcript-search.mjs";

// ── scope is decided per ROW ──────────────────────────────────────────────────────────────────
test("SCOPE: a session that cd's into another project indexes only the part that was ours", async () => {
  // Only the FIRST non-empty cwd used to be checked, so everything after a `cd` kept being
  // indexed into OUR project — the other project's conversation, searchable from here.
  const base = makeTempDir("ph-ti-cd-");
  const mine = join(base, "mine");
  const theirs = join(base, "theirs");
  mkdirSync(mine, { recursive: true });
  mkdirSync(theirs, { recursive: true });
  const { store, write } = makeStore("ph-ti-cd-home-");
  write(mine, "s-cd", [
    entry(mine, "s-cd", "ours: the aileron_trim_curve needs rework"),
    entry(mine, "s-cd", "ours: and the second line about aileron_trim_curve", "assistant"),
    entry(theirs, "s-cd", "theirs: the borosilicate_lens_stack is off"),
    entry(theirs, "s-cd", "theirs: still in the other project", "assistant"),
  ]);
  await build(mine, store);

  const body = rowsText(mine);
  assert.ok(body.includes("aileron_trim_curve"), "our own rows must be indexed");
  assert.ok(!body.includes("borosilicate_lens_stack"), "rows written in another project leaked");
  assert.equal((await searchIndex("borosilicate_lens_stack", { root: mine })).hits.length, 0);
});

test("SCOPE: a session that cd's BACK into this project resumes indexing", async () => {
  const base = makeTempDir("ph-ti-back-");
  const mine = join(base, "mine");
  const theirs = join(base, "theirs");
  mkdirSync(mine, { recursive: true });
  mkdirSync(theirs, { recursive: true });
  const { store, write } = makeStore("ph-ti-back-home-");
  write(mine, "s-back", [
    entry(mine, "s-back", "before the detour: catenary_sag_model"),
    entry(theirs, "s-back", "during the detour: hydrostatic_bearing"),
    entry(mine, "s-back", "after the detour: pyrolytic_graphite_fin"),
  ]);
  await build(mine, store);
  const body = rowsText(mine);
  assert.ok(body.includes("catenary_sag_model") && body.includes("pyrolytic_graphite_fin"));
  assert.ok(!body.includes("hydrostatic_bearing"));
});

test("SCOPE: rows before the first cwd are resolved by it, not indexed blind", async () => {
  const base = makeTempDir("ph-ti-nocwd-");
  const theirs = join(base, "theirs");
  const mine = join(base, "mine");
  mkdirSync(mine, { recursive: true });
  mkdirSync(theirs, { recursive: true });
  const rows = [
    {
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "orphan_row_marker" }] },
    },
    entry(theirs, "s-orphan", "then it turns out to be another project"),
  ];
  const path = join(makeTempDir("ph-ti-nocwd-file-"), "s.jsonl");
  writeFileSync(path, jsonl(rows));
  const r = await readTranscriptRows(path, { roots: [mine] });
  assert.equal(r.skipped, true, "no row was ever in scope");
  assert.deepEqual(r.rows, []);
});

// ── path identity is a platform property ──────────────────────────────────────────────────────
test("CASE: paths fold on Windows and macOS, and are exact everywhere else", () => {
  assert.equal(caseFold("C:\\Projects\\Game", "win32"), "c:/projects/game");
  assert.equal(caseFold("/home/Game", "darwin"), "/home/game");
  assert.equal(caseFold("/home/Game", "linux"), "/home/Game");
  // `/home/Game` and `/home/game` are two different projects on Linux; folding them made one
  // project's transcripts eligible for the other's index.
  assert.equal(withinRoots("/home/game/src", ["/home/Game"], "linux"), false);
  assert.equal(withinRoots("/home/Game/src", ["/home/Game"], "linux"), true);
  assert.equal(withinRoots("/home/game/src", ["/home/Game"], "darwin"), true);
  assert.equal(withinRoots("C:\\Proj\\G\\sub", ["c:/proj/g"], "win32"), true);
});

// The store-DIRECTORY match is the same rule and had the same bug: it lower-cased both sides
// unconditionally, so on Linux another project's directory could be adopted as ours.
test("CASE: the ~/.claude/projects directory match folds only where the filesystem does", () => {
  const root = "/home/Game/src";
  const exact = "-home-Game-src";
  const folded = "-home-game-src";
  assert.deepEqual(matchProjectDirs([exact, folded], root, "linux"), [exact]);
  assert.deepEqual(
    matchProjectDirs([folded], root, "linux"),
    [],
    "a different case is a different project on a case-sensitive filesystem",
  );
  assert.deepEqual(matchProjectDirs([folded], root, "darwin"), [folded]);
  assert.deepEqual(matchProjectDirs([folded], root, "win32"), [folded]);
});

// ── staleness ─────────────────────────────────────────────────────────────────────────────────
test("REPLACEMENT: same size AND same mtime, different content, is still re-indexed", async () => {
  // Reuse was keyed on `mtimeMs + size` alone, so a transcript replaced in place with same-size
  // content — or restored with its mtime preserved — served its old rows forever.
  const root = makeTempDir("ph-ti-samestat-");
  const { store, write } = makeStore("ph-ti-samestat-home-");
  const file = write(root, "s-same", [entry(root, "s-same", "the old fact is anemone_valve_v1")]);
  await build(root, store);
  assert.ok(rowsText(root).includes("anemone_valve_v1"));

  const before = readFileSync(file, "utf8");
  const replaced = before.replace("anemone_valve_v1", "anemone_valve_v2");
  assert.equal(replaced.length, before.length, "test premise: the file is the same SIZE");
  writeFileSync(file, replaced);
  const stamp = new Date("2026-08-01T10:00:00.000Z");
  utimesSync(file, stamp, stamp);
  await build(root, store); // seed the manifest with that exact mtime
  writeFileSync(file, before);
  utimesSync(file, stamp, stamp);

  await build(root, store);
  const body = rowsText(root);
  assert.ok(body.includes("anemone_valve_v1"), "the replaced content must be re-read");
  assert.ok(!body.includes("anemone_valve_v2"), "the superseded row must be gone");
});

test("fileFingerprint changes with content and with size, at both ends of a file", () => {
  const dir = makeTempDir("ph-ti-fp-");
  const p = join(dir, "a.bin");
  const body = "x".repeat(20_000);
  writeFileSync(p, body);
  const base = fileFingerprint(p, body.length);
  writeFileSync(p, `y${body.slice(1)}`);
  assert.notEqual(fileFingerprint(p, body.length), base, "a changed HEAD must be seen");
  writeFileSync(p, `${body.slice(0, -1)}y`);
  assert.notEqual(fileFingerprint(p, body.length), base, "a changed TAIL must be seen");
  writeFileSync(p, body);
  assert.equal(fileFingerprint(p, body.length), base, "unchanged content is unchanged");
});

// ── the commit point ──────────────────────────────────────────────────────────────────────────
test("COMMIT: a crash between the rows rename and the manifest rename leaves the OLD index readable", async () => {
  const root = makeTempDir("ph-ti-commit-");
  const { store, write } = makeStore("ph-ti-commit-home-");
  write(root, "s-v1", [entry(root, "s-v1", "committed fact: escapement_pallet_v1")]);
  await build(root, store);
  const p = indexPaths(root);
  const committedManifest = readFileSync(p.manifest, "utf8");
  const committedRows = resolveRows(root);

  // Simulate the interrupted build: a NEW rows file lands, the manifest never does.
  const orphan = join(p.dir, "rows-deadbeefdeadbeef.jsonl");
  writeFileSync(
    orphan,
    `${JSON.stringify({ p: "x", l: 1, s: "s-ghost", r: "user", t: "", x: "uncommitted_ghost_row" })}\n`,
  );

  assert.equal(readFileSync(p.manifest, "utf8"), committedManifest, "the manifest did not move");
  assert.equal(resolveRows(root), committedRows, "the reader still follows the committed rows");
  const r = await searchIndex("escapement_pallet_v1", { root });
  assert.equal(r.hits.length, 1, "the previous index is still fully readable");
  assert.equal((await searchIndex("uncommitted_ghost_row", { root })).hits.length, 0);
});

test("COMMIT: a rows file the manifest does not vouch for is refused, not half-read", async () => {
  const root = makeTempDir("ph-ti-vouch-");
  const { store, write } = makeStore("ph-ti-vouch-home-");
  write(root, "s-v", [entry(root, "s-v", "a fact about escapement_pallet_v1")]);
  await build(root, store);
  const rows = resolveRows(root);
  writeFileSync(
    rows,
    `${readFileSync(rows, "utf8")}{"p":"x","l":9,"s":"s-x","r":"user","t":"","x":"tampered_row"}\n`,
  );
  assert.equal(
    resolveRows(root),
    null,
    "content that does not match the manifest is not the index",
  );
  const r = await searchIndex("escapement_pallet_v1", { root });
  assert.match(r.error, /--build/);
});

test("COMMIT: each build writes a NEW rows file and prunes the superseded one", async () => {
  const root = makeTempDir("ph-ti-prune-");
  const { store, write } = makeStore("ph-ti-prune-home-");
  const file = write(root, "s-p", [entry(root, "s-p", "first content: bourdon_tube")]);
  await build(root, store);
  const first = resolveRows(root);
  writeFileSync(file, jsonl([entry(root, "s-p", "second content: manometer_column")]));
  await build(root, store);
  const second = resolveRows(root);
  assert.notEqual(second, first, "a build commits to a NEW name, never overwrites the live one");
  const left = readdirSync(indexPaths(root).dir).filter((n) => n.endsWith(".jsonl"));
  assert.deepEqual(left, [second.split(/[\\/]/).pop()], "the superseded rows file is pruned");
});
