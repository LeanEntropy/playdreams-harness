import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  citedExtractions,
  deriveFfprobeBin,
  extractionName,
  extractionSlug,
  frameFileName,
  framePattern,
  listExtractions,
  parseFraction,
  parseProbeJson,
  probeArgs,
  registerExtraction,
  resolveFps,
  resolveSpans,
  resolveWidth,
  sha256File,
  sweepArgs,
  sweepClip,
  unknownFlags,
  verifyCitedVerdict,
  verifyExtraction,
} from "./footage-sweep.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const tmp = () => makeTempDir("pd-sweep-");
// sweepClip requires the video to actually EXIST on disk (never trusts a path it
// hasn't checked) — a real, empty stand-in file is enough since `run`/`probe` are
// stubbed and never actually decode it.
const fakeVideo = () => {
  const p = join(tmp(), "fake.mov");
  writeFileSync(p, "not a real video");
  return p;
};

// ── ffprobe argv + parser (pure, never spawned) ─────────────────────────────

test("probeArgs asks for BOTH r_frame_rate and avg_frame_rate, never just one", () => {
  const args = probeArgs("C:\\clips\\a.mov");
  assert.ok(args.includes("C:\\clips\\a.mov"));
  const entries = args[args.indexOf("-show_entries") + 1];
  assert.match(entries, /r_frame_rate/);
  assert.match(entries, /avg_frame_rate/);
  assert.equal(args[args.indexOf("-of") + 1], "json");
});

test("parseFraction reads VFR fractions and refuses to guess on garbage", () => {
  assert.equal(parseFraction("30/1"), 30);
  assert.equal(Math.round(parseFraction("25125/848") * 1000) / 1000, 29.629);
  assert.equal(parseFraction("N/A"), null);
  assert.equal(parseFraction(null), null);
  assert.equal(parseFraction("0/0"), null, "zero denominator is null, never Infinity or 0");
});

test("parseProbeJson pulls nominal AND average fps as DISTINCT fields", () => {
  const fixture = JSON.stringify({
    streams: [
      {
        r_frame_rate: "30/1",
        avg_frame_rate: "25125/848",
        width: 720,
        height: 1558,
        nb_frames: "N/A",
      },
    ],
    format: { duration: "56.533000" },
  });
  const info = parseProbeJson(fixture);
  assert.equal(info.rFrameRate, 30);
  assert.equal(Math.round(info.avgFrameRate * 1000) / 1000, 29.629);
  assert.notEqual(
    info.rFrameRate,
    info.avgFrameRate,
    "a nominal-30 assumption must never collapse onto the true rate",
  );
  assert.equal(info.width, 720);
  assert.equal(info.height, 1558);
  assert.equal(info.nbFrames, null);
  assert.equal(info.durationS, 56.533);
});

// ── fps / width / span resolution ───────────────────────────────────────────

test('resolveFps("native") uses avg_frame_rate, NEVER r_frame_rate', () => {
  const probe = { rFrameRate: 30, avgFrameRate: 29.628 };
  const r = resolveFps(undefined, probe);
  assert.equal(r.fps, 29.628);
  assert.match(r.source, /avg_frame_rate/);
  assert.equal(resolveFps("native", probe).fps, 29.628);
});

test("resolveFps rejects native when avg_frame_rate is unmeasurable rather than falling back to nominal", () => {
  assert.throws(
    () => resolveFps("native", { rFrameRate: 30, avgFrameRate: null }),
    /avg_frame_rate/,
  );
});

test("resolveFps(explicit) overrides native and rejects non-positive values", () => {
  assert.equal(resolveFps("30", { avgFrameRate: 29.628 }).fps, 30);
  assert.throws(() => resolveFps("0", {}), /positive number/);
  assert.throws(() => resolveFps("abc", {}), /positive number/);
});

test("resolveWidth(native) passes source dimensions through untouched", () => {
  const r = resolveWidth(undefined, 720, 1558);
  assert.deepEqual(r, { label: "native", width: 720, height: 1558, scaled: false });
  assert.equal(resolveWidth("native", 720, 1558).label, "native");
});

test("resolveWidth scales and rounds height to EVEN, matching ffmpeg's scale=W:-2", () => {
  const r = resolveWidth("360", 720, 1558);
  assert.equal(r.width, 360);
  assert.equal(r.height % 2, 0);
  assert.equal(r.height, 778); // 360*1558/720 = 779 -> rounded down to even
  assert.equal(r.scaled, true);
  assert.throws(() => resolveWidth("0", 720, 1558), /positive number/);
});

