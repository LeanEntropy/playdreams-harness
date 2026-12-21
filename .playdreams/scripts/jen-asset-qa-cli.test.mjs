// jen-asset-qa CLI: a missing or unreadable `--in` is an unverifiable report through the EXIT
// contract, never an uncaught exception (Wave 3 terra review).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { EXIT } from "./verdict.mjs";

const CLI = fileURLToPath(new URL("./jen-asset-qa.mjs", import.meta.url));
const run = (args) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: spawnEnvForTests() });

test("a missing --in exits unverifiable naming the input, with no stack trace", () => {
  const dir = makeTempDir("jen-asset-qa-cli-");
  const ok = path.join(dir, "ok.png");
  writeFileSync(ok, encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) }));
  const missing = path.join(dir, "missing.png");
  const r = run(["--in", ok, "--in", missing]);
  assert.equal(r.status, EXIT.unverifiable, r.stderr);
  assert.match(`${r.stdout}${r.stderr}`, /missing\.png/);
  assert.doesNotMatch(r.stderr, /at .*jen-asset-qa\.mjs/, "no uncaught exception");
});

test("an unreadable --in (a directory) exits unverifiable", () => {
  const dir = makeTempDir("jen-asset-qa-cli-dir-");
  const r = run(["--in", dir]);
  assert.equal(r.status, EXIT.unverifiable, r.stderr);
  assert.match(`${r.stdout}${r.stderr}`, /unreadable/);
});
