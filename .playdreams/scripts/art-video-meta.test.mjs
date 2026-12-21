import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mp4Boxes, parseFfprobeVideo, videoMeta, videoMetaPath } from "./art-video-meta.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// ── a tiny ISO-BMFF box writer: just enough of each box for the parser ──────
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, "latin1"), body]);
};
const full = (type, version, ...parts) => box(type, Buffer.from([version, 0, 0, 0]), ...parts);
const zeros = (n) => Buffer.alloc(n);

const mvhd = (v, timescale, duration) =>
  v === 1
    ? full("mvhd", 1, u64(0), u64(0), u32(timescale), u64(duration), zeros(80))
    : full("mvhd", 0, u32(0), u32(0), u32(timescale), u32(duration), zeros(80));
const tkhd = (w, h) =>
  full(
    "tkhd",
    0,
    u32(0),
    u32(0),
    u32(1),
    u32(0),
    u32(0),
    zeros(8),
    zeros(8),
    zeros(36),
    u32(w * 65536),
    u32(h * 65536),
  );
const mdhd = (v, timescale, duration) =>
  v === 1
    ? full("mdhd", 1, u64(0), u64(0), u32(timescale), u64(duration), zeros(4))
    : full("mdhd", 0, u32(0), u32(0), u32(timescale), u32(duration), zeros(4));
const hdlr = (kind) => full("hdlr", 0, u32(0), Buffer.from(kind, "latin1"), zeros(12), zeros(1));
const stsd = (fourcc) => full("stsd", 0, u32(1), box(fourcc, zeros(78)));
const stts = (entries) =>
  full("stts", 0, u32(entries.length), ...entries.flatMap(([c, d]) => [u32(c), u32(d)]));
const trak = (kind, { w = 0, h = 0, ts, dur, v = 0, fourcc, entries = [] }) =>
  box(
    "trak",
    tkhd(w, h),
    box(
      "mdia",
      mdhd(v, ts, dur),
      hdlr(kind),
      box("minf", box("stbl", stsd(fourcc), stts(entries))),
    ),
  );

// 186x222 h264, 60 frames at 30 fps, 2 s, with an audio track.
function mp4Fixture() {
  return Buffer.concat([
    box("ftyp", Buffer.from("isom", "latin1"), u32(512), Buffer.from("isomavc1", "latin1")),
    box(
      "moov",
      mvhd(0, 1000, 2000),
      trak("vide", {
        w: 186,
        h: 222,
        ts: 30000,
        dur: 60000,
        fourcc: "avc1",
        entries: [[60, 1000]],
      }),
      trak("soun", { ts: 44100, dur: 88200, fourcc: "mp4a", entries: [[86, 1024]] }),
    ),
  ]);
}

// QuickTime, 64-bit headers, hevc, 30 frames at 29.97 fps, moov AFTER a large mdat.
function movFixture() {
  return Buffer.concat([
    box("ftyp", Buffer.from("qt  ", "latin1"), u32(0), Buffer.from("qt  ", "latin1")),
    box("mdat", zeros(4096)),
    box(
      "moov",
      mvhd(1, 30000, 30030),
      trak("vide", {
        w: 720,
        h: 1280,
        ts: 30000,
        dur: 30030,
        v: 1,
        fourcc: "hvc1",
        entries: [
          [10, 1001],
          [20, 1001],
        ],
      }),
    ),
  ]);
}

const WEBM = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0, 0, 0, 0, 0, 0, 0,
]);
const sha = (b) => createHash("sha256").update(b).digest("hex");

function put(dir, name, body) {
  const abs = join(dir, name);
  writeFileSync(abs, body);
  return { abs, sha256: sha(body) };
}

test("mp4Boxes reads duration, size, codec, fps and frame count", () => {
  assert.deepEqual(mp4Boxes(mp4Fixture()), {
    container: "mp4",
    codec: "h264",
    width: 186,
    height: 222,
    durationSec: 2,
    fps: 30,
    frameCount: 60,
    audio: true,
  });
});

test("mp4Boxes reads a QuickTime file with 64-bit headers and the moov at the end", () => {
  assert.deepEqual(mp4Boxes(movFixture()), {
    container: "mov",
    codec: "hevc",
    width: 720,
    height: 1280,
    durationSec: 1.001,
    fps: 29.97,
    frameCount: 30,
    audio: false,
  });
});

test("mp4Boxes answers null for truncated or non-MP4 input", () => {
  const whole = mp4Fixture();
  assert.equal(mp4Boxes(whole.subarray(0, Math.floor(whole.length / 2))), null);
  assert.equal(mp4Boxes(whole.subarray(0, 40)), null);
  assert.equal(mp4Boxes(WEBM), null);
  assert.equal(mp4Boxes(Buffer.from("not a video at all, just some text bytes")), null);
  assert.equal(mp4Boxes(Buffer.alloc(0)), null);
  // a moov with no video track is not a video
  assert.equal(mp4Boxes(box("moov", mvhd(0, 1000, 1000))), null);
});