test("resolveSpans with no --spans sweeps the WHOLE clip as one span", () => {
  assert.deepEqual(resolveSpans(undefined, 56.533), [{ startS: 0, endS: 56.533 }]);
  assert.throws(() => resolveSpans(undefined, null), /duration/);
});

test("resolveSpans parses comma-separated start:end windows and rejects malformed ones", () => {
  assert.deepEqual(resolveSpans("0:12.4,30:41.2", 56.533), [
    { startS: 0, endS: 12.4 },
    { startS: 30, endS: 41.2 },
  ]);
  assert.throws(() => resolveSpans("bad", 10), /wants <start>:<end>/);
  assert.throws(() => resolveSpans("10:5", 10), /end must exceed its start/);
});

// ── naming: THE FIX ──────────────────────────────────────────────────────────

test("extractionName is deterministic from its own parameters, matching the spec's own example shape", () => {
  const name = extractionName({
    clipId: "clip-01",
    widthLabel: "native",
    fps: 30,
    width: 720,
    height: 1558,
  });
  assert.equal(name, "clip-01@native/30.000fps/720x1558");
});

test("extractionSlug + frameFileName make a bare f_#### IMPOSSIBLE to write", () => {
  const slug = extractionSlug({ widthLabel: "native", fps: 30 });
  assert.equal(slug, "native30");
  const file = frameFileName({ clipId: "clip-01", slug, frame: 42 });
  assert.equal(file, "clip-01__native30__f_00042.png");
  assert.doesNotMatch(file, /^f_\d+\.png$/, "the clip id and slug are baked into the name itself");
});

test("extractionSlug disambiguates fractional native rates that round to the same integer", () => {
  // clip-01's true avg (~29.628) and clip-02's (~29.658) must not produce the same slug
  const a = extractionSlug({ widthLabel: "native", fps: 29.628 });
  const b = extractionSlug({ widthLabel: "native", fps: 29.658 });
  assert.notEqual(a, b);
});

test("framePattern embeds the clip id and slug around ffmpeg's own %05d counter", () => {
  assert.equal(
    framePattern({ clipId: "clip-02", slug: "native30" }),
    "clip-02__native30__f_%05d.png",
  );
});

// ── the two properties the task explicitly asks to prove ───────────────────

test("TWO DIFFERENT SWEEPS of the same clip get DIFFERENT extraction names", async () => {
  const outDirA = tmp();
  const outDirB = tmp();
  const registryPath = join(tmp(), "extractions.json"); // NEVER the real project registry
  const probe = () => ({
    rFrameRate: 30,
    avgFrameRate: 29.628,
    width: 720,
    height: 1558,
    durationS: 5,
  });
  const fakeRun = makeFakeFfmpeg();
  const a = await sweepClip({
    video: fakeVideo(),
    clipId: "clip-01",
    fpsArg: "native",
    widthArg: "native",
    outDir: outDirA,
    preflight: { ok: true, bin: "ffmpeg" },
    probe,
    run: fakeRun,
    hashFile: () => "deadbeef",
    now: () => "2026-08-15T00:00:00.000Z",
    registryPath,
  });
  const b = await sweepClip({
    video: fakeVideo(),
    clipId: "clip-01",
    fpsArg: "5", // a DIFFERENT extraction fps
    widthArg: "native",
    outDir: outDirB,
    preflight: { ok: true, bin: "ffmpeg" },
    probe,
    run: fakeRun,
    hashFile: () => "deadbeef",
    now: () => "2026-08-15T00:00:00.000Z",
    registryPath,
  });
  assert.notEqual(a.manifest.extraction, b.manifest.extraction);
});

