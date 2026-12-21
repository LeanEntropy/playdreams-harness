import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  adaptiveGeometry,
  areaResample,
  boxDownscale,
  checkAdaptiveLayers,
  composeAdaptiveBackground,
  composeAdaptiveForeground,
  contentBounds,
  coverCrop,
  flattenToRgb,
  parseArgs,
  placementPath,
  planShots,
  resolveSlotDims,
  sampleGroundColor,
  validateShotList,
} from "./marketing-shots.mjs";
import { encodePng } from "./png-codec.mjs";
import { gatherPresent } from "./store-deploy.mjs";
import { shotProvenanceItem } from "./store-shot-provenance.mjs";
import { evaluateChecklist, loadSpec, pngInfo } from "./store-spec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "marketing-shots.mjs");

// A flat-RGBA buffer of a solid colour (optionally translucent) at w×h.
function solid(width, height, [r, g, b, a] = [10, 120, 200, 255]) {
  const data = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return data;
}
const png = (w, h, rgba, colorType = 6) =>
  encodePng({ width: w, height: h, data: rgba, colorType });
const runCli = (args, project) =>
  spawnSync(process.execPath, [SCRIPT, ...args, "--project", project], {
    windowsHide: true,
    encoding: "utf8",
  });

// ---- pure image ops ---------------------------------------------------------
test("boxDownscale halves a 1024 master to 512 and preserves a solid colour", () => {
  const src = solid(8, 8, [40, 80, 120, 255]);
  const r = boxDownscale(src, 8, 8, 2);
  assert.equal(r.width, 4);
  assert.equal(r.height, 4);
  assert.deepEqual([r.data[0], r.data[1], r.data[2], r.data[3]], [40, 80, 120, 255]);
  assert.throws(() => boxDownscale(src, 8, 8, 3), /not divisible/);
});

test("coverCrop scales-to-cover then centre-crops to the target dims", () => {
  const src = solid(1536, 1024, [200, 30, 30, 255]);
  const r = coverCrop(src, 1536, 1024, 1024, 500);
  assert.equal(r.width, 1024);
  assert.equal(r.height, 500);
  // solid in -> solid out; centre pixel is the source colour
  const c = (500 / 2) * 1024 * 4 + (1024 / 2) * 4;
  assert.deepEqual([r.data[c], r.data[c + 1], r.data[c + 2]], [200, 30, 30]);
});

test("flattenToRgb composites over the background and forces alpha 255", () => {
  // half-transparent blue over white -> a lighter blue, fully opaque
  const src = solid(2, 2, [0, 0, 200, 128]);
  const flat = flattenToRgb(src, 2, 2, [255, 255, 255]);
  assert.equal(flat[3], 255);
  assert.ok(flat[0] > 100 && flat[2] > 200, "red lifted toward white, blue near source");
  // encoded as colorType 2 -> pngInfo reports NO alpha (the exact predicate validate applies)
  const info = pngInfo(png(2, 2, flat, 2));
  assert.equal(info.alpha, false);
  assert.throws(() => flattenToRgb(src, 4, 4), /w\*h\*4/);
});

// ---- the capture dimension per Apple device class is PINNED to Apple's live spec page -------
// Drift alarm. These literals are Apple's currently-published accepted sizes, largest-first per class
// (developer.apple.com/help/app-store-connect/reference/screenshot-specifications/, verified
// 2026-07-25). Apple accepts SEVERAL sizes per class; the harness captures at the LARGEST — the newest
// flagship's native resolution — so the store downscales rather than upscales. If Apple publishes a
// bigger size for a class, this test must go red and the spec must be updated, not the assertion.
test("Apple capture dims equal the class's largest currently-accepted size", () => {
  const apple = loadSpec("apple");
  const official = {
    iphone69: [1320, 2868],
    ipad13: [2064, 2752],
    iphone65: [1284, 2778],
  };
  for (const [cls, dims] of Object.entries(official)) {
    const d = resolveSlotDims(apple, cls);
    assert.deepEqual([d.width, d.height], dims, `${cls} capture dims`);
    // and the resolver picked it BY RULE (largest area), not by array position
    const sizes = apple.assets.find((a) => a.key === cls).sizes;
    const maxArea = Math.max(...sizes.map(([w, h]) => w * h));
    assert.equal(dims[0] * dims[1], maxArea, `${cls}: capture dim is the largest accepted size`);
  }
});

