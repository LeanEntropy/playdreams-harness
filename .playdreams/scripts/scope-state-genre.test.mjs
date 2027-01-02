import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadTaxonomy, resolveTaxonomyId, taxonomyIds } from "./economy-kb.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { initState } from "./scope-state.mjs";
import { genreOfferLine, recordedGenre, runGenreCli, setGenre } from "./scope-state-genre.mjs";
import { readContext } from "./telemetry.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");
const taxonomy = loadTaxonomy();

const project = (state) => {
  const root = makeTempDir("genre-");
  const p = join(root, SCOPE_STATE);
  mkdirSync(dirname(p), { recursive: true });
  if (state) writeFileSync(p, JSON.stringify(state));
  const io = {
    loadState: () => {
      try {
        return JSON.parse(readFileSync(p, "utf8"));
      } catch {
        return null;
      }
    },
    saveState: (s) => writeFileSync(p, JSON.stringify(s)),
  };
  return { root, io };
};
const quiet = (fn) => {
  const [log, err] = [console.log, console.error];
  const out = [];
  console.log = console.error = (m) => out.push(String(m));
  try {
    return { code: fn(), out: out.join("\n") };
  } finally {
    [console.log, console.error] = [log, err];
  }
};

test("the shipped taxonomy resolves a leaf id to the id and its family prefix", () => {
  assert.ok(taxonomy, "taxonomy.json ships in-tree");
  assert.ok(taxonomyIds(taxonomy).includes("casual/puzzle/match-3"));
  assert.deepEqual(resolveTaxonomyId(" Casual/Puzzle/Match-3/ ", taxonomy), {
    ok: true,
    id: "casual/puzzle/match-3",
    family: "casual/puzzle",
  });
  assert.equal(resolveTaxonomyId("casino/slots", taxonomy).family, "casino");
  assert.equal(resolveTaxonomyId("default", taxonomy).ok, false);
});

test("an unknown id exits 1 and names the nearest taxonomy ids", () => {
  const { root, io } = project(initState({ name: "x" }));
  const r = quiet(() => runGenreCli(["set-genre", "casual/puzzle/match3"], { ...io, taxonomy }));
  assert.equal(r.code, 1);
  assert.match(r.out, /nearest: casual\/puzzle\/match-3/);
  assert.equal(readContext(root).genre, "");
});

test("the real CLI exits 1 on an unknown id and 0 on a known one", () => {
  const { root } = project(initState({ name: "x" }));
  const run = (id) =>
    execFileSync(process.execPath, [CLI, "set-genre", id], {
      windowsHide: true,
      cwd: root,
      env: spawnEnvForTests(),
      encoding: "utf8",
      stdio: "pipe",
    });
  assert.throws(
    () => run("not-a-genre"),
    (e) => e.status === 1 && /nearest:/.test(e.stderr),
  );
  assert.match(run("casual/puzzle/match-3"), /genre: casual\/puzzle\/match-3/);
  assert.equal(readContext(root).genre, "casual/puzzle/match-3");
});

test("set-genre stores a string + family, and readContext().genre is non-empty after it", () => {
  const { root, io } = project(initState({ name: "x" }));
  assert.equal(readContext(root).genre, "");
  const r = quiet(() => runGenreCli(["set-genre", "casual/puzzle/match-3"], { ...io, taxonomy }));
  assert.equal(r.code, 0);
  const s = io.loadState();
  assert.deepEqual(s.designIntent, {
    genre: "casual/puzzle/match-3",
    genreFamily: "casual/puzzle",
  });
  assert.equal(s.gates.B_gdd.status, "pending", "the rest of the ledger is untouched");
  assert.equal(readContext(root).genre, "casual/puzzle/match-3");
});

test("an object genre (tactics-game shape) is normalized to the string, with or without an id", () => {
  const hex = {
    ...initState({ name: "hex" }),
    designIntent: { genre: { primary: "mid-core/strategy" } },
  };
  const pure = setGenre(hex, { primary: "mid-core/strategy" }, taxonomy);
  assert.equal(pure.state.designIntent.genre, "mid-core/strategy");
  const { io } = project(hex);
  assert.equal(quiet(() => runGenreCli(["set-genre"], { ...io, taxonomy })).code, 0);
  assert.equal(io.loadState().designIntent.genre, "mid-core/strategy");
  assert.equal(io.loadState().designIntent.genreFamily, "mid-core");
});

test("no ledger (the web track): set-genre writes a genre-only state", () => {
  const { root, io } = project(null);
  assert.equal(
    quiet(() => runGenreCli(["set-genre", "casino/slots"], { ...io, taxonomy })).code,
    0,
  );
  assert.equal(readContext(root).genre, "casino/slots");
});

test("usage and missing-taxonomy problems exit 2", () => {
  const { io } = project(initState({ name: "x" }));
  assert.equal(quiet(() => runGenreCli(["set-genre"], { ...io, taxonomy })).code, 2);
  assert.equal(
    quiet(() => runGenreCli(["set-genre", "casino"], { ...io, taxonomy: null })).code,
    2,
  );
});

test("the SessionStart offer shows only while a ledger exists and its genre is empty", () => {
  const s = initState({ name: "x" });
  assert.match(genreOfferLine(s), /^\[genre\] .*set-genre/);
  assert.equal(genreOfferLine(null), null);
  assert.equal(genreOfferLine(setGenre(s, "casino", taxonomy).state), null);
  assert.equal(genreOfferLine({ ...s, designIntent: { genre: { primary: "casino" } } }), null);
  assert.equal(recordedGenre({ project: { genre: "casino/slots" } }), "casino/slots");
});