test("an IDENTICAL sweep is REPRODUCIBLE — same name, run twice", async () => {
  const outDir = tmp();
  const registryPath = join(tmp(), "extractions.json"); // NEVER the real project registry
  const probe = () => ({
    rFrameRate: 30,
    avgFrameRate: 29.628,
    width: 720,
    height: 1558,
    durationS: 5,
  });
  const fakeRun = makeFakeFfmpeg();
  const first = await sweepClip({
    video: fakeVideo(),
    clipId: "clip-01",
    fpsArg: "native",
    widthArg: "native",
    outDir,
    preflight: { ok: true, bin: "ffmpeg" },
    probe,
    run: fakeRun,
    hashFile: () => "deadbeef",
    now: () => "2026-08-15T00:00:00.000Z",
    registryPath,
  });
  const second = await sweepClip({
    video: fakeVideo(),
    clipId: "clip-01",
    fpsArg: "native",
    widthArg: "native",
    outDir,
    preflight: { ok: true, bin: "ffmpeg" },
    probe,
    run: fakeRun,
    hashFile: () => "deadbeef",
    now: () => "2026-08-15T00:01:00.000Z",
    registryPath,
  });
  assert.equal(first.manifest.extraction, second.manifest.extraction);
  assert.equal(first.manifest.frameCount, second.manifest.frameCount);
});

test("sweepClip writes a per-frame index mapping frame number -> presentation timestamp", async () => {
  const outDir = tmp();
  const probe = () => ({ rFrameRate: 30, avgFrameRate: 10, width: 100, height: 100, durationS: 1 });
  const { manifest } = await sweepClip({
    video: fakeVideo(),
    clipId: "clip-x",
    fpsArg: "native",
    widthArg: "native",
    outDir,
    preflight: { ok: true, bin: "ffmpeg" },
    probe,
    run: makeFakeFfmpeg(),
    hashFile: () => "abc123",
    registryPath: join(tmp(), "extractions.json"), // NEVER the real project registry
  });
  assert.equal(manifest.frameCount, 10);
  assert.equal(manifest.frames.length, 10);
  assert.deepEqual(manifest.frames[0], { frame: 1, file: "clip-x__native10__f_00001.png", tS: 0 });
  assert.equal(manifest.frames[9].tS, 0.9);
  assert.equal(manifest.fpsNominal, 30);
  assert.equal(manifest.fpsAverage, 10);
  assert.ok(existsSync(join(outDir, "extraction-manifest.json")));
});

// A minimal ffmpeg stand-in: reads -t/-vf/-start_number/output-pattern off the
// argv this module itself builds and writes that many dummy frame files, so
// sweepClip's disk-counting logic (countSequentialFrom) is exercised for real
// without spawning a process or needing a video file.
function makeFakeFfmpeg() {
  return (_bin, args) => {
    const t = Number(args[args.indexOf("-t") + 1]);
    const vf = args[args.indexOf("-vf") + 1];
    const fps = Number(/fps=([\d.]+)/.exec(vf)[1]);
    const startNumber = Number(args[args.indexOf("-start_number") + 1]);
    const outPattern = args.at(-1);
    const dir = outPattern.slice(0, outPattern.lastIndexOf(outPattern.includes("\\") ? "\\" : "/"));
    const base = outPattern.slice(dir.length + 1);
    const count = Math.round(t * fps);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < count; i++) {
      const n = startNumber + i;
      const name = base.replace(/%0(\d+)d/, (_m, w) => String(n).padStart(Number(w), "0"));
      writeFileSync(join(dir, name), "x");
    }
  };
}

// ── ffmpeg argv shape ────────────────────────────────────────────────────────

test("sweepArgs SEEKS before -i and only adds a scale filter when width is given", () => {
  const withScale = sweepArgs({
    video: "v.mov",
    startS: 12,
    durationS: 3.5,
    fps: 5,
    width: 360,
    outDir: "out",
    pattern: "p_%05d.png",
    startNumber: 1,
  });
  assert.ok(withScale.indexOf("-ss") < withScale.indexOf("-i"));
  assert.ok(withScale.indexOf("-t") < withScale.indexOf("-i"));
  assert.equal(withScale[withScale.indexOf("-vf") + 1], "fps=5,scale=360:-2");
  assert.deepEqual(
    withScale.slice(withScale.indexOf("-start_number"), withScale.indexOf("-start_number") + 2),
    ["-start_number", "1"],
  );

  const native = sweepArgs({
    video: "v.mov",
    startS: 0,
    durationS: 3.5,
    fps: 5,
    width: null,
    outDir: "out",
    pattern: "p_%05d.png",
    startNumber: 42,
  });
  assert.equal(native[native.indexOf("-vf") + 1], "fps=5");
});

// ── unrecognised flags exit nonzero, never silently ignored ────────────────

test("unknownFlags reports a stray flag and skips a known flag's value", () => {
  assert.deepEqual(unknownFlags(["--video", "a.mov", "--bogus", "x"]), ["--bogus"]);
  assert.deepEqual(unknownFlags(["--list"]), []);
  assert.deepEqual(
    unknownFlags(["--video", "a.mov", "--clip-id", "clip-01", "--out-dir", "d"]),
    [],
  );
});

