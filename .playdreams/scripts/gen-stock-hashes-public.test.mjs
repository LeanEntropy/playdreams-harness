// @policy-test
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildStockHashMap } from "./gen-stock-hashes.mjs";
import { hashContent, STOCK_HASHES_PATH } from "./install-into.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const isHarnessRepo = existsSync(join(REPO_ROOT, "harness-dev"));
const committed = () => JSON.parse(readFileSync(join(REPO_ROOT, STOCK_HASHES_PATH), "utf8"));

// The export rewrites the repo address in update-harness.mjs. Without the public form in the list, an
// untouched public install was told at its next update that it had changed that file.
test("the list knows the public form of every version of a file the export rewrites", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const [rel, stampRel] = [
    ".playdreams/scripts/update-harness.mjs",
    ".playdreams/update-source.json",
  ];
  const stamp = readFileSync(
    join(REPO_ROOT, "harness-dev/public-export/update-source.json"),
    "utf8",
  );
  const own = readFileSync(join(REPO_ROOT, stampRel), "utf8");
  const [dev, pub] = [own, stamp].map((s) => JSON.parse(s).repo);
  assert.notEqual(dev, pub);
  const at = (repo) => `const R = "${repo}"; // `;
  const map = buildStockHashMap({
    root: REPO_ROOT,
    paths: [rel, stampRel],
    gitFn: ([cmd]) => (cmd === "log" ? "c1\n" : `100644 blob aaa\t${rel}\n`),
    catFileFn: () => new Map([["aaa", Buffer.from(`${at(dev)}old`)]]),
    existsFn: () => true,
    readFn: (p) => (String(p).endsWith(".json") ? own : `${at(dev)}now`),
  });
  for (const text of ["old", "now"])
    for (const repo of [dev, pub])
      assert.ok(map[rel].includes(hashContent(at(repo) + text)), `${repo} ${text}`);
  assert.ok(map[stampRel].includes(hashContent(stamp)), "the public stamp too");
  // As published in v1.209.1, v1.210.0 and v1.211.0.
  const published = "427a98b4640db468a83d99c39011d8339e287eadce77a481cf73b54c74c2371b";
  assert.ok(committed()[rel].includes(published));
});
