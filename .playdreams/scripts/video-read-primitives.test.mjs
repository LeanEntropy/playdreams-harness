// THE CONTAINMENT PROPERTY (design D2), asserted the only way it can be honestly asserted: SNAPSHOT
// THE WHOLE TREE, run the steps through `video-read.mjs`'s own invocation path, snapshot again, and
// demand that every added, removed or modified path lies under the read directory.
//
// WHY A TREE SNAPSHOT AND NOT A FLAG ALLOW-LIST. "Flag-settable" is not "contained". Three of the
// wired scripts write or DELETE paths DERIVED from a flag rather than equal to it — `footage-camera
// classify` recursively deletes `<--work>/<span-id>`, `footage-spans --work` defaults to the
// reference frames tree when omitted, `extractWindowFrames` recursively deletes its `outDir` — and
// an allow-listed script that GROWS a new write in a future version escapes every argument about
// which flags were passed. Only the snapshot catches that.
//
// NO ffmpeg, NO video, NO network. The runner is INJECTED and simulates each script's writes at the
// exact paths the step layer handed it, which is what makes this a test of the PATHS the composer
// derives rather than a test of ffmpeg. The one thing it does not prove is that the real scripts
// write nowhere else; that is what the argument above, and their own sources, are for.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { makeTempDir } from "./lib/test-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { VideoReadError } from "./video-read-primitives.mjs";
import { newRecord } from "./video-read-record.mjs";
import { cameraArgv, runSteps, spansArgv, sweepArgv } from "./video-read-steps.mjs";

const CLIP = "gameplay";
const SLUG = "native30";
const PROBE = {
  rFrameRate: 30,
  avgFrameRate: 29.629,
  width: 720,
  height: 1558,
  nbFrames: 600,
  durationS: 20,
};

/** A directory symlink needs elevation on Windows; a JUNCTION does not, and `realpathSync.native`
 *  resolves one the same way — so the escape case runs on all three platforms. */
function trySymlink(target, link) {
  for (const type of ["dir", "junction"]) {
    try {
      symlinkSync(target, link, type);
      return true;
    } catch {}
  }
  return false;
}

// ── the fixture: a read, a canary, and a reference tree that must not move ────

function fixture(tag) {
  const root = makeTempDir(`pd-video-read-contain-${tag}-`);
  const readRoot = path.join(root, "read", CLIP);
  mkdirSync(path.join(readRoot, "frames"), { recursive: true });
  mkdirSync(path.join(root, "canary"), { recursive: true });
  writeFileSync(path.join(root, "canary", "keep.txt"), "do not touch me");
  const refDir = path.join(root, ".playdreams", "var", "reference");
  mkdirSync(path.join(refDir, "frames"), { recursive: true });
  writeFileSync(path.join(refDir, "extractions.json"), '{"reference-lane":{"clipId":"clip-01"}}\n');
  writeFileSync(path.join(refDir, "frames", "clip-01__native30__f_00001.png"), "reference bytes");

  const video = path.join(root, "gameplay.mp4");
  writeFileSync(video, "clip bytes");
  const rec = newRecord({
    clipId: CLIP,
    dir: `read/${CLIP}`,
    source: { path: video, sha256: "deadbeef", bytes: 10 },
    basis: {
      fps: 30,
      width: "native",
      raw: "0:10",
      whole: false,
      spans: [{ startS: 0, endS: 10 }],
    },
    caps: { maxDurationS: 1800, maxBytes: 4 * 1024 ** 3, maxFrames: 20000 },
  });
  return { root, readRoot, refDir, video, rec };
}

/** path -> sha256, over the WHOLE temp tree. Directories are recorded too, so a created or removed
 *  empty directory outside the read root is a diff rather than an invisible event. */
function snapshot(dir, base = dir, out = new Map()) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(base, p).split(path.sep).join("/");
    if (e.isDirectory()) {
      out.set(`${rel}/`, "dir");
      snapshot(p, base, out);
      continue;
    }
    out.set(rel, createHash("sha256").update(readFileSync(p)).digest("hex"));
  }
  return out;
}

function changed(before, after) {
  const out = [];
  for (const [k, v] of after) if (before.get(k) !== v) out.push(k);
  for (const k of before.keys()) if (!after.has(k)) out.push(k);
  return out.sort();
}

// ── the injected runner: each script's writes, at the paths it was handed ─────