// ── sha256 / ffprobe-binary derivation ──────────────────────────────────────

test("sha256File hashes real bytes, and a changed file hashes differently", () => {
  const dir = tmp();
  const a = join(dir, "a.bin");
  const b = join(dir, "b.bin");
  writeFileSync(a, "hello");
  writeFileSync(b, "hello!");
  assert.notEqual(sha256File(a), sha256File(b));
  writeFileSync(b, "hello");
  assert.equal(sha256File(a), sha256File(b));
});

test("deriveFfprobeBin swaps ffmpeg for ffprobe in the SAME directory", () => {
  assert.equal(deriveFfprobeBin("C:\\ffmpeg\\bin\\ffmpeg.exe"), "C:\\ffmpeg\\bin\\ffprobe.exe");
  assert.equal(deriveFfprobeBin("/usr/local/bin/ffmpeg"), "/usr/local/bin/ffprobe");
});

// ── central registry: register / list / verify ──────────────────────────────

test("registerExtraction + listExtractions round-trip through a real file", () => {
  const registryPath = join(tmp(), "extractions.json");
  registerExtraction({ extraction: "a", clipId: "clip-01", frameCount: 3 }, registryPath);
  registerExtraction({ extraction: "b", clipId: "clip-02", frameCount: 5 }, registryPath);
  const reg = listExtractions(registryPath);
  assert.deepEqual(Object.keys(reg).sort(), ["a", "b"]);
  assert.equal(reg.a.frameCount, 3);
  // re-registering "a" overwrites in place rather than duplicating
  registerExtraction({ extraction: "a", clipId: "clip-01", frameCount: 99 }, registryPath);
  assert.equal(listExtractions(registryPath).a.frameCount, 99);
  assert.equal(Object.keys(listExtractions(registryPath)).length, 2);
});

test("verifyExtraction FAILS on an unregistered name", () => {
  const registryPath = join(tmp(), "extractions.json");
  const r = verifyExtraction("nope", { registryPath });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not a registered extraction/);
});

test("verifyExtraction FAILS when the source video's bytes changed since the sweep", () => {
  const dir = tmp();
  const registryPath = join(dir, "extractions.json");
  const video = join(dir, "v.mov");
  writeFileSync(video, "original bytes");
  const outDir = join(dir, "frames");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "clip-01__native30__f_00001.png"), "x");
  registerExtraction(
    {
      extraction: "clip-01@native/30.000fps/1x1",
      clipId: "clip-01",
      widthLabel: "native",
      fpsExtraction: 30,
      sourceVideo: video,
      sourceSha256: sha256File(video),
      outDir,
      frameCount: 1,
    },
    registryPath,
  );
  assert.equal(verifyExtraction("clip-01@native/30.000fps/1x1", { registryPath }).ok, true);
  writeFileSync(video, "re-encoded, different bytes");
  const r = verifyExtraction("clip-01@native/30.000fps/1x1", { registryPath });
  assert.equal(r.ok, false);
  assert.match(r.reason, /content changed/);
});

test("verifyExtraction FAILS when the frame count on disk no longer matches the manifest", () => {
  const dir = tmp();
  const registryPath = join(dir, "extractions.json");
  const video = join(dir, "v.mov");
  writeFileSync(video, "bytes");
  const outDir = join(dir, "frames");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "clip-01__native30__f_00001.png"), "x");
  writeFileSync(join(outDir, "clip-01__native30__f_00002.png"), "x");
  registerExtraction(
    {
      extraction: "clip-01@native/30.000fps/1x1",
      clipId: "clip-01",
      widthLabel: "native",
      fpsExtraction: 30,
      sourceVideo: video,
      sourceSha256: sha256File(video),
      outDir,
      frameCount: 2,
    },
    registryPath,
  );
  // delete one frame after the fact — the ledger must catch a partial deletion
  unlinkSync(join(outDir, "clip-01__native30__f_00002.png"));
  const r = verifyExtraction("clip-01@native/30.000fps/1x1", { registryPath });
  assert.equal(r.ok, false);
  assert.match(r.reason, /frame count on disk/);
});

