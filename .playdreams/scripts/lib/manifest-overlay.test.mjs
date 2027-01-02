import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readManifestOverlay, withManifestOverlay } from "./manifest-overlay.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const BASE = { schemaVersion: 1, managed: { directories: ["a/"], files: ["x.md"], groups: [] } };

function put(root, rel, text) {
  const p = join(root, ...rel.split("/"));
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
}

// A dev checkout (lib/private-overlay.mjs): template manifest + dev marker + the overlay manifest.
function devCheckout(overlayText) {
  const root = makeTempDir("manifest-overlay-");
  put(root, ".playdreams/template-manifest.json", "{}");
  put(root, "harness-dev/_harness-dev.md", "");
  put(root, "harness-dev/private-overlay/overlay.json", overlayText);
  return root;
}

test("no overlay (the public tree): the manifest is returned untouched", () => {
  const root = makeTempDir("manifest-overlay-");
  try {
    assert.deepEqual(readManifestOverlay(root), { directories: [], files: [] });
    assert.equal(withManifestOverlay(BASE, root), BASE);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an overlay merges its directories and files, de-duplicated, keeping other keys", () => {
  const root = devCheckout(
    JSON.stringify({ managed: { directories: ["b/", "a/"], files: ["y.md", 7] } }),
  );
  try {
    const m = withManifestOverlay(BASE, root);
    assert.deepEqual(m.managed.directories, ["a/", "b/"]);
    assert.deepEqual(m.managed.files, ["x.md", "y.md"]);
    assert.deepEqual(m.managed.groups, []);
    assert.deepEqual(BASE.managed.files, ["x.md"], "the input is not mutated");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an overlay manifest outside a dev checkout is ignored", () => {
  const root = devCheckout(JSON.stringify({ managed: { files: ["y.md"] } }));
  try {
    rmSync(join(root, "harness-dev", "_harness-dev.md"));
    assert.equal(withManifestOverlay(BASE, root), BASE);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unreadable overlay is ignored, never thrown", () => {
  const root = devCheckout("{not json");
  try {
    assert.equal(withManifestOverlay(BASE, root), BASE);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
