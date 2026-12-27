import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashManaged } from "./managed-hash.mjs";
import { removeStaleTests } from "./stale-tests.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const LIB = dirname(fileURLToPath(import.meta.url));
const put = (root, rel, text) => {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), text);
};

test("an old released test goes; a changed one and the project's own stay", () => {
  const rel = ".playdreams/scripts/paths.test.mjs";
  let text;
  try {
    text = execFileSync("git", ["show", `v1.140.0:${rel}`], {
      cwd: LIB,
      encoding: "utf8",
      windowsHide: true,
    });
  } catch {
    return; // a checkout without the old tag
  }
  const root = makeTempDir("stale-tests-");
  put(root, rel, text.replaceAll("\n", "\r\n"));
  put(root, ".playdreams/scripts/engine-version.test.mjs", `${text}// ours\n`);
  put(root, ".playdreams/scripts/my-tool.test.mjs", "// the project's own\n");
  const isShipped = (m) => m.endsWith("engine-version.mjs");
  const dry = removeStaleTests(root, { isShipped, dryRun: true });
  assert.ok(fs.existsSync(join(root, rel)));
  const got = removeStaleTests(root, { isShipped });
  assert.deepEqual(got, dry);
  assert.deepEqual(got, { removed: [rel], kept: [".playdreams/scripts/engine-version.test.mjs"] });
  assert.ok(!fs.existsSync(join(root, rel)));
  assert.ok(fs.existsSync(join(root, ".playdreams/scripts/my-tool.test.mjs")));
});

test("a test of a later release, copied in by hand, and one an update installed go too", () => {
  const at = (n) => `.playdreams/scripts/${n}.test.mjs`;
  const root = makeTempDir("stale-tests-");
  try {
    const args = ["show", `v1.222.0:${at("ownership")}`];
    const o = { cwd: LIB, encoding: "utf8" };
    put(root, at("ownership"), execFileSync("git", args, { ...o, windowsHide: true }));
  } catch {
    return; // a checkout without the tag
  }
  put(root, at("a"), "// installed by the last update\n");
  put(root, at("b"), "// installed by the last update, then changed\n");
  const installed = {
    [at("a")]: hashManaged(at("a"), fs.readFileSync(join(root, at("a")))),
    [at("b")]: "x",
  };
  const got = removeStaleTests(root, { isShipped: () => true, installed });
  assert.deepEqual(got, { removed: [at("a"), at("ownership")], kept: [at("b")] });
});

test("the list holds content hashes in the form it is compared with", () => {
  const { hashes } = JSON.parse(fs.readFileSync(join(LIB, "retired-test-hashes.json"), "utf8"));
  assert.ok(hashes.length > 100);
  assert.ok(hashes.every((h) => /^[0-9a-f]{16}$/.test(h)));
  assert.equal(hashManaged("a.mjs", "x").length, 64);
});
