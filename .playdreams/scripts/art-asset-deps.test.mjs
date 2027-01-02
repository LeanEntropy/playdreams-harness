import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assetDeps, presentationRev } from "./art-asset-deps.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

function put(root, rel, body) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
}

function checkout(files) {
  const root = makeTempDir("art-deps-");
  for (const [rel, body] of Object.entries(files)) put(root, rel, body);
  return root;
}

test("assetDeps finds .import, .meta and same-stem sheet metadata", () => {
  const root = checkout({
    "art/hero.png": "img",
    "art/hero.png.import": "godot",
    "art/hero.png.meta": "unity",
    "art/hero.json": "{}",
    "art/hero.atlas": "atlas",
    "art/hero.tres": "tres",
    "art/hero.plist": "plist",
    "art/hero_run.json": "not same stem",
    "art/other.png.import": "other",
  });
  const deps = assetDeps(root, "art/hero.png");
  assert.deepEqual(
    deps.map((d) => d.rel),
    [
      "art/hero.atlas",
      "art/hero.json",
      "art/hero.plist",
      "art/hero.png.import",
      "art/hero.png.meta",
      "art/hero.tres",
    ],
  );
  assert.equal(deps.find((d) => d.rel === "art/hero.json").sha256, sha("{}"));
});

test("assetDeps returns nothing for an asset without dependencies", () => {
  const root = checkout({ "art/a.png": "img" });
  assert.deepEqual(assetDeps(root, "art/a.png"), []);
});

test("assetDeps lists present set members, never the asset itself", () => {
  const root = checkout({ "set/f1.png": "1", "set/f2.png": "2", "set/f3.png": "3" });
  const deps = assetDeps(root, "set/f1.png", {
    members: ["set/f1.png", "set\\f2.png", "set/f3.png", "set/missing.png"],
  });
  assert.deepEqual(
    deps.map((d) => [d.rel, d.sha256]),
    [
      ["set/f2.png", sha("2")],
      ["set/f3.png", sha("3")],
    ],
  );
});

test("assetDeps finds nothing outside the checkout", () => {
  const parent = makeTempDir("art-deps-out-");
  const root = join(parent, "wt");
  put(root, "a.png", "img");
  put(parent, "secret.png", "outside");
  put(parent, "wt-other/a.png", "outside");
  const deps = assetDeps(root, "a.png", {
    members: ["../secret.png", join(parent, "secret.png"), "../wt-other/a.png"],
  });
  assert.deepEqual(deps, []);
  assert.throws(() => assetDeps(root, "../secret.png"), /outside the checkout/);
});

test("assetDeps ignores a sidecar that is a symlink out of the checkout", (t) => {
  const parent = makeTempDir("art-deps-link-");
  const root = join(parent, "wt");
  put(root, "a.png", "img");
  put(parent, "outside.json", "{}");
  try {
    symlinkSync(join(parent, "outside.json"), join(root, "a.json"));
  } catch {
    t.skip("symlinks not permitted on this box");
    return;
  }
  assert.deepEqual(assetDeps(root, "a.png"), []);
});

test("presentationRev moves on a dependency-only edit, image unchanged", () => {
  const img = sha("img");
  const base = checkout({
    "a.png": "img",
    "a.png.import": "v1",
    "a.json": "{}",
    "s/m1.png": "1",
  });
  const rev0 = presentationRev(img, assetDeps(base, "a.png", { members: ["s/m1.png"] }));
  assert.match(rev0, /^[0-9a-f]{64}$/);
  const rev = (files) => {
    const root = checkout({ "a.png": "img", ...files });
    return presentationRev(img, assetDeps(root, "a.png", { members: ["s/m1.png"] }));
  };
  assert.equal(rev({ "a.png.import": "v1", "a.json": "{}", "s/m1.png": "1" }), rev0);
  assert.notEqual(rev({ "a.png.import": "v2", "a.json": "{}", "s/m1.png": "1" }), rev0);
  assert.notEqual(rev({ "a.png.import": "v1", "a.json": "{ }", "s/m1.png": "1" }), rev0);
  assert.notEqual(rev({ "a.png.import": "v1", "a.json": "{}", "s/m1.png": "2" }), rev0);
  assert.notEqual(rev({ "a.png.import": "v1", "a.json": "{}" }), rev0);
});

test("presentationRev is order-independent and differs from a bare image", () => {
  const deps = [
    { rel: "b.json", sha256: sha("b") },
    { rel: "a.png.import", sha256: sha("a") },
  ];
  assert.equal(presentationRev("x", deps), presentationRev("x", [...deps].reverse()));
  assert.notEqual(presentationRev("x", deps), presentationRev("x", []));
  assert.notEqual(presentationRev("x", []), presentationRev("y", []));
});
