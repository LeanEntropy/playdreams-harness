import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  captureProvenance,
  copySidecar,
  INPUTS,
  NOT_GAMEPLAY,
  ORIGINS,
  readSidecar,
  sha256File,
  stampCaptureSidecar,
} from "./capture-provenance.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const repo = () => {
  const root = makeTempDir("cap-prov-");
  mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"d".repeat(40)}\n`);
  return root;
};

test("the vocabulary: two axes, and which origins are never gameplay", () => {
  assert.deepEqual(ORIGINS, [
    "engine-capture",
    "render",
    "concept",
    "motion-reference",
    "device-import",
    "unknown",
  ]);
  assert.deepEqual(INPUTS, ["scripted", "live", "posed", "none"]);
  assert.deepEqual(NOT_GAMEPLAY, ["render", "concept", "motion-reference"]);
});

test("captureProvenance: origin, input, revision, input file, label and the PNG digest", () => {
  const root = repo();
  const png = join(root, "a.png");
  writeFileSync(png, "pixels");
  const p = captureProvenance({
    origin: "engine-capture",
    input: "scripted",
    inputFile: "inputs/run-a.json",
    label: "hook",
    root,
    pngPath: png,
  });
  assert.deepEqual(p, {
    origin: "engine-capture",
    input: "scripted",
    revision: "d".repeat(12),
    inputFile: "inputs/run-a.json",
    label: "hook",
    sha256: sha256File(png),
  });
  // An unknown value is never passed through as if it were a label.
  const q = captureProvenance({ origin: "gameplay!", input: "magic", root: makeTempDir("cp-") });
  assert.deepEqual(q, { origin: "unknown", input: "none", revision: null });
});

test("stampCaptureSidecar merges into an existing shot sidecar and copySidecar carries it", () => {
  const root = repo();
  const png = join(root, "s.png");
  writeFileSync(png, "pixels");
  writeFileSync(`${png}.json`, JSON.stringify({ shot: "hook", viewport: { width: 10 } }));
  const prov = stampCaptureSidecar(png, { origin: "engine-capture", input: "posed", root });
  const side = readSidecar(png);
  assert.equal(side.shot, "hook", "existing sidecar keys are kept");
  assert.deepEqual(side.provenance, prov);
  assert.equal(side.provenance.sha256, sha256File(png));
  const copy = join(root, "staged.png");
  writeFileSync(copy, readFileSync(png));
  assert.equal(copySidecar(png, copy), true);
  assert.deepEqual(readSidecar(copy).provenance, prov);
  assert.equal(copySidecar(join(root, "none.png"), copy), false);
});

test("a failed sidecar write warns and returns null — it never fails the capture", () => {
  const warned = [];
  const r = stampCaptureSidecar(
    join(makeTempDir("cp-"), "no", "such", "dir", "x.png"),
    { origin: "engine-capture" },
    { warn: (m) => warned.push(m) },
  );
  assert.equal(r, null);
  assert.match(warned[0], /no provenance sidecar/);
});
