import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  classifyPlaydreamsDir,
  cleanStrays,
  filesUnder,
  findStrayState,
  formatReport,
} from "./stray-state.mjs";

// A repo shaped like the reporter's: a real .playdreams/ at the root plus the eight stray
// `.playdreams/var/state/` trees the cwd bug left behind.
const STRAY_DIRS = [
  "screenshots",
  "resources/weapons",
  "resources/floors",
  "resources/items",
  "resources/enemies",
  "scripts/projectiles",
  "scripts/enemies",
  "assets/sprites/rooms/lobby",
];

function repoWithStrays() {
  const root = makeTempDir("ph-stray-");
  // The REAL installation: framework source, not just var/.
  mkdirSync(join(root, ".playdreams", "scripts"), { recursive: true });
  mkdirSync(join(root, ".playdreams", "hooks"), { recursive: true });
  mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "var", "state", "scope-state.json"), "{}");
  writeFileSync(join(root, ".playdreams", "harness-doctrine.md"), "# doctrine");
  for (const d of STRAY_DIRS) {
    const s = join(root, d, ".playdreams", "var", "state");
    mkdirSync(s, { recursive: true });
    writeFileSync(join(s, "hook-liveness.json"), '{"pretool":{"n":1}}');
  }
  return root;
}

test("classifyPlaydreamsDir: var/-only or empty is a stray; framework source is not", () => {
  assert.equal(classifyPlaydreamsDir(["var"]).stray, true);
  assert.equal(classifyPlaydreamsDir([]).stray, true);
  assert.equal(classifyPlaydreamsDir(["var", "scripts"]).stray, false);
  assert.equal(classifyPlaydreamsDir(["scripts", "hooks", "engines"]).stray, false);
  // The reason is shown to the user, so it must name what made it a keep.
  assert.match(classifyPlaydreamsDir(["var", "scripts"]).reason, /scripts/);
});

test("finds every stray and never reports the project's own .playdreams/", () => {
  const root = repoWithStrays();
  try {
    const found = findStrayState(root);
    const strays = found.filter((f) => f.stray).map((f) => f.rel);
    assert.equal(strays.length, STRAY_DIRS.length);
    for (const d of STRAY_DIRS) assert.ok(strays.includes(`${d}/.playdreams`), `missing ${d}`);
    assert.ok(!strays.includes(".playdreams"), "the real installation is never a candidate");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a nested REAL harness install is reported but classified keep, never removed", () => {
  const root = repoWithStrays();
  try {
    // A vendored game repo with its own complete harness.
    const inner = join(root, "vendor", "other-game", ".playdreams");
    mkdirSync(join(inner, "scripts"), { recursive: true });
    mkdirSync(join(inner, "var", "state"), { recursive: true });
    writeFileSync(join(inner, "var", "state", "scope-state.json"), "{}");

    const found = findStrayState(root);
    const nested = found.find((f) => f.rel === "vendor/other-game/.playdreams");
    assert.ok(nested, "it must still be REPORTED");
    assert.equal(nested.stray, false);

    cleanStrays(found);
    assert.ok(existsSync(inner), "a real install must survive --clean");
    assert.ok(existsSync(join(root, ".playdreams", "scripts")), "so must the project's own");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reporting is the DEFAULT — findStrayState alone deletes nothing", () => {
  const root = repoWithStrays();
  try {
    findStrayState(root);
    formatReport(findStrayState(root), { root });
    for (const d of STRAY_DIRS)
      assert.ok(existsSync(join(root, d, ".playdreams")), `${d} must still be there`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--clean removes exactly the strays, leaving the real state dir intact", () => {
  const root = repoWithStrays();
  try {
    const found = findStrayState(root);
    const removed = cleanStrays(found);
    assert.equal(removed.length, STRAY_DIRS.length);
    for (const d of STRAY_DIRS) assert.ok(!existsSync(join(root, d, ".playdreams")));
    // The game's own files under those dirs are untouched — only the .playdreams/ tree goes.
    for (const d of STRAY_DIRS) assert.ok(existsSync(join(root, d)));
    assert.ok(existsSync(join(root, ".playdreams", "var", "state", "scope-state.json")));
    assert.deepEqual(
      findStrayState(root).filter((f) => f.stray),
      [],
      "a second pass finds nothing",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("filesUnder lists the evidence a report prints", () => {
  const root = repoWithStrays();
  try {
    const files = filesUnder(join(root, "screenshots", ".playdreams"));
    assert.deepEqual(files, ["var/state/hook-liveness.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the report names every stray, and says nothing was deleted", () => {
  const root = repoWithStrays();
  try {
    const out = formatReport(findStrayState(root), { root });
    for (const d of STRAY_DIRS) assert.ok(out.includes(`${d}/.playdreams`), `report omits ${d}`);
    assert.match(out, /--clean/);
    assert.match(out, /nothing was deleted/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a clean repo reports none", () => {
  const root = makeTempDir("ph-stray-clean-");
  try {
    mkdirSync(join(root, ".playdreams", "scripts"), { recursive: true });
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    assert.deepEqual(findStrayState(root), []);
    assert.match(formatReport([], { root }), /none found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skips .git and node_modules rather than walking them", () => {
  const root = makeTempDir("ph-stray-skip-");
  try {
    mkdirSync(join(root, "node_modules", "pkg", ".playdreams", "var"), { recursive: true });
    mkdirSync(join(root, ".git", "x", ".playdreams", "var"), { recursive: true });
    assert.deepEqual(findStrayState(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