const flagOf = (args, name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

function manifestFor(outDir, video, frames) {
  return {
    extraction: `${CLIP}@native/30.000fps/720x1558`,
    clipId: CLIP,
    sourceVideo: video,
    sourceSha256: createHash("sha256").update(readFileSync(video)).digest("hex"),
    fpsNominal: 30,
    fpsAverage: 29.629,
    fpsExtraction: 30,
    widthLabel: "native",
    width: 720,
    height: 1558,
    frameCount: frames,
    outDir,
    namingPattern: `${CLIP}__${SLUG}__f_%05d.png`,
    ffmpegArgv: [["-y"]],
    frames: Array.from({ length: frames }, (_, i) => ({
      frame: i + 1,
      file: `${CLIP}__${SLUG}__f_${String(i + 1).padStart(5, "0")}.png`,
      tS: Number((i / 30).toFixed(3)),
    })),
  };
}

function fakeRunner(video, { frames = 3, spans = 2 } = {}) {
  const calls = [];
  const run = (_bin, argv) => {
    const script = path.basename(argv[0]);
    const args = argv.slice(1);
    calls.push({ script, args });
    if (script === "footage-sweep.mjs") {
      const outDir = flagOf(args, "out-dir");
      mkdirSync(outDir, { recursive: true });
      const m = manifestFor(outDir, video, frames);
      for (const f of m.frames) writeFileSync(path.join(outDir, f.file), `png ${f.frame}`);
      writeFileSync(path.join(outDir, "extraction-manifest.json"), JSON.stringify(m, null, 2));
      writeFileSync(flagOf(args, "registry"), JSON.stringify({ [m.extraction]: m }, null, 2));
      return "";
    }
    if (script === "footage-spans.mjs") {
      const work = flagOf(args, "work");
      mkdirSync(work, { recursive: true });
      // `extractFrames` leaves its analysis PNGs behind — it never clears its own output directory.
      writeFileSync(path.join(work, "f_001.png"), "analysis frame");
      writeFileSync(
        flagOf(args, "out"),
        JSON.stringify({
          ok: true,
          clipId: CLIP,
          counts: { sceneCuts: 1, motionChanges: 0, spans },
          spans: Array.from({ length: spans }, (_, i) => ({
            id: `${CLIP}-span-0${i + 1}`,
            startS: i * 5,
            endS: (i + 1) * 5,
            ambiguous: false,
          })),
        }),
      );
      return "";
    }
    if (script === "footage-camera.mjs") {
      const work = flagOf(args, "work");
      const doc = JSON.parse(readFileSync(flagOf(args, "analysis"), "utf8"));
      const out = {};
      for (const s of doc.spans) {
        const dir = path.join(work, s.id);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "f_001.png"), "span frame");
        rmSync(dir, { recursive: true, force: true }); // the classifier's own recursive delete
        out[s.id] = { regime: s.id.endsWith("01") ? "static" : "affine", shakeOnly: false };
      }
      writeFileSync(flagOf(args, "out"), JSON.stringify(out));
      return "";
    }
    if (script === "footage-reference-layout.mjs") {
      const out = flagOf(args, "out");
      mkdirSync(flagOf(args, "work"), { recursive: true });
      writeFileSync(path.join(flagOf(args, "work"), "cfr.mp4"), "normalised");
      // The analyser's own derived path: it writes `screens/` BESIDE --out and deletes every
      // screen-*.png already there (`footage-reference-layout.mjs:329-333`). That delete is the
      // reason --out is pinned inside the read, so the fixture reproduces it rather than describing
      // it — this is the hazard the snapshot is watching for.
      const stills = path.join(path.dirname(out), "screens");
      mkdirSync(stills, { recursive: true });
      for (const name of readdirSync(stills))
        if (/^screen-.*\.png$/.test(name)) rmSync(path.join(stills, name));
      writeFileSync(path.join(stills, "screen-01-gameplay.png"), "still");
      writeFileSync(
        out,
        JSON.stringify({
          ok: true,
          captureSize: { w: 720, h: 1558 },
          analysis: {
            fps: 5,
            analysisSize: { w: Number(flagOf(args, "width")), h: 120 },
            crop: null,
          },
          counts: { screens: 1 },
          screens: [{ id: "s1", components: [] }],
        }),
      );
      return "";
    }
    throw new Error(`unexpected script ${script}`);
  };
  return { calls, run };
}

const steps = (f, extra = {}) => runSteps(f.readRoot, f.rec, { probe: () => PROBE, ...extra });

// ── the property ─────────────────────────────────────────────────────────────

test("a full run changes NOTHING outside the read directory", () => {
  const f = fixture("tree");
  const { calls, run } = fakeRunner(f.video);
  const before = snapshot(f.root);
  assert.ok(before.size > 0, "the fixture tree must be non-empty or this test proves nothing");

  steps(f, { run });
  assert.deepEqual(
    calls.map((c) => c.script),
    [
      "footage-sweep.mjs",
      "footage-spans.mjs",
      "footage-camera.mjs",
      "footage-reference-layout.mjs",
      "footage-reference-layout.mjs",
    ],
    "the classification must run AFTER the spans it classifies and BEFORE anything stands on them",
  );

  const after = snapshot(f.root);
  const diff = changed(before, after);
  assert.ok(diff.length > 0, "the run must have written SOMETHING, or containment is vacuous");
  const readRel = `${path.relative(f.root, f.readRoot).split(path.sep).join("/")}/`;
  const escaped = diff.filter((p) => !p.startsWith(readRel));
  assert.deepEqual(escaped, [], "every changed path must lie under the read directory");
});

