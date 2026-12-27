// A project's studio extensions through an update: every row of the two tables "A harness update
// arrives" in the plan of 2026-12-23. One light harness source and one project serve all of it.
import assert from "node:assert/strict";
import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  CLOAK,
  ENGINE,
  GAME,
  STAGE,
  WET_COAT,
} from "../../studio-plugins/characters/tests/extension-fixtures.mjs";
import { studioStatus } from "../harness-status.mjs";
import { install } from "../install-into.mjs";
import { checkExtensions, studioLines, studioReport, VERSIONS_REL } from "./extension-compat.mjs";
import { put, STUDIO, studioSource, text, treeBytes } from "./studio-protect-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOTE = "Rename mount() to create().";
const versions = (current, supported) =>
  JSON.stringify({ current, supported, notes: current > 1 ? { 2: NOTE } : {} });
const MAIN = `${STUDIO}/client/main.js`;
const EXT = (id) => `${GAME}/${id}/extension.json`;

const now = studioSource({ version: "1.0.0" });
/** The next release: other API numbers, and one changed page file. Only the numbers differ between two. */
const next = studioSource({
  version: "2.0.0",
  previous: [now],
  edits: { "client/tint.js": (t) => `${t}\n// next\n` },
});
const api = (current, supported) => put(next, VERSIONS_REL, versions(current, supported));

function game(root) {
  put(
    root,
    ".playdreams/config.json",
    JSON.stringify({ engine: "web", gameDirMode: "prototypes-workspace" }),
  );
  put(
    root,
    "prototypes/registry.json",
    JSON.stringify({ active: "fox-run", prototypes: { "fox-run": { status: "active" } } }),
  );
  put(root, STAGE, text(now, `${STUDIO}/fixtures/extensions/wet-coat.js`));
  put(root, EXT(WET_COAT.id), JSON.stringify(WET_COAT));
  put(root, EXT("local-snow"), JSON.stringify({ ...WET_COAT, id: "local-snow", label: "Snow" }));
  put(root, EXT(CLOAK.id), JSON.stringify(CLOAK));
  put(root, "Game/Assets/Shaders/Cloak.shader", 'Shader "Cloak" {}\n');
  put(root, "Game/Packages/com.playdreams.characters/package.json", "{}\n");
  put(root, "art/characters/fox/extensions/web/local-wet-coat.json", "{}\n");
}
const project = makeTempDir("ext-compat-");
game(project);
install({ sourceRoot: now, targetRoot: project, engine: "web" });

/** install() with what it printed. */
function run(options) {
  const said = [];
  const { log } = console;
  console.log = (l) => said.push(String(l));
  try {
    return { report: install({ targetRoot: project, ...options }), said: said.join("\n") };
  } finally {
    console.log = log;
  }
}
const ours = (root) =>
  Object.fromEntries(
    Object.entries(treeBytes(root)).filter(
      ([p]) => !p.startsWith(".playdreams/") || p.startsWith(GAME),
    ),
  );
const web = (sourceRoot) => checkExtensions({ root: project, engine: "web", sourceRoot });

test("the same API: each extension of this engine is ok, another engine's is not listed", () => {
  assert.deepEqual(web(now), [
    { id: "local-snow", label: "Snow", layer: "game", api: 1 },
    { id: "local-wet-coat", label: "Wet coat", layer: "game", api: 1 },
  ]);
  const [cloak, ...rest] = checkExtensions({ root: project, engine: "unity", sourceRoot: now });
  assert.deepEqual(
    [cloak, rest],
    [{ id: CLOAK.id, label: "Cloak weather", layer: "game", api: 1 }, []],
  );
  assert.deepEqual(checkExtensions({ root: project, engine: null }), []);
});

test("API 2 with 1 still supported: it works, with the note to migrate", () => {
  api(2, [1, 2]);
  for (const e of [
    ...web(next),
    ...checkExtensions({ root: project, engine: "unity", sourceRoot: next }),
  ])
    assert.deepEqual([e.problem, e.newest], [undefined, `API 2: ${NOTE}`]);
  assert.match(
    studioLines({ extensions: web(next) }).join("\n"),
    /Wet coat \(local-wet-coat\) {2}ok, API 1\. A newer API exists, and this one still works\. API 2: Rename/,
  );
});