test("verifyExtraction FAILS when the source video is gone entirely", () => {
  const dir = tmp();
  const registryPath = join(dir, "extractions.json");
  registerExtraction(
    {
      extraction: "gone",
      clipId: "clip-01",
      sourceVideo: join(dir, "does-not-exist.mov"),
      sourceSha256: "x",
      outDir: dir,
      frameCount: 0,
    },
    registryPath,
  );
  const r = verifyExtraction("gone", { registryPath });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no longer at/);
});

// ── DECISION B: THE PRODUCER STAYS HAND-RUN, ITS ABSENCE BECOMES VISIBLE ─────
// Nothing automatic invokes the extraction half of this file, and that is correct (see the file
// header). What was NOT correct is that a route could complete having taken no extraction at all
// and nothing said so. `--verify-cited` reads what the measurement ledger CITES: zero cited is
// UNVERIFIABLE, never 0.

const ledger = (dir, measurements) => {
  const p = join(dir, "measurements.json");
  writeFileSync(p, JSON.stringify({ measurements }));
  return p;
};

test("citedExtractions reads the THIRD part of the four-part citation, not the registry", () => {
  const d = tmp();
  const p = ledger(d, [
    {
      id: "M-001",
      citation: {
        clip: "clip-01",
        frame: "f_1",
        extraction: "clip-01@native/29.628fps/1920x1080",
        fps: 29.628,
      },
    },
    {
      id: "M-002",
      citation: {
        clip: "clip-01",
        frame: "f_2",
        extraction: "clip-01@native/29.628fps/1920x1080",
        fps: 29.628,
      },
    },
    { id: "M-003", citation: { clip: "clip-02", frame: "f_9" } },
  ]);
  assert.deepEqual([...citedExtractions(p)], ["clip-01@native/29.628fps/1920x1080"]);
});

test("NO EXTRACTION CITED is UNVERIFIABLE — 'nothing was extracted' is not 'everything verified'", () => {
  const d = tmp();
  const v = verifyCitedVerdict(
    ledger(d, [{ id: "M-001", citation: { clip: "clip-01", frame: "f_1" } }]),
  );
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 0);
  assert.match(v.reason, /proceeded with NO extraction/);
});

test("an ABSENT ledger is unverifiable too — an unreadable file is not an empty pass", () => {
  const v = verifyCitedVerdict(join(tmp(), "does-not-exist.json"));
  assert.equal(v.status, "unverifiable");
});

test("a cited extraction that does not resolve is a FAIL, with its census", () => {
  const d = tmp();
  const p = ledger(d, [
    { id: "M-001", citation: { clip: "c", frame: "f_1", extraction: "ghost", fps: 30 } },
  ]);
  const reg = join(d, "extractions.json");
  writeFileSync(reg, "{}");
  const v = verifyCitedVerdict(p, { registryPath: reg });
  assert.equal(v.status, "fail");
  assert.equal(v.checked, 0);
  assert.equal(v.of, 1, "one citation rested on it, and that is the denominator");
  assert.match(v.reason, /not a registered extraction/);
});

test("every cited extraction resolving is a PASS carrying `N of M`", () => {
  const d = tmp();
  const frames = join(d, "frames");
  mkdirSync(frames, { recursive: true });
  const video = join(d, "clip.mp4");
  writeFileSync(video, "video-bytes");
  const name = "clip-01@native/30.000fps/64x64";
  writeFileSync(
    join(
      frames,
      frameFileName({
        clipId: "clip-01",
        slug: extractionSlug({ widthLabel: "native", fps: 30 }),
        frame: 1,
      }),
    ),
    "png",
  );
  const reg = join(d, "extractions.json");
  writeFileSync(
    reg,
    JSON.stringify({
      [name]: {
        clipId: "clip-01",
        sourceVideo: video,
        sourceSha256: sha256File(video),
        outDir: frames,
        frameCount: 1,
        widthLabel: "native",
        fpsExtraction: 30,
      },
    }),
  );
  const p = ledger(d, [
    { id: "M-001", citation: { clip: "clip-01", frame: "f_1", extraction: name, fps: 30 } },
  ]);
  const v = verifyCitedVerdict(p, { registryPath: reg });
  assert.equal(v.status, "pass", v.reason ?? "");
  assert.equal(v.checked, 1);
  assert.equal(v.of, 1);
});