test("parseFfprobeVideo maps ffprobe JSON to the metadata fields", () => {
  const json = JSON.stringify({
    streams: [
      { codec_type: "audio", codec_name: "aac" },
      {
        codec_type: "video",
        codec_name: "h264",
        width: 186,
        height: 222,
        avg_frame_rate: "30000/1001",
        nb_frames: "N/A",
      },
    ],
    format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "2.002000" },
  });
  assert.deepEqual(parseFfprobeVideo(json, ".mp4"), {
    container: "mp4",
    codec: "h264",
    width: 186,
    height: 222,
    durationSec: 2.002,
    fps: 29.97,
    frameCount: 60,
    audio: true,
  });
  const webm = JSON.stringify({
    streams: [{ codec_type: "video", codec_name: "vp9" }],
    format: { format_name: "matroska,webm" },
  });
  assert.equal(parseFfprobeVideo(webm, ".webm").container, "webm");
  assert.equal(parseFfprobeVideo(webm, ".webm").audio, false);
  assert.equal(parseFfprobeVideo(JSON.stringify({ streams: [] }), ".mp4"), null);
});

test("videoMeta prefers the ffprobe answer", () => {
  const home = makeTempDir("v1-home-");
  const { abs, sha256 } = put(makeTempDir("v1-src-"), "clip.mp4", mp4Fixture());
  const probed = {
    container: "mp4",
    codec: "h264",
    width: 190,
    height: 230,
    durationSec: 2.1,
    fps: 25,
    frameCount: 52,
    audio: false,
  };
  assert.deepEqual(videoMeta(home, abs, sha256, { probe: () => probed }), {
    ...probed,
    basis: "ffprobe",
  });
});

test("videoMeta falls back to mp4 boxes when ffprobe is missing", () => {
  const home = makeTempDir("v1-home-");
  const { abs, sha256 } = put(makeTempDir("v1-src-"), "clip.mov", movFixture());
  const m = videoMeta(home, abs, sha256, { probe: () => null });
  assert.equal(m.basis, "mp4-boxes");
  assert.equal(m.container, "mov");
  assert.equal(m.codec, "hevc");
  assert.equal(m.durationSec, 1.001);
  assert.equal(m.frameCount, 30);
});

test("videoMeta on WebM without ffprobe gives the container only, basis none", () => {
  const home = makeTempDir("v1-home-");
  const { abs, sha256 } = put(makeTempDir("v1-src-"), "clip.webm", WEBM);
  assert.deepEqual(videoMeta(home, abs, sha256, { probe: () => null }), {
    container: "webm",
    codec: null,
    width: null,
    height: null,
    durationSec: null,
    fps: null,
    frameCount: null,
    audio: null,
    basis: "none",
  });
});

test("videoMeta caches by sha256; a hit skips the probe", () => {
  const home = makeTempDir("v1-home-");
  const { abs, sha256 } = put(makeTempDir("v1-src-"), "clip.mp4", mp4Fixture());
  let calls = 0;
  const probe = () => {
    calls++;
    return null;
  };
  const first = videoMeta(home, abs, sha256, { probe });
  assert.equal(first.basis, "mp4-boxes");
  const path = videoMetaPath(home, sha256);
  assert.equal(path, join(home, ".playdreams", "var", "art", "previews", "meta", `${sha256}.json`));
  assert.ok(existsSync(path));
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), first);
  // A second copy elsewhere with the same bytes is the same entry: no probe, no file read.
  const second = videoMeta(home, join(home, "nowhere.mp4"), sha256, { probe });
  assert.deepEqual(second, first);
  assert.equal(calls, 1);
});

test("videoMeta never caches a basis-none answer, nor under a non-hex key", () => {
  const home = makeTempDir("v1-home-");
  const webm = put(makeTempDir("v1-src-"), "clip.webm", WEBM);
  videoMeta(home, webm.abs, webm.sha256, { probe: () => null });
  assert.equal(existsSync(videoMetaPath(home, webm.sha256)), false);
  const mp4 = put(makeTempDir("v1-src-"), "clip.mp4", mp4Fixture());
  assert.equal(videoMeta(home, mp4.abs, "../../evil", { probe: () => null }).basis, "mp4-boxes");
  assert.equal(videoMetaPath(home, "../../evil"), null);
});

test("videoMeta answers basis none for a missing file", () => {
  const home = makeTempDir("v1-home-");
  const m = videoMeta(home, join(home, "gone.mp4"), "a".repeat(64), { probe: () => null });
  assert.equal(m.basis, "none");
  assert.equal(m.container, "mp4");
});