// ---- resolveSlotDims pulls from the REAL shipped spec (never hardcoded) ------
test("resolveSlotDims reads Apple device dims from the live spec + honours overrides", () => {
  const apple = loadSpec("apple");
  const iphone = resolveSlotDims(apple, "iphone69");
  const ipad = resolveSlotDims(apple, "ipad13");
  // derived from the spec's `sizes` by the largest-accepted rule, not a hardcoded literal
  const largest = (key) =>
    apple.assets
      .find((a) => a.key === key)
      .sizes.reduce((best, s) => (s[0] * s[1] > best[0] * best[1] ? s : best));
  assert.deepEqual([iphone.width, iphone.height], largest("iphone69"));
  assert.deepEqual([ipad.width, ipad.height], largest("ipad13"));
  // Play icon reads its fixed width/height; Play screenshots fall back to the portrait default
  const play = loadSpec("play");
  assert.deepEqual(resolveSlotDims(play, "icon"), { width: 512, height: 512, source: "spec-wh" });
  const shots = resolveSlotDims(play, "phoneScreenshots");
  assert.deepEqual([shots.width, shots.height], [1080, 2160]);
  assert.equal(shots.height / shots.width, 2.0); // aspect exactly at the spec ceiling
  const ov = resolveSlotDims(play, "phoneScreenshots", { phoneScreenshots: [1080, 1920] });
  assert.deepEqual([ov.width, ov.height, ov.source], [1080, 1920, "override"]);
});

// ---- placementPath matches gatherPresent byte-for-byte ----------------------
test("placementPath produces the exact tree gatherPresent reads", () => {
  const play = loadSpec("play");
  assert.equal(
    placementPath("play", play, "icon").file,
    "fastlane/metadata/android/en-US/images/icon.png",
  );
  assert.equal(
    placementPath("play", play, "featureGraphic").file,
    "fastlane/metadata/android/en-US/images/featureGraphic.png",
  );
  assert.equal(
    placementPath("play", play, "phoneScreenshots").dir,
    "fastlane/metadata/android/en-US/images/phoneScreenshots",
  );
  const apple = loadSpec("apple");
  assert.equal(
    placementPath("apple", apple, "iphone69").dir,
    "fastlane/screenshots/en-US/iphone69",
  );
  assert.equal(placementPath("apple", apple, "ipad13").dir, "fastlane/screenshots/en-US/ipad13");
  assert.throws(() => placementPath("apple", apple, "appIcon"), /ships in the binary/);
});

// ---- planShots over a fixture shot list --------------------------------------
const FIXTURE_SHOTS = {
  locale: "en-US",
  shots: [
    {
      id: "hook",
      scene: "res://scenes/Board.tscn",
      label: "hook",
      afterFrames: 30,
      benefit: "win",
    },
    { id: "combo", scene: "res://scenes/Board.tscn", label: "combo", afterFrames: 60 },
  ],
};

test("planShots resolves required slots with live dims + shot assignment", () => {
  const play = planShots(FIXTURE_SHOTS, loadSpec("play"));
  const byKey = Object.fromEntries(play.slots.map((s) => [s.key, s]));
  assert.equal(byKey.icon.kind, "derived");
  assert.equal(byKey.featureGraphic.kind, "derived");
  assert.equal(byKey.phoneScreenshots.kind, "screenshots");
  assert.equal(byKey.phoneScreenshots.shots.length, 2);
  assert.deepEqual(
    [byKey.phoneScreenshots.dims.width, byKey.phoneScreenshots.dims.height],
    [1080, 2160],
  );

  const apple = planShots(FIXTURE_SHOTS, loadSpec("apple"));
  const appleByKey = Object.fromEntries(apple.slots.map((s) => [s.key, s]));
  assert.equal(appleByKey.appIcon.kind, "in-binary");
  assert.equal(appleByKey.iphone69.kind, "screenshots");
  assert.equal(appleByKey.ipad13.kind, "screenshots");
});

test("validateShotList fails loudly on missing consumed fields", () => {
  assert.throws(() => validateShotList({ shots: [] }), /non-empty array/);
  assert.throws(() => validateShotList({ shots: [{ id: "a", scene: "s" }] }), /'label'/);
  assert.throws(
    () => validateShotList({ shots: [{ id: "a", scene: "s", label: "l", afterFrames: 1.5 }] }),
    /afterFrames must be an integer/,
  );
});