// ── --registry: the default is the reference lane's, and it is redirectable ──
// The default is load-bearing and is proved EMPIRICALLY, never by reading the source:
// EXTRACTIONS_REGISTRY is a RELATIVE path, so a child process in a temp cwd resolves it
// somewhere disposable and the real file it writes can be inspected. Three committed readers
// consume that default (reference-corpus.mjs --extractions, scope-state-cli.mjs
// migrate-reference-clips and check-reference-corpus), and migrateReferenceClips folds it into
// the gate ledger's clip corpus — so drift here would silently enrol an unrelated read into a
// reference game's corpus.

const SWEEP_URL = new URL("./footage-sweep.mjs", import.meta.url);
const SWEEP_PATH = fileURLToPath(SWEEP_URL);
const DEFAULT_REGISTRY_REL = join(".playdreams", "var", "reference", "extractions.json");

const runCli = (args, cwd) =>
  spawnSync(process.execPath, [SWEEP_PATH, ...args], { windowsHide: true, cwd, encoding: "utf8" });

const registryFixture = (path, name) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      [name]: {
        clipId: "clip-01",
        frameCount: 3,
        fpsExtraction: 30,
        outDir: "frames",
        createdAtUtc: "2026-08-15T00:00:00.000Z",
      },
    }),
  );
};

// A child that runs a fully-stubbed sweepClip (no ffmpeg, no real video) from `cwd`, so a
// relative default registry path lands under the temp cwd instead of in this repo.
function sweepChild(cwd, { registryPath } = {}) {
  const video = join(cwd, "fake.mov");
  writeFileSync(video, "not a real video");
  const script = join(cwd, "sweep-child.mjs");
  writeFileSync(
    script,
    `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sweepClip } from ${JSON.stringify(SWEEP_URL.href)};
const run = (_bin, args) => {
  const t = Number(args[args.indexOf("-t") + 1]);
  const fps = Number(/fps=([\\d.]+)/.exec(args[args.indexOf("-vf") + 1])[1]);
  const startNumber = Number(args[args.indexOf("-start_number") + 1]);
  const outPattern = args.at(-1);
  const dir = outPattern.slice(0, outPattern.lastIndexOf(outPattern.includes("\\\\") ? "\\\\" : "/"));
  const base = outPattern.slice(dir.length + 1);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < Math.round(t * fps); i++) {
    const n = startNumber + i;
    const name = base.replace(/%0(\\d+)d/, (_m, w) => String(n).padStart(Number(w), "0"));
    writeFileSync(join(dir, name), "x");
  }
};
await sweepClip({
  video: ${JSON.stringify(video)},
  clipId: "clip-01",
  fpsArg: "native",
  widthArg: "native",
  outDir: ${JSON.stringify(join(cwd, "frames"))},
  preflight: { ok: true, bin: "ffmpeg" },
  probe: () => ({ rFrameRate: 30, avgFrameRate: 29.628, width: 720, height: 1558, durationS: 5 }),
  run,
  hashFile: () => "deadbeef",
  now: () => "2026-08-15T00:00:00.000Z",
${registryPath ? `  registryPath: ${JSON.stringify(registryPath)},\n` : ""}});
`,
  );
  return spawnSync(process.execPath, [script], { windowsHide: true, cwd, encoding: "utf8" });
}

test("--registry is a recognised VALUE flag, not a boolean", () => {
  assert.deepEqual(unknownFlags(["--registry", "r.json"]), []);
  assert.deepEqual(unknownFlags(["--registry", "r.json", "--bogus"]), ["--bogus"]);
});

test("a sweep with NO --registry still writes the reference registry, same path, same shape", () => {
  const cwd = tmp();
  const r = sweepChild(cwd);
  assert.equal(r.status, 0, r.stderr);
  const defaultReg = join(cwd, DEFAULT_REGISTRY_REL);
  assert.ok(existsSync(defaultReg), `nothing written to ${DEFAULT_REGISTRY_REL}`);
  const reg = JSON.parse(readFileSync(defaultReg, "utf8"));
  const names = Object.keys(reg);
  assert.equal(names.length, 1);
  const m = reg[names[0]];
  assert.equal(m.extraction, names[0], "keyed by extraction NAME");
  assert.equal(m.clipId, "clip-01");
  assert.equal(m.sourceSha256, "deadbeef");
  assert.ok(
    m.frames && Object.keys(m.frames).length,
    "the frame -> pts index is the load-bearing part",
  );
});

test("--list with NO --registry reads the reference lane's default registry", () => {
  const cwd = tmp();
  registryFixture(join(cwd, DEFAULT_REGISTRY_REL), "from-the-default");
  const r = runCli(["--list"], cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /from-the-default/);
});

