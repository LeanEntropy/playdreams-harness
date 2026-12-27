import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  appIdProblem,
  createRelease,
  defaultSource,
  loadRelease,
  releaseProblems,
  updateRelease,
} from "./js-release-config.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const good = () => ({
  schema: 1,
  source: "prototypes/my-game",
  name: "My Game",
  version: "1.0.0",
  web: { base: "./", pwa: false },
  budgets: { initialJsGzipKB: 1500, totalMB: 50 },
});
const mobile = (extra = {}) => ({
  appId: "com.studio.mygame",
  orientation: "landscape",
  versionCodeOffset: 0,
  ...extra,
});

function workspace() {
  const root = makeTempDir("jsrel-");
  mkdirSync(join(root, "prototypes/my-game"), { recursive: true });
  writeFileSync(join(root, "prototypes/my-game/package.json"), "{}\n");
  return root;
}

test("schema: the documented file is valid, with and without the mobile block", () => {
  assert.deepEqual(releaseProblems(good()), []);
  assert.deepEqual(releaseProblems({ ...good(), mobile: mobile() }), []);
});

test("schema: each wrong value is refused by name", () => {
  const cases = [
    [{ schema: 2 }, /schema/],
    [{ name: " " }, /name/],
    [{ version: "1.0" }, /version/],
    [{ web: { base: "games/x", pwa: false } }, /web\.base/],
    [{ web: { base: "./", pwa: "yes" } }, /web\.pwa/],
    [{ budgets: { initialJsGzipKB: 0, totalMB: 50 } }, /initialJsGzipKB/],
    [{ budgets: { initialJsGzipKB: 1500 } }, /totalMB/],
    [{ pwaa: true }, /pwaa/],
    [{ mobile: mobile({ orientation: "sideways" }) }, /orientation/],
    [{ mobile: mobile({ versionCodeOffset: -1 }) }, /versionCodeOffset/],
    [{ mobile: mobile({ versionCodeOffset: 2_100_000_000 }) }, /versionCodeOffset/],
  ];
  for (const [patch, want] of cases) {
    const problems = releaseProblems({ ...good(), ...patch });
    assert.equal(problems.length, 1, JSON.stringify(patch));
    assert.match(problems[0], want);
  }
  assert.match(releaseProblems([])[0], /object/);
});

test("path escape: a source outside the project, or the project root itself, is refused", () => {
  for (const source of [
    "../other",
    "prototypes/../../x",
    "/etc",
    "C:/games/x",
    "C:x",
    ".",
    "",
    "release/a",
    "release",
  ])
    assert.match(releaseProblems({ ...good(), source })[0] ?? "", /source/, source);
});

test("path escape: a source that is a link out of the project is refused at load", () => {
  const root = workspace();
  const outside = makeTempDir("jsrel-outside-");
  symlinkSync(outside, join(root, "prototypes/linked"), "junction");
  createRelease(root, "linked", { source: "prototypes/my-game", name: "L" });
  const file = join(root, "release/linked/release.json");
  writeFileSync(file, JSON.stringify({ ...good(), source: "prototypes/linked" }));
  assert.throws(() => loadRelease(root, "linked"), /outside the project/);
});

test("path escape: an id or --dir that leaves the project is refused", () => {
  const root = workspace();
  for (const id of ["../x", "a/b", "My Game", ""])
    assert.throws(() => loadRelease(root, id), /--id/, id);
  for (const dir of ["../out", "C:/out", ".", "prototypes", ".playdreams"])
    assert.throws(() => loadRelease(root, "my-game", { dir }), /--dir/, dir);
});

test("app ID: Android's rules, including Java words that break the build", () => {
  for (const ok of ["com.studio.mygame", "io.a1.b_2"]) assert.equal(appIdProblem(ok), null, ok);
  for (const bad of [
    "mygame",
    "com.1game",
    "com.my-game",
    "com..x",
    "com.new.game",
    "com.studio.",
    "",
    undefined,
  ])
    assert.ok(appIdProblem(bad), String(bad));
  assert.match(releaseProblems({ ...good(), mobile: mobile({ appId: "mygame" }) })[0], /appId/);
});

test("create writes release.json and nothing else, and never overwrites one", () => {
  const root = workspace();
  const first = createRelease(root, "my-game", { source: "prototypes/my-game", name: "My Game" });
  assert.equal(first.created, true);
  assert.deepEqual(JSON.parse(readFileSync(first.file, "utf8")), good());
  writeFileSync(first.file, JSON.stringify({ ...good(), version: "2.0.0" }));
  const again = createRelease(root, "my-game", { source: "prototypes/my-game", name: "Other" });
  assert.equal(again.created, false);
  assert.equal(loadRelease(root, "my-game").config.version, "2.0.0");
});

test("a source is saved and read back in one plain form", () => {
  const root = workspace();
  const made = createRelease(root, "my-game", { source: "./prototypes//my-game/", name: "G" });
  const saved = () => JSON.parse(readFileSync(made.file, "utf8"));
  assert.equal(saved().source, "prototypes/my-game");
  for (const source of ["prototypes/my-game/", "prototypes\\my-game\\", "./prototypes/my-game"]) {
    writeFileSync(made.file, JSON.stringify({ ...good(), source }));
    const r = loadRelease(root, "my-game");
    assert.equal(r.config.source, "prototypes/my-game", source);
    assert.equal(r.sourceDir, join(root, "prototypes", "my-game"), source);
  }
});

test("a release/ folder that is not ours stops create and points at --dir", () => {
  const root = workspace();
  mkdirSync(join(root, "release"));
  writeFileSync(join(root, "release/notes.txt"), "mine");
  const make = (opts) =>
    createRelease(root, "my-game", { source: "prototypes/my-game", name: "G", ...opts });
  assert.throws(() => make(), /--dir/);
  assert.equal(existsSync(join(root, "release/my-game")), false);
  assert.equal(make({ dir: "shipping" }).created, true);
  assert.equal(loadRelease(root, "my-game", { dir: "shipping" }).config.name, "G");
});

test("updateRelease adds the mobile block and refuses a result that would not load", () => {
  const root = workspace();
  createRelease(root, "my-game", { source: "prototypes/my-game", name: "G" });
  updateRelease(root, "my-game", (c) => ({ ...c, mobile: mobile() }));
  assert.equal(loadRelease(root, "my-game").config.mobile.appId, "com.studio.mygame");
  assert.throws(() => updateRelease(root, "my-game", (c) => ({ ...c, mobile: {} })), /appId/);
  assert.equal(loadRelease(root, "my-game").config.mobile.appId, "com.studio.mygame");
});

test("a missing or broken release.json names the command that makes one", () => {
  const root = workspace();
  assert.throws(() => loadRelease(root, "my-game"), /web-release\.mjs init --id my-game/);
  mkdirSync(join(root, "release/my-game"), { recursive: true });
  writeFileSync(join(root, "release/my-game/release.json"), "{ nope");
  assert.throws(() => loadRelease(root, "my-game"), /not valid JSON/);
});

test("the default source is the prototype, else the single game's folder", () => {
  const root = workspace();
  assert.equal(defaultSource(root, "my-game"), "prototypes/my-game");
  assert.equal(defaultSource(root, "other"), null);
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const cfg = (o) => writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify(o));
  cfg({ gameDir: "Game", gameDirMode: "subdir" });
  assert.equal(defaultSource(root, "other"), "Game");
  cfg({ gameDir: ".", gameDirMode: "repo-root" });
  assert.equal(defaultSource(root, "other"), null);
});
