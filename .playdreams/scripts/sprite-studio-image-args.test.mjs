import assert from "node:assert/strict";
import { test } from "node:test";
import { buildImageArgv, composePrompt, promptSha256 } from "./sprite-studio-image-args.mjs";

const BASE = {
  prompt: "a squat green goblin, leather jerkin, notched ear, side view",
  descriptor: "squat green goblin, leather jerkin",
  styleNotes: "flat cel shading, no gradients",
  outPath: "/store/tmp/abc.png",
  backend: "openai",
  model: "gpt-image-2.5-flare",
  size: "1024x1024",
  quality: "high",
  assetType: "character",
  background: "transparent",
  artDirectionPath: ".playdreams/var/jen/art-direction.json",
  label: "goblin:r-003",
  refs: [],
  seed: null,
  dryRun: false,
};

// biome-ignore lint/suspicious/noShadowRestrictedNames: matches the brief's test verbatim
const valueOf = (argv, flag) => argv[argv.indexOf(flag) + 1];

test("composePrompt appends the identity descriptor and style notes, skipping empties", () => {
  assert.equal(
    composePrompt({ prompt: "a goblin", descriptor: "green, squat", styleNotes: "flat cel" }),
    "a goblin. green, squat. flat cel",
  );
  assert.equal(composePrompt({ prompt: "a goblin", descriptor: "", styleNotes: "" }), "a goblin");
});

test("a plain generation composes every documented flag", () => {
  const argv = buildImageArgv(BASE);
  assert.equal(valueOf(argv, "--prompt"), composePrompt(BASE));
  assert.equal(valueOf(argv, "--out"), "/store/tmp/abc.png");
  assert.equal(valueOf(argv, "--backend"), "openai");
  assert.equal(valueOf(argv, "--model"), "gpt-image-2.5-flare");
  assert.equal(valueOf(argv, "--size"), "1024x1024");
  assert.equal(valueOf(argv, "--quality"), "high");
  assert.equal(valueOf(argv, "--asset-type"), "character");
  assert.equal(valueOf(argv, "--background"), "transparent");
  assert.equal(valueOf(argv, "--output-format"), "png");
  assert.equal(valueOf(argv, "--art-direction"), ".playdreams/var/jen/art-direction.json");
  assert.equal(valueOf(argv, "--label"), "goblin:r-003");
  assert.equal(argv.includes("--seed"), false);
  assert.equal(argv.includes("--dry-run"), false);
  assert.equal(
    argv.includes("--allow-unpriced-spend"),
    false,
    "the page has no unpriced escape hatch",
  );
});

test("transparent may pair only with png, and png is set for it automatically", () => {
  assert.equal(
    buildImageArgv({ ...BASE, outputFormat: undefined }).includes("--output-format"),
    true,
  );
  assert.throws(
    () => buildImageArgv({ ...BASE, background: "transparent", outputFormat: "jpeg" }),
    (e) => e.code === "BAD_FIELD" && /only png/i.test(e.message),
  );
  const opaque = buildImageArgv({ ...BASE, background: "opaque" });
  assert.equal(valueOf(opaque, "--background"), "opaque");
});

test("a turnaround edit passes --ref as role:path and only to a ref-capable backend", () => {
  const chained = buildImageArgv({
    ...BASE,
    refs: [{ role: "character", path: "/store/goblin/references/r-002.png" }],
  });
  assert.equal(valueOf(chained, "--ref"), "character:/store/goblin/references/r-002.png");
  assert.throws(
    () =>
      buildImageArgv({
        ...BASE,
        backend: "runcomfy",
        model: "blackforestlabs/flux-2/dev/text-to-image",
        refs: [{ role: "character", path: "/x.png" }],
      }),
    (e) => e.code === "BAD_FIELD" && /openai|google/.test(e.message),
  );
});

test("invalid enum values are refused before a process is spawned", () => {
  assert.throws(
    () => buildImageArgv({ ...BASE, size: "512x512" }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => buildImageArgv({ ...BASE, quality: "ultra" }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => buildImageArgv({ ...BASE, assetType: "hero-shot" }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => buildImageArgv({ ...BASE, prompt: "" }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => buildImageArgv({ ...BASE, refs: [{ role: "wombat", path: "/x.png" }] }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("the canonical asset-type vocabulary is wider than the brief's shortlist", () => {
  const portrait = buildImageArgv({ ...BASE, assetType: "portrait" });
  assert.equal(valueOf(portrait, "--asset-type"), "portrait");
  const uiPanel = buildImageArgv({ ...BASE, assetType: "ui_panel" });
  assert.equal(valueOf(uiPanel, "--asset-type"), "ui_panel");
});

test("an opaque background with an invalid output format is refused before a process is spawned", () => {
  assert.throws(
    () => buildImageArgv({ ...BASE, background: "opaque", outputFormat: "bmp" }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("optional flags appear only when set, and --dry-run is what the cost preview uses", () => {
  const argv = buildImageArgv({ ...BASE, seed: 41, dryRun: true });
  assert.equal(valueOf(argv, "--seed"), "41");
  assert.equal(argv.includes("--dry-run"), true);
  const noArt = buildImageArgv({ ...BASE, artDirectionPath: null });
  assert.equal(noArt.includes("--art-direction"), false, "generation still works unstyled");
});

test("promptSha256 hashes the COMPOSED prompt so provenance matches what was sent", () => {
  const h = promptSha256(composePrompt(BASE));
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, promptSha256(composePrompt({ ...BASE, prompt: "different" })));
});

test("a RunComfy edit model takes refs up to its own maxRefs, and requires at least one", () => {
  const FLUX3 = { ...BASE, backend: "runcomfy", model: "blackforestlabs/flux-3/image-edit" };
  const ref = (i) => ({ role: "character", path: `/r${i}.png` });
  const argv = buildImageArgv({ ...FLUX3, refs: [ref(1), ref(2)] });
  assert.deepEqual(
    argv.filter((_, i) => argv[i - 1] === "--ref"),
    ["character:/r1.png", "character:/r2.png"],
  );
  assert.throws(
    () => buildImageArgv({ ...FLUX3, refs: Array.from({ length: 11 }, (_, i) => ref(i)) }),
    (e) => e.code === "BAD_FIELD" && /at most 10/.test(e.message),
  );
  assert.throws(
    () => buildImageArgv({ ...FLUX3, refs: [] }),
    (e) => e.code === "BAD_FIELD" && /at least one/.test(e.message),
  );
  assert.throws(
    () => buildImageArgv({ ...BASE, refs: Array.from({ length: 17 }, (_, i) => ref(i)) }),
    (e) => e.code === "BAD_FIELD" && /at most 16/.test(e.message),
  );
});