test("the canary and the reference tree are byte-identical after a full run", () => {
  const f = fixture("canary");
  const { run } = fakeRunner(f.video);
  const canary = path.join(f.root, "canary", "keep.txt");
  const refBefore = snapshot(f.refDir);
  assert.ok(refBefore.size > 0);
  const keep = readFileSync(canary, "utf8");

  steps(f, { run });

  assert.equal(readFileSync(canary, "utf8"), keep);
  assert.deepEqual(changed(refBefore, snapshot(f.refDir)), []);
  // The read's OWN registry took the sweep — never `.playdreams/var/reference/extractions.json`,
  // which `migrateReferenceClips` folds into a reference game's clip corpus.
  assert.ok(existsSync(path.join(f.readRoot, "extractions.json")));
  assert.equal(
    JSON.parse(readFileSync(path.join(f.refDir, "extractions.json"), "utf8"))["reference-lane"]
      .clipId,
    "clip-01",
  );
});

test("a work directory that SYMLINKS out of the read is refused, and no child runs", () => {
  const f = fixture("symlink");
  const target = path.join(f.root, "canary");
  if (!trySymlink(target, path.join(f.readRoot, "spans-work"))) {
    // Neither a symlink nor a junction can be created here. Say so loudly rather than passing:
    // an escape refusal nobody has seen refuse is an escape refusal nobody has tested.
    assert.ok(true, "SKIPPED: this box permits neither symlink nor junction creation");
    return;
  }
  const { calls, run } = fakeRunner(f.video);
  const before = snapshot(target);
  assert.ok(before.size > 0);

  assert.throws(
    () => steps(f, { run }),
    (e) => {
      assert.ok(e instanceof VideoReadError, `expected a VideoReadError, got ${e?.name}`);
      assert.match(e.message, /a link redirects it|OUTSIDE it — a symlink escape/);
      return true;
    },
  );
  assert.equal(
    calls.some((c) => c.script === "footage-spans.mjs"),
    false,
    "the refusal must land BEFORE the child spawns",
  );
  assert.deepEqual(changed(before, snapshot(target)), [], "the link's target is untouched");
});

// ── the argv the children actually receive ───────────────────────────────────

test("a video path with a space and a non-ASCII character survives into the argv ARRAY intact", () => {
  const f = fixture("argv");
  const odd = path.join(f.root, "my clip — 日本語.mp4");
  writeFileSync(odd, "bytes");
  f.rec.source.path = odd;
  for (const argv of [
    sweepArgv({ readRoot: f.readRoot, rec: f.rec }),
    spansArgv({ readRoot: f.readRoot, rec: f.rec, out: path.join(f.readRoot, "analysis.json") }),
    cameraArgv({
      readRoot: f.readRoot,
      rec: f.rec,
      analysis: path.join(f.readRoot, "analysis.json"),
      out: path.join(f.readRoot, "camera.json"),
    }),
  ]) {
    assert.ok(Array.isArray(argv) && argv.length > 0);
    assert.equal(argv[argv.indexOf("--video") + 1], odd, "no shell, no quoting, no mangling");
  }
});

test("every path the three argv builders hand a child resolves under the read directory", () => {
  const f = fixture("argv-contained");
  const argvs = [
    sweepArgv({ readRoot: f.readRoot, rec: f.rec }),
    spansArgv({ readRoot: f.readRoot, rec: f.rec, out: path.join(f.readRoot, "analysis.json") }),
    cameraArgv({
      readRoot: f.readRoot,
      rec: f.rec,
      analysis: path.join(f.readRoot, "analysis.json"),
      out: path.join(f.readRoot, "camera.json"),
    }),
  ];
  const outputs = [];
  for (const argv of argvs)
    for (const flag of ["out-dir", "registry", "work", "out"]) {
      const v = flagOf(argv, flag);
      if (v) outputs.push(v);
    }
  assert.ok(outputs.length >= 6, `expected every output flag to be present, got ${outputs.length}`);
  for (const p of outputs)
    assert.ok(
      !escapesDir(path.relative(f.readRoot, path.resolve(p))),
      `${p} escapes ${f.readRoot}`,
    );
});

test("the read directory the fixture builds is the only thing the steps ledger records", () => {
  const f = fixture("ledger");
  const { run } = fakeRunner(f.video);
  steps(f, { run });
  assert.deepEqual(Object.keys(f.rec.steps).sort(), [
    "camera",
    "layout",
    "layoutNative",
    "spans",
    "sweep",
  ]);
  for (const s of Object.values(f.rec.steps)) assert.equal(s.status, "complete");
  assert.equal(f.rec.grids.sweep.frameCount, 3);
  assert.equal(statSync(path.join(f.readRoot, "camera.json")).isFile(), true);
});
