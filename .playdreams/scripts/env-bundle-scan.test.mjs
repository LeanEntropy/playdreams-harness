import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const CLI = fileURLToPath(new URL("./env-bundle-scan.mjs", import.meta.url));
const CANARY = "fake-canary-b0a4e2";
const run = (dir, root) =>
  spawnSync(process.execPath, [CLI, dir, "--root", root], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests({
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      OPENAI_API_KEY: CANARY,
      // A temp root under the repo's .tmp/ must not resolve to the harness checkout's env layers.
      ...(process.env.GIT_CEILING_DIRECTORIES
        ? { GIT_CEILING_DIRECTORIES: process.env.GIT_CEILING_DIRECTORIES }
        : {}),
    }),
  });

test("exit 1 with KEY + file on a leak; 0 when clean; 2 when there is nothing to scan; never a value", () => {
  const root = makeTempDir("scan-root-");
  const leak = makeTempDir("scan-leak-");
  writeFileSync(join(leak, "game.js"), `var k="${CANARY}";`);
  const bad = run(leak, root);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^OPENAI_API_KEY {2}game\.js$/m);
  assert.ok(!`${bad.stdout}${bad.stderr}`.includes(CANARY));
  const ok = makeTempDir("scan-ok-");
  writeFileSync(join(ok, "game.js"), "var k=1;");
  assert.equal(run(ok, root).status, 0);
  const empty = makeTempDir("scan-empty-");
  mkdirSync(join(empty, "sub"));
  assert.equal(run(empty, root).status, 2);
});

test("a file of any kind is read, and one that cannot be is a failure that names it", () => {
  const root = makeTempDir("scan-root-");
  const data = makeTempDir("scan-data-");
  writeFileSync(join(data, "index.html"), "ok");
  writeFileSync(join(data, "level.bin"), `x${CANARY}y`);
  const leak = run(data, root);
  assert.equal(leak.status, 1);
  assert.match(leak.stdout, /^OPENAI_API_KEY {2}level\.bin$/m);
  assert.ok(!`${leak.stdout}${leak.stderr}`.includes(CANARY));
  const linked = makeTempDir("scan-link-");
  writeFileSync(join(linked, "index.html"), "ok");
  symlinkSync(data, join(linked, "more"), "junction");
  const r = run(linked, root);
  assert.equal(r.status, 1);
  assert.match(`${r.stdout}${r.stderr}`, /more is a link/);
});