test("parseArgs reads the subcommand + flags", () => {
  const a = parseArgs(
    ["derive", "--icon", "m.png", "--feature-graphic", "f.png", "--store", "play"],
    "/cwd",
  );
  assert.equal(a.cmd, "derive");
  assert.equal(a.icon, "m.png");
  assert.equal(a.featureGraphic, "f.png");
  assert.equal(a.store, "play");
});

// ---- CLI smoke over a real mkdtemp tree with real files ---------------------
function seedProject(engine = "godot") {
  const tmp = makeTempDir("marketing-shots-");
  mkdirSync(join(tmp, ".playdreams"), { recursive: true });
  writeFileSync(join(tmp, ".playdreams", "config.json"), JSON.stringify({ engine, gameDir: "." }));
  return tmp;
}

test("derive + check + place produce the exact no-alpha fastlane tree (Play)", () => {
  const tmp = seedProject();
  try {
    // masters in art/marketing/ (as jen-generate-cli would write them)
    mkdirSync(join(tmp, "art", "marketing"), { recursive: true });
    writeFileSync(
      join(tmp, "art", "marketing", "icon-master.png"),
      png(1024, 1024, solid(1024, 1024, [30, 160, 90, 255])),
    );
    writeFileSync(
      join(tmp, "art", "marketing", "feature-master.png"),
      png(1536, 1024, solid(1536, 1024, [200, 60, 60, 255])),
    );
    // fabricate what `capture` stages: Godot RGBA frames at 1080x2160 (aspect 2.0)
    const shotDir = join(tmp, ".playdreams", "var", "dani", "shots", "play", "phoneScreenshots");
    mkdirSync(shotDir, { recursive: true });
    writeFileSync(
      join(shotDir, "01-hook.png"),
      png(1080, 2160, solid(1080, 2160, [20, 40, 80, 255])),
    );
    writeFileSync(
      join(shotDir, "02-combo.png"),
      png(1080, 2160, solid(1080, 2160, [80, 40, 20, 255])),
    );

    let r = runCli(
      [
        "derive",
        "--icon",
        "art/marketing/icon-master.png",
        "--feature-graphic",
        "art/marketing/feature-master.png",
        "--store",
        "play",
      ],
      tmp,
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);

    r = runCli(["check", "--store", "play"], tmp);
    assert.equal(r.status, 0, `check should pass on a valid staged set: ${r.stdout}`);

    r = runCli(["place", "--store", "play"], tmp);
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const imgs = join(tmp, "fastlane", "metadata", "android", "en-US", "images");
    const icon = pngInfo(readFileSync(join(imgs, "icon.png")));
    assert.deepEqual([icon.width, icon.height], [512, 512]);
    const fg = pngInfo(readFileSync(join(imgs, "featureGraphic.png")));
    assert.deepEqual([fg.width, fg.height, fg.alpha], [1024, 500, false]);
    const s1 = pngInfo(readFileSync(join(imgs, "phoneScreenshots", "1.png")));
    assert.deepEqual([s1.width, s1.height, s1.alpha], [1080, 2160, false]);
    assert.ok(existsSync(join(imgs, "phoneScreenshots", "2.png")));
    // place records each screenshot's provenance + final-bytes digest; these hand-made frames have
    // no capture sidecar, so the store check names them (a warning, never a block).
    const man = JSON.parse(
      readFileSync(join(tmp, ".playdreams", "var", "dani", "store-shot-provenance.json"), "utf8"),
    );
    const placedShot = man.files["fastlane/metadata/android/en-US/images/phoneScreenshots/1.png"];
    assert.equal(placedShot.provenance, null);
    assert.match(placedShot.source, /shots\/play\/phoneScreenshots\/01-hook\.png$/);

    // the placed tree is what gatherPresent reads -> a full Play checklist over text + these images is green
    const spec = loadSpec("play");
    const loc = join(tmp, "fastlane", "metadata", "android", "en-US");
    writeFileSync(join(loc, "title.txt"), "My Game");
    writeFileSync(join(loc, "short_description.txt"), "A cozy match");
    writeFileSync(join(loc, "full_description.txt"), "A full description.");
    const present = gatherPresent(spec, tmp);
    assert.equal(present.assets.phoneScreenshots.length, 2);
    const verdict = evaluateChecklist({ spec, flow: "new", present });
    assert.equal(verdict.summary.ready, true, JSON.stringify(verdict.summary.blocked));
    const prov = shotProvenanceItem({ spec, present, project: tmp });
    assert.equal(prov.status, "warn");
    assert.equal(prov.problems.length, 2);
    const withProv = evaluateChecklist({ spec, flow: "new", present, extraItems: [prov] });
    assert.equal(withProv.summary.ready, true, "a provenance warning never blocks");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("check catches a wrong-aspect screenshot and an RGBA feature graphic", () => {
  const tmp = seedProject();
  try {
    // a valid-count screenshot pair where one is 1080x2400 (aspect 2.22 > 2.0)
    const shotDir = join(tmp, ".playdreams", "var", "dani", "shots", "play", "phoneScreenshots");
    mkdirSync(shotDir, { recursive: true });
    writeFileSync(join(shotDir, "01.png"), png(1080, 2160, solid(1080, 2160), 2));
    writeFileSync(join(shotDir, "02.png"), png(1080, 2400, solid(1080, 2400), 2));
    // an RGBA (colorType 6) feature graphic — derived slot, alpha is final and forbidden
    const fgDir = join(tmp, ".playdreams", "var", "dani", "shots", "play", "featureGraphic");
    mkdirSync(fgDir, { recursive: true });
    writeFileSync(join(fgDir, "featureGraphic.png"), png(1024, 500, solid(1024, 500), 6));
    // an icon so the run is otherwise valid
    const icoDir = join(tmp, ".playdreams", "var", "dani", "shots", "play", "icon");
    mkdirSync(icoDir, { recursive: true });
    writeFileSync(join(icoDir, "icon.png"), png(512, 512, solid(512, 512), 6));

    const r = runCli(["check", "--store", "play"], tmp);
    assert.equal(r.status, 1, "check must reject");
    const rep = JSON.parse(r.stdout);
    assert.ok(
      rep.problems.some((p) => /phoneScreenshots.*aspect/.test(p)),
      rep.problems.join("|"),
    );
    assert.ok(
      rep.problems.some((p) => /featureGraphic.*alpha/.test(p)),
      rep.problems.join("|"),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("capture refuses a non-Godot engine (P1 is Godot-only)", () => {
  const tmp = seedProject("unity");
  try {
    // a minimal shot list so we get past the shot-list gate to the engine check
    const daniDir = join(tmp, ".playdreams", "var", "dani");
    mkdirSync(daniDir, { recursive: true });
    writeFileSync(join(daniDir, "shot-list.json"), JSON.stringify(FIXTURE_SHOTS));
    const r = runCli(["capture", "--store", "play"], tmp);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).status, "engine_unsupported");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("plan degrades gracefully when the shot list is absent", () => {
  const tmp = seedProject();
  try {
    const r = runCli(["plan", "--store", "play"], tmp);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).status, "shot_list_missing");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- Android adaptive icon --------------------------------------------------

// A square master with a distinct border ring so a viewport crop is detectable.
function master(size, [r, g, b] = [200, 60, 40]) {
  const d = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const edge = x < size * 0.1 || y < size * 0.1 || x > size * 0.9 || y > size * 0.9;
      d[s] = edge ? 255 : r;
      d[s + 1] = edge ? 255 : g;
      d[s + 2] = edge ? 255 : b;
      d[s + 3] = 255;
    }
  return d;
}

test("adaptiveGeometry: 432 px carries the documented 108/72/66 dp geometry", () => {
  const g = adaptiveGeometry(432);
  assert.equal(g.pxPerDp, 4);
  assert.equal(g.viewportPx, 288); // 72 dp — the only region ever composited
  assert.equal(g.safeZonePx, 264); // 66 dp — survives every OEM mask
  assert.equal(g.offsetPx, 72); // 18 dp reserved per side
  assert.equal(Number(g.viewportFraction.toFixed(4)), 0.6667);
  assert.equal(adaptiveGeometry(162).viewportPx, 108); // hdpi bucket
  assert.throws(() => adaptiveGeometry(500), /multiple of 18/);
});

test("composeAdaptiveForeground: master fills the viewport exactly, centred, transparent margin", () => {
  const fg = composeAdaptiveForeground(master(1024), 1024, 1024, 432);
  assert.equal(fg.width, 432);
  const box = contentBounds(fg.data, 432, 432);
  assert.deepEqual([box.x0, box.y0, box.x1, box.y1], [72, 72, 359, 359]);
  assert.equal(box.width, 288);
  assert.equal(fg.data[0 * 4 + 3], 0); // reserved band is transparent
});

test("checkAdaptiveLayers: the built pair passes and proves the master is unaltered", () => {
  const m = master(1024);
  const fg = composeAdaptiveForeground(m, 1024, 1024, 432);
  const bg = composeAdaptiveBackground(sampleGroundColor(m, 1024, 1024), 432);
  const res = checkAdaptiveLayers({
    foreground: { data: fg.data, width: 432, height: 432 },
    background: { data: bg.data, width: 432, height: 432 },
    master: { data: m, width: 1024, height: 1024 },
  });
  assert.equal(res.ok, true, JSON.stringify(res.findings));
  assert.equal(res.findings.filter((f) => f.severity === "fail").length, 0);
});

test("checkAdaptiveLayers: full-bleed foreground + identical layers is the shipped bug", () => {
  const bleed = solid(432, 432, [200, 60, 40, 255]);
  const res = checkAdaptiveLayers({
    foreground: { data: bleed, width: 432, height: 432 },
    background: { data: bleed, width: 432, height: 432 },
  });
  assert.equal(res.ok, false);
  const codes = res.findings.map((f) => f.code);
  assert.ok(codes.includes("layers_identical"));
  assert.ok(codes.includes("foreground_exceeds_viewport"));
});

test("checkAdaptiveLayers: an inset foreground floats, and a non-flat background is rejected", () => {
  const small = composeAdaptiveForeground(master(256), 256, 256, 432);
  // shrink the content to ~60% of the viewport by re-centring a half-size render
  const inset = Buffer.alloc(432 * 432 * 4);
  const half = areaResample(small.data, 432, 432, 160, 160);
  for (let y = 0; y < 160; y++)
    half.data.copy(inset, ((y + 136) * 432 + 136) * 4, y * 160 * 4, (y + 1) * 160 * 4);
  const gradient = Buffer.alloc(432 * 432 * 4);
  for (let i = 0; i < 432 * 432; i++) {
    gradient[i * 4] = i % 256;
    gradient[i * 4 + 3] = 255;
  }
  const res = checkAdaptiveLayers({
    foreground: { data: inset, width: 432, height: 432 },
    background: { data: gradient, width: 432, height: 432 },
  });
  assert.equal(res.ok, false);
  const codes = res.findings.map((f) => f.code);
  assert.ok(codes.includes("foreground_underfills_viewport"));
  assert.ok(codes.includes("background_not_flat"));
});

test("checkAdaptiveLayers: editing approved pixels is caught as master_altered", () => {
  const m = master(1024);
  const fg = composeAdaptiveForeground(m, 1024, 1024, 432);
  fg.data[(200 * 432 + 200) * 4] ^= 0xff; // one 'defensible' tweak inside the viewport
  const bg = composeAdaptiveBackground([10, 10, 10], 432);
  const res = checkAdaptiveLayers({
    foreground: { data: fg.data, width: 432, height: 432 },
    background: { data: bg.data, width: 432, height: 432 },
    master: { data: m, width: 1024, height: 1024 },
  });
  assert.equal(res.ok, false);
  assert.ok(res.findings.some((f) => f.code === "master_altered"));
});

test("checkAdaptiveLayers: a coloured monochrome layer is rejected", () => {
  const m = master(1024);
  const fg = composeAdaptiveForeground(m, 1024, 1024, 432);
  const bg = composeAdaptiveBackground([10, 10, 10], 432);
  const res = checkAdaptiveLayers({
    foreground: { data: fg.data, width: 432, height: 432 },
    background: { data: bg.data, width: 432, height: 432 },
    monochrome: { data: master(432), width: 432, height: 432 },
  });
  assert.ok(res.findings.some((f) => f.code === "monochrome_not_single_colour"));
});

test("adaptive build -> check round-trips through the CLI", () => {
  const tmp = makeTempDir("adaptive-");
  try {
    mkdirSync(join(tmp, "art", "marketing"), { recursive: true });
    const src = join(tmp, "art", "marketing", "icon-master.png");
    writeFileSync(src, png(512, 512, master(512)));
    const b = runCli(["adaptive", "build", "--icon", "art/marketing/icon-master.png"], tmp);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    const built = JSON.parse(b.stdout);
    assert.equal(built.geometry.viewportPx, 288);
    assert.ok(existsSync(join(tmp, built.foreground)));
    assert.ok(existsSync(join(tmp, built.background)));
    const c = runCli(
      [
        "adaptive",
        "check",
        "--foreground",
        built.foreground,
        "--background",
        built.background,
        "--icon",
        "art/marketing/icon-master.png",
      ],
      tmp,
    );
    assert.equal(c.status, 0, c.stdout + c.stderr);
    assert.equal(JSON.parse(c.stdout).ok, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
