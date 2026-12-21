// @policy-test
// Static writer coverage (plan 2026-11-18 §9.3, Task 10): every fs write in the art writer modules
// takes its path from the write-root resolver, safeRepoPath({ out: true }) or a studio-home path
// helper — or says, in a `// write-root:` annotation, which caller routes it. Store-only writers
// (the importer, the capture) may use store path helpers only. A planted unrouted write fails.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { STORE_SOURCES, scanSource } from "./lib/art-write-scan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const list = (dir, re) =>
  readdirSync(join(HERE, dir))
    .filter((f) => re.test(f) && !f.endsWith(".test.mjs"))
    .map((f) => (dir === "." ? f : `${dir}/${f}`));

// The art writer modules (§9.3), by the same globs the plan names.
const WRITERS = [
  ...list(".", /^art-gen.*\.mjs$/),
  ...list(".", /^art-registry-record.*\.mjs$/),
  "art-provenance-harvest.mjs", // the home's harvest and ref blobs (Task 14)
  ...list("playdreams-mcp", /^actions-art.*\.mjs$/),
  "playdreams-mcp/actions-studio-sprites.mjs",
  "sprite-studio-api-export.mjs",
  "sprite-studio-api-open.mjs",
  "sprite-studio-open-sheet.mjs",
  ...list(".", /^sprite-studio-export-.*\.mjs$/),
  ...list(".", /^jen-generate.*\.mjs$/),
  "jen-video-to-frames.mjs",
  "jen-frames-atlas.mjs",
  "jen-remove-bg.mjs",
  "jen-make-tileable.mjs", // CLI entry routes --out / --json through cliWritePath
  "jen-contact-sheet.mjs",
  "jen-fetch-web.mjs",
  "art-import-version.mjs", // the new import module (Task 11)
  "sprite-record-io.mjs", // sprite bundles (plan 2026-11-20 S1)
  "sprite-record-workspace.mjs", // sprite save / adopt (plan 2026-11-20 S6), through saveSprite
  "sprite-studio-api-sprite.mjs",
  "sprite-record-clip-state.mjs", // add a state from a clip (S7), through saveFromStore
  "sprite-record-clip-resample.mjs", // re-sample in place (S8), through saveFromStore
  "art-delete.mjs", // delete into the trash (plan 2026-11-20 D1)
  "art-trash.mjs",
  "art-trash-io.mjs",
];
const STORE_WRITERS = [
  ...list(".", /^sprite-studio-import.*\.mjs$/),
  "sprite-studio-capture.mjs",
  // Per-checkout selection state (Task 13): state files inside the store only.
  "sprite-studio-checkout-state.mjs",
  // A linked checkout's content-addressed clean sets and the shared rebuild (Task 13 follow-up).
  "sprite-studio-clean-sets.mjs",
  "sprite-studio-clean-rebuild.mjs",
];
// Store modules receive the store's paths(root) as `p` from their caller; each allowance argued.
const STORE_ALLOW = new Map([
  ["sprite-studio-import.mjs", new Map([["p", "importClip passes paths(root) of the store"]])],
]);

const read = (rel) => readFileSync(join(HERE, rel), "utf8");
const show = (rel, v) => v.map((x) => `${rel}:${x.line} ${x.call}(${x.dest})`);

test("the writer lists cover every module group the plan names", () => {
  for (const must of [
    "art-gen-job.mjs",
    "art-gen-deliver.mjs",
    "art-registry-record.mjs",
    "art-registry-record-build.mjs",
    "playdreams-mcp/actions-art-records.mjs",
    "sprite-studio-export-godot.mjs",
    "sprite-studio-export-unity.mjs",
    "sprite-studio-export-phaser.mjs",
    "jen-generate-cli.mjs",
  ])
    assert.ok(WRITERS.includes(must), must);
  assert.ok(STORE_WRITERS.includes("sprite-studio-import.mjs"));
});

test("every fs write in the art writer modules is routed", () => {
  const bad = WRITERS.flatMap((rel) => show(rel, scanSource(read(rel))));
  assert.deepEqual(
    bad,
    [],
    "route each write through art-write-root.mjs (or annotate who routes it)",
  );
});

test("store-only writers write through store path helpers only", () => {
  const bad = STORE_WRITERS.flatMap((rel) =>
    show(rel, scanSource(read(rel), { sources: STORE_SOURCES, allow: STORE_ALLOW.get(rel) })),
  );
  assert.deepEqual(bad, []);
});

test("the scan fails a planted unrouted write and passes routed or annotated ones", () => {
  const planted = [
    'import { writeFileSync } from "node:fs";',
    "export function save(root, rel, bytes) {",
    "  const abs = join(root, rel);",
    "  writeFileSync(abs, bytes);",
    "}",
  ].join("\n");
  assert.equal(scanSource(planted).length, 1);
  assert.equal(
    scanSource(planted.replace("join(root, rel)", "resolveWritePath(target, rel)")).length,
    0,
  );
  assert.equal(
    scanSource(planted.replace("bytes);", "bytes); // write-root: caller routes abs")).length,
    0,
  );
  assert.equal(
    scanSource("copyFileSync(paths(store).imageFile(i), join(repoRoot, out));").length,
    1,
  );
  assert.equal(scanSource('const d = safeRepoPath(r, o, "--out");\nmkdirSync(d);').length, 1);
  assert.equal(
    scanSource('const d = safeRepoPath(r, o, "--out", { out: true });\nmkdirSync(d);').length,
    0,
  );
});
