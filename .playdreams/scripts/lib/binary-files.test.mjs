// Binary files are compared by their bytes in the generator, the installer, its cleanup and the
// sidecar resolver: two binaries that decode to the same text used to share one stock hash.
import assert from "node:assert/strict";
import nodeFs, { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildStockHashMap,
  shippedCleanupPaths,
  shippedInScopePaths,
} from "../gen-stock-hashes.mjs";
import { hashContent, install, STOCK_HASHES_PATH } from "../install-into.mjs";
import { isHarnessRepo, REPO_ROOT } from "../install-into-testkit.mjs";
import { planSidecars } from "../resolve-sidecars.mjs";
import { isBinaryPath } from "./binary-files.mjs";
import { hashManaged } from "./managed-hash.mjs";
import { withOverlayFs } from "./private-overlay.mjs";
import { get, put } from "./studio-protect-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const GLB = ".playdreams/studio-plugins/characters/fixtures/lantern.glb";
const HEAD = Buffer.from("glTF");
const bytes = (...tail) => Buffer.concat([HEAD, Buffer.from(tail)]);
const STOCK = bytes(0x80, 0x81);
const EDITED = bytes(0xff, 0xfe); // decodes to the same two replacement characters
const NEXT = bytes(0x90, 0x91);

function source(glb, previous = [], extra = {}) {
  const root = makeTempDir("bin-src-");
  put(
    root,
    ".playdreams/template-manifest.json",
    JSON.stringify({
      templateVersion: "1",
      managed: { directories: [".playdreams/studio-plugins/"], files: [], ...extra },
    }),
  );
  if (glb) put(root, GLB, glb);
  const known = [...previous, ...(glb ? [glb] : [])].map((b) => hashManaged(GLB, b));
  put(root, STOCK_HASHES_PATH, JSON.stringify({ [GLB]: known }));
  return root;
}

test("two binaries with the same text decoding have different hashes; text keeps its hash", () => {
  assert.equal(hashContent(STOCK), hashContent(EDITED), "the text hash cannot tell them apart");
  assert.notEqual(hashManaged(GLB, STOCK), hashManaged(GLB, EDITED));
  const text = "﻿a\r\nb\n";
  assert.equal(hashManaged("a.mjs", Buffer.from(text)), hashContent(text));
  assert.equal(hashManaged("a.svg", Buffer.from(text)), hashContent(text), "svg is text");
});

test("the generator hashes a binary by its raw bytes, in the tree and in history", () => {
  const map = buildStockHashMap({
    root: "/repo",
    paths: [GLB],
    gitFn: (args) => (args[0] === "log" ? "c1\n" : `100644 blob aaa\t${GLB}\n`),
    catFileFn: () => new Map([["aaa", STOCK]]),
    readFn: () => NEXT,
    existsFn: () => true,
  });
  assert.deepEqual(map[GLB], [hashManaged(GLB, STOCK), hashManaged(GLB, NEXT)].sort());
});

test("an edited binary is kept with a sidecar, an unedited one is refreshed, neither is merged", () => {
  const next = source(NEXT, [STOCK]);
  for (const [mine, want] of [
    [EDITED, EDITED],
    [STOCK, NEXT],
  ]) {
    const target = makeTempDir("bin-target-");
    install({ sourceRoot: source(STOCK), targetRoot: target });
    put(target, GLB, mine);
    const report = install({ sourceRoot: next, targetRoot: target });
    assert.deepEqual(get(target, GLB), want);
    assert.equal(existsSync(join(target, `${GLB}.harness-new`)), mine === EDITED);
    assert.deepEqual(report.customizedManaged, mine === EDITED ? [GLB] : []);
    if (mine === EDITED) assert.deepEqual(get(target, `${GLB}.harness-new`), NEXT);
  }
});

test("the retired-file cleanup keeps an edited binary and removes a stock one", () => {
  const gone = source(null, [STOCK], { removeIfPresent: [GLB] });
  for (const mine of [EDITED, STOCK]) {
    const target = makeTempDir("bin-retired-");
    put(target, GLB, mine);
    install({ sourceRoot: gone, targetRoot: target });
    assert.equal(existsSync(join(target, GLB)), mine === EDITED);
  }
});

test("the resolver never merges or drops a binary sidecar whose bytes differ", () => {
  const root = makeTempDir("bin-resolve-");
  const gitRunner = () => {
    throw new Error("no git");
  };
  put(root, GLB, EDITED);
  put(root, `${GLB}.harness-new`, STOCK);
  const [row] = planSidecars({ root, gitRunner }).entries;
  assert.deepEqual([row.verdict, row.auto], ["MERGE", false]);
  put(root, `${GLB}.harness-new`, EDITED);
  const [same] = planSidecars({ root, gitRunner }).entries;
  assert.deepEqual([same.verdict, same.auto], ["NOOP", true]);
});

test("every shipped file with a stock hash that is not valid text has a known binary extension", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const opts = { root: REPO_ROOT };
  const fs = withOverlayFs(nodeFs, REPO_ROOT); // a dev-only file lives in the private overlay
  const unknown = [...shippedInScopePaths(opts), ...shippedCleanupPaths(opts)].filter((rel) => {
    const raw = fs.readFileSync(join(REPO_ROOT, rel));
    return !isBinaryPath(rel) && !Buffer.from(raw.toString("utf8")).equals(raw);
  });
  assert.deepEqual(unknown, [], "add the extension to lib/binary-files.mjs");
});
