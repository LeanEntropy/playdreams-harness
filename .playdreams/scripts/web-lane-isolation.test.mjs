// @policy-test skip: ^WATCHER
// THE PROTOTYPE LANE GUARD. Web and mobile releases live beside the prototype lane and may not cost
// it anything: no dependency, file, hook or build step, and no slower dev server.
//   1. The shipped templates and the lane's own commands are byte-identical to a recorded baseline.
//   2. No lane command loads release code, directly or through another module.
//   3. The dev server's watcher sees no file written under release/.
// A DELIBERATE change to a template or a lane command updates lib/web-lane-baseline.json with the
// value the failure prints. A release task must never need to.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import {
  findWebModules,
  makeWebWorkspace,
  NO_WEB_MODULES,
  startWatchedVite,
  until,
} from "./lib/web-lab-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const SCRIPTS = ".playdreams/scripts";
const BASELINE = JSON.parse(
  readFileSync(join(HARNESS_ROOT, SCRIPTS, "lib/web-lane-baseline.json"), "utf8"),
);
const WEB = ".playdreams/engines/web";
const NOT_SOURCE = new Set(["node_modules", "dist", "test-results", "playwright-report"]);
const LANE_COMMANDS = [
  "web-dev-server.mjs",
  "prototype-registry.mjs",
  "run-web-smoke.mjs",
  "run-web-capture.mjs",
];
const RELEASE_CODE = /(^|\/)(js-release|web-release|web-pwa|release-scan|capacitor|mobile-(?!ui-))/;

const slash = (p) => p.replaceAll("\\", "/");
// A CRLF checkout is the same file.
const hash = (rel) =>
  createHash("sha256")
    .update(readFileSync(join(HARNESS_ROOT, rel), "latin1").replaceAll("\r\n", "\n"), "latin1")
    .digest("hex");

function filesUnder(rel) {
  return readdirSync(join(HARNESS_ROOT, rel), { withFileTypes: true }).flatMap((e) => {
    if (NOT_SOURCE.has(e.name)) return [];
    return e.isDirectory() ? filesUnder(`${rel}/${e.name}`) : [`${rel}/${e.name}`];
  });
}

const skip = !existsSync(join(HARNESS_ROOT, WEB, "templates")) && "not a web project";

test("the templates and the lane's own files match the recorded baseline", { skip }, () => {
  const trees = Object.keys(BASELINE.trees);
  assert.equal(trees.length, 2, "both templates are recorded");
  // sha256sum style, "<hash> <path>": a hash beside a name like testApi reads as a leaked key.
  const actual = {
    trees: Object.fromEntries(
      trees.map((t) => [t, filesUnder(t).map((f) => `${hash(f)} ${f.slice(t.length + 1)}`)]),
    ),
    files: BASELINE.files.map((line) => line.split(" ")[1]).map((f) => `${hash(f)} ${f}`),
  };
  const sorted = (lines) => [...lines].sort();
  assert.deepEqual(sorted(actual.files), sorted(BASELINE.files));
  for (const t of trees) assert.deepEqual(sorted(actual.trees[t]), sorted(BASELINE.trees[t]), t);
});

// Static `from "./x"`, `import "./x"` and dynamic `import("./x")`, followed transitively.
function importClosure(entry) {
  const seen = new Set();
  const queue = [resolve(HARNESS_ROOT, SCRIPTS, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+\.mjs)["']/g))
      queue.push(resolve(dirname(file), m[1]));
  }
  return [...seen].map((f) => slash(relative(join(HARNESS_ROOT, SCRIPTS), f)));
}

test("no lane command loads release code", () => {
  for (const cmd of LANE_COMMANDS) {
    const closure = importClosure(cmd);
    assert.ok(closure.length > 3, `${cmd}: the import walk found only ${closure.length} modules`);
    assert.deepEqual(
      closure.filter((f) => RELEASE_CODE.test(f)),
      [],
      cmd,
    );
  }
});

for (const framework of ["phaser", "three"])
  test(`WATCHER (${framework}): the dev server sees no file written under release/`, {
    skip: !findWebModules() && NO_WEB_MODULES,
    timeout: 120_000,
  }, async () => {
    const { root, proto, id } = makeWebWorkspace(framework);
    const dev = await startWatchedVite(proto);
    try {
      const build = join(root, "release", id, "builds", ".tmp-1-a");
      mkdirSync(join(build, "game", "src"), { recursive: true });
      mkdirSync(join(build, "site"), { recursive: true });
      writeFileSync(join(root, "release", id, "release.json"), "{}\n");
      writeFileSync(join(build, "game", "src", "main.ts"), "export {};\n");
      writeFileSync(join(build, "site", "index.html"), "<!doctype html>\n");
      // The control: the same watcher reports a prototype edit, so silence above means something.
      const probe = join(proto, "src", "watch-probe.ts");
      await until(async () => {
        writeFileSync(probe, `export const at = ${Date.now()};\n`);
        return dev.events.some((e) => e.endsWith("src/watch-probe.ts"));
      });
      assert.ok(
        dev.events.some((e) => e.endsWith("src/watch-probe.ts")),
        "the control edit is seen",
      );
      assert.deepEqual(
        dev.events.filter((e) => e.includes("/release/")),
        [],
      );
    } finally {
      await dev.close();
    }
  });