test("API 1 dropped: a dry run names both, in either engine, and changes nothing", () => {
  api(3, [2, 3]);
  const before = treeBytes(project);
  const { said, report } = run({ sourceRoot: next, engine: "web", dryRun: true });
  assert.deepEqual(treeBytes(project), before);
  assert.match(said, /^Studio extensions: 2 checked$/m);
  for (const name of ["Snow \\(local-snow\\)", "Wet coat \\(local-wet-coat\\)"])
    assert.match(
      said,
      new RegExp(
        `^  ${name} +needs changes: .* needs studio extension API 1\\. This studio supports 2 and 3\\. API 2: Rename`,
        "m",
      ),
    );
  assert.match(said, /Your game, your saved values and publishing keep working/);
  assert.equal(report.studio.extensions.length, 2);
  const [cloak] = checkExtensions({ root: project, engine: "unity", sourceRoot: next });
  assert.match(cloak.problem, /^Cloak weather needs studio extension API 1/);
});

test("the update itself: the studio is new, every file of the game is the same, an edit is reported", async () => {
  put(next, VERSIONS_REL, text(now, VERSIONS_REL));
  put(project, MAIN, `${text(project, MAIN)}\n// mine\n`);
  const before = ours(project);
  // As the updater does it: install() plans the writes, then installs, in one process.
  const plan = run({ sourceRoot: next, engine: "web", dryRun: true });
  const real = run({ sourceRoot: next, engine: "web" });
  const said = `${plan.said}\n${real.said}`;
  assert.equal(said.split("Studio extensions:").length - 1, 1, "said once");
  assert.deepEqual(ours(project), before, "extensions, effect, shader and saved values");
  assert.match(
    text(project, `${STUDIO}/client/tint.js`),
    /\/\/ next/,
    "the studio's own file is new",
  );
  assert.match(said, /Snow \(local-snow\) +ok, API 1\n/);
  assert.match(said, /^Studio files you edited: client\/main\.js$/m);
  assert.match(said, /A studio extension can usually replace this edit/);
  assert.match(text(project, MAIN), /\/\/ mine/);
  const status = (await studioStatus(project)).join("\n");
  assert.match(status, /Studio extensions: 2 checked/);
  assert.match(status, /^Studio files you edited: client\/main\.js$/m);
});

test("a broken extension is named with its reason and hides no other", () => {
  put(project, EXT("local-broken"), "{");
  const lines = studioLines({ extensions: web(now) });
  assert.match(
    lines.join("\n"),
    /local-broken +needs changes: extension\.json is not a JSON object/,
  );
  assert.match(lines.join("\n"), /Wet coat \(local-wet-coat\) +ok, API 1$/m);
  rmSync(join(project, GAME, "local-broken"), { recursive: true });
});

test("the harness's own layer is the one the release brings", () => {
  const source = makeTempDir("ext-layer-");
  cpSync(join(now, STUDIO, "schemas"), join(source, STUDIO, "schemas"), { recursive: true });
  put(
    source,
    `${ENGINE("web")}/wet-coat/extension.json`,
    JSON.stringify({ ...WET_COAT, id: "wet-coat" }),
  );
  assert.deepEqual(
    web(source).map((e) => [e.id, e.layer]),
    [
      ["wet-coat", "engine"],
      ["local-snow", "game"],
      ["local-wet-coat", "game"],
    ],
  );
});

test("no studio in this install, or a source without it: nothing is checked and nothing breaks", () => {
  const none = studioReport({ root: project, engine: "web", sourceRoot: next, ships: false });
  assert.deepEqual([none.extensions, studioLines(none)], [[], []]);
  const old = studioReport({ root: project, engine: "web", sourceRoot: makeTempDir("ext-old-") });
  assert.match(studioLines(old)[0], /^Studio extensions: not checked/);
  assert.deepEqual(
    studioLines(studioReport({ root: makeTempDir("ext-no-"), engine: "web", sourceRoot: now })),
    [],
  );
});

test("an edited file that was merged or kept without a sidecar is not said to have one", () => {
  const report = { keptLocal: [MAIN, ".playdreams/scripts/a.mjs"] };
  const lines = studioLines(studioReport({ root: project, engine: null, sourceRoot: now, report }));
  assert.equal(lines[0], "Studio files you edited: client/main.js");
  assert.doesNotMatch(lines[1], /harness-new/);
});

test("a studio that is there but does not load is said, not passed over", () => {
  const broken = studioReport({ root: project, engine: "web", sourceRoot: now, loader: null });
  assert.match(studioLines(broken)[0], /^Studio extensions: not checked \(.*did not load/);
  const art = { root: project, engine: "web", sourceRoot: makeTempDir("ext-art-"), loader: null };
  assert.deepEqual(studioLines(studioReport(art)), []);
});