test("--registry redirects a sweep entirely: the given file, and NOTHING under var/reference/", () => {
  const cwd = tmp();
  const redirected = join(cwd, "read", "extractions.json");
  const r = sweepChild(cwd, { registryPath: redirected });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(Object.keys(JSON.parse(readFileSync(redirected, "utf8"))).length, 1);
  assert.equal(
    existsSync(join(cwd, ".playdreams")),
    false,
    "a redirected sweep must not touch the reference tree at all",
  );
});

test("--list --registry reads the given registry and never the default", () => {
  const cwd = tmp();
  registryFixture(join(cwd, DEFAULT_REGISTRY_REL), "from-the-default");
  const other = join(cwd, "read", "extractions.json");
  registryFixture(other, "from-the-read");
  const r = runCli(["--list", "--registry", other], cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /from-the-read/);
  assert.doesNotMatch(r.stdout, /from-the-default/);
});

// ── the registry write is locked and atomic ─────────────────────────────────

test("a held registry lock BLOCKS a second writer, and both manifests land once it clears", async () => {
  const dir = tmp();
  const registryPath = join(dir, "extractions.json");
  registerExtraction({ extraction: "a", clipId: "clip-01", frameCount: 1 }, registryPath);

  const lockPath = `${registryPath}.lock`;
  const fd = openSync(lockPath, "wx");
  writeSync(fd, JSON.stringify({ pid: -1, startedAtUtc: new Date().toISOString() }));
  closeSync(fd);

  const started = join(dir, "child-started");
  const script = join(dir, "register-b.mjs");
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
import { registerExtraction } from ${JSON.stringify(SWEEP_URL.href)};
writeFileSync(${JSON.stringify(started)}, "go");
registerExtraction({ extraction: "b", clipId: "clip-02", frameCount: 2 }, ${JSON.stringify(registryPath)});
`,
  );
  const child = spawn(process.execPath, [script], { windowsHide: true, stdio: "ignore" });
  const exited = new Promise((res) => child.on("exit", res));

  const deadline = Date.now() + 20_000;
  while (!existsSync(started) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(existsSync(started), "the second writer never started");
  await new Promise((r) => setTimeout(r, 400));

  // The lock is still held, so the second writer has NOT written. Against the previous
  // unlocked read-modify-write this line fails: "b" is already in the file by now.
  assert.deepEqual(Object.keys(listExtractions(registryPath)), ["a"]);

  unlinkSync(lockPath);
  assert.equal(await exited, 0, "the waiting writer exited nonzero");
  assert.deepEqual(Object.keys(listExtractions(registryPath)).sort(), ["a", "b"]);
  assert.equal(existsSync(lockPath), false, "the lock must be released after the write");
});

test("a STALE lock is broken rather than blocking every future run", () => {
  const dir = tmp();
  const registryPath = join(dir, "extractions.json");
  const lockPath = `${registryPath}.lock`;
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999999, startedAtUtc: "2026-08-20T00:00:00.000Z" }),
  );
  const old = new Date(Date.now() - 90_000);
  utimesSync(lockPath, old, old);
  const reg = registerExtraction(
    { extraction: "a", clipId: "clip-01", frameCount: 1 },
    registryPath,
  );
  assert.deepEqual(Object.keys(reg), ["a"]);
  assert.equal(existsSync(lockPath), false);
});

test("the write is ATOMIC — a crashed write is a leftover temp file, never a truncated registry", () => {
  const dir = tmp();
  const registryPath = join(dir, "extractions.json");
  registerExtraction({ extraction: "a", clipId: "clip-01", frameCount: 1 }, registryPath);
  // What a crash mid-write actually leaves behind now. Before the atomic rename it was a
  // half-written extractions.json, which readRegistry's catch reads as {} — so the NEXT write
  // deleted every registered extraction.
  writeFileSync(`${registryPath}.tmp-999999`, '{"truncat');
  registerExtraction({ extraction: "b", clipId: "clip-02", frameCount: 2 }, registryPath);
  assert.deepEqual(Object.keys(listExtractions(registryPath)).sort(), ["a", "b"]);
  assert.deepEqual(
    readdirSync(dir).sort(),
    ["extractions.json", "extractions.json.tmp-999999"],
    "registerExtraction left its own temp file or lock behind",
  );
});
