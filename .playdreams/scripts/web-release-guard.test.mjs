import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { DEFAULT_MARKERS, markerArgs, markersIn, scanDist } from "./web-release-guard.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "web-release-guard.mjs");
const run = (...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: spawnEnvForTests(),
    windowsHide: true,
  });

function dist(files) {
  const d = makeTempDir("pd-relguard-");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(d, name)), { recursive: true });
    writeFileSync(join(d, name), text);
  }
  return d;
}

test("a clean release build passes (exit 0)", () => {
  const d = dist({ "index.html": "<canvas id=game>", "assets/index-abc.js": "const a=1;" });
  assert.deepEqual(scanDist(d), []);
  assert.equal(run(d).status, 0);
});

test("a query-gated panel that still ships is caught: lil-gui in a tweak chunk (exit 1)", () => {
  const d = dist({
    "assets/index-abc.js": "x",
    "assets/tweak-D1Q0yqs8.js": 'class G{} ".lil-gui{--background-color:#1f1f1f}"',
  });
  const hits = scanDist(d);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, "assets/tweak-D1Q0yqs8.js");
  assert.match(hits[0].found.join(), /lil-gui/);
  assert.match(hits[0].found.join(), /chunk name/);
  const r = run(d);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /LEAK assets\/tweak-D1Q0yqs8\.js/);
});

test("source maps are not scanned (they always quote source)", () => {
  const d = dist({
    "assets/index-abc.js": "x",
    "assets/index-abc.js.map": '{"sources":["lil-gui"]}',
  });
  assert.deepEqual(scanDist(d), []);
});

test("--marker adds a project's own cheat strings", () => {
  const d = dist({ "assets/index.js": "Unlock all recipes" });
  assert.deepEqual(scanDist(d), []);
  assert.deepEqual(markerArgs(["d", "--marker", "Unlock all recipes"]), ["Unlock all recipes"]);
  assert.equal(run(d, "--marker", "Unlock all recipes").status, 1);
});

test("markersIn is an exact substring match", () => {
  assert.deepEqual(markersIn("abc Copy changed values as JSON", DEFAULT_MARKERS), [
    "Copy changed values as JSON",
  ]);
  assert.deepEqual(markersIn("lilgui", DEFAULT_MARKERS), []);
});

test("no dist is ABSENT (exit 3); a dist with nothing shipped is UNVERIFIABLE (exit 2)", () => {
  assert.equal(run().status, 3);
  assert.equal(run(join(makeTempDir("pd-relguard-"), "no-such-dist")).status, 3);
  assert.equal(run(dist({ "notes.txt": "x" })).status, 2);
});
