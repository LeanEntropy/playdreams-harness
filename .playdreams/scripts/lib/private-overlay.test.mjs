import assert from "node:assert/strict";
import nodeFs, { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findPrivateOverlay, overlayPath, withOverlayFs } from "./private-overlay.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const OV = "harness-dev/private-overlay";

function put(root, rel, text = rel) {
  const p = join(root, ...rel.split("/"));
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
}

// A harness dev checkout: template manifest + dev marker + the overlay's marker.
function devCheckout() {
  const root = makeTempDir("private-overlay-");
  put(root, ".playdreams/template-manifest.json", "{}");
  put(root, "harness-dev/_harness-dev.md");
  put(root, "a/kept.md", "public");
  put(root, "a/both.md", "public both");
  put(root, `${OV}/overlay.json`, "{}");
  put(root, `${OV}/a/both.md`, "overlay both");
  put(root, `${OV}/a/extra.md`, "overlay extra");
  put(root, `${OV}/b/deep/only.md`, "overlay only");
  return root;
}

test("an installed game project with look-alike overlay dirs loads NO overlay", () => {
  const root = makeTempDir("private-overlay-game-");
  try {
    put(root, ".playdreams/template-manifest.json", "{}"); // installs carry the manifest
    put(root, "maint/private-overlay/overlay.json", "{}"); // a look-alike under another dir
    put(root, "maint/private-overlay/a/x.md", "injected");
    put(root, `${OV}/overlay.json`, "{}"); // even the real path, without the dev-repo marker
    put(root, `${OV}/a/x.md`, "injected");
    assert.equal(findPrivateOverlay(root), null);
    assert.equal(overlayPath(root, "a/x.md"), null);
    assert.equal(withOverlayFs(nodeFs, root), nodeFs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the dev marker alone is not enough: no template manifest, no overlay", () => {
  const root = devCheckout();
  try {
    rmSync(join(root, ".playdreams"), { recursive: true, force: true });
    assert.equal(findPrivateOverlay(root), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a dev checkout's overlay is found at its fixed path", () => {
  const root = devCheckout();
  try {
    assert.equal(findPrivateOverlay(root), join(root, "harness-dev", "private-overlay"));
    assert.equal(
      overlayPath(root, "a/extra.md"),
      join(root, "harness-dev", "private-overlay", "a", "extra.md"),
    );
    assert.equal(overlayPath(root, "a/kept.md"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads fall back to the mirror; the real file wins; listings are unions", () => {
  const root = devCheckout();
  try {
    const fs = withOverlayFs(nodeFs, root);
    assert.equal(fs.readFileSync(join(root, "a", "kept.md"), "utf8"), "public");
    assert.equal(fs.readFileSync(join(root, "a", "both.md"), "utf8"), "public both");
    assert.equal(fs.readFileSync(join(root, "a", "extra.md"), "utf8"), "overlay extra");
    assert.ok(fs.existsSync(join(root, "b", "deep", "only.md")));
    assert.ok(fs.statSync(join(root, "b")).isDirectory());
    assert.deepEqual(fs.readdirSync(join(root, "a")).sort(), ["both.md", "extra.md", "kept.md"]);
    const dirents = fs.readdirSync(root, { withFileTypes: true }).map((e) => e.name);
    assert.ok(dirents.includes("b") && dirents.includes("harness-dev"));
    assert.ok(!fs.existsSync(join(root, "a", "nope.md")));
    assert.deepEqual(readdirSync(join(root, "a")).sort(), ["both.md", "kept.md"], "disk untouched");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writes and paths outside the root pass straight through", () => {
  const root = devCheckout();
  const other = makeTempDir("private-overlay-out-");
  try {
    const fs = withOverlayFs(nodeFs, root);
    fs.copyFileSync(join(root, "a", "extra.md"), join(other, "extra.md"));
    assert.equal(nodeFs.readFileSync(join(other, "extra.md"), "utf8"), "overlay extra");
    assert.ok(!fs.existsSync(join(other, "a", "extra.md")));
    fs.writeFileSync(join(root, "a", "new.md"), "w");
    assert.equal(nodeFs.readFileSync(join(root, "a", "new.md"), "utf8"), "w");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});
