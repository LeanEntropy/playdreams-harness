// Video metadata for the Gallery (plan 2026-11-20 §5).
//
//   mp4Boxes(buf) -> { container, codec, width, height, durationSec, fps, frameCount, audio } | null
//     Pure parser over MP4/MOV boxes: mvhd duration, tkhd size (stsd entry as fallback), mdhd
//     timescale, stsd codec fourcc, stts for fps and frame count, any `soun` track for audio.
//     Truncated, malformed or non-MP4 bytes answer null, as does a moov with no video track.
//   videoMeta(home, abs, sha256, { probe, fsLike }) -> { ...fields, basis }
//     basis "ffprobe" (probe answered), "mp4-boxes" (no probe, boxes parsed) or "none" (container
//     from the extension only, every other field null). Cached by content under
//     <home>/.playdreams/var/art/previews/meta/<sha256>.json; a hit skips the probe and the file.
//     A "none" answer is never cached, so installing ffprobe later fills the fields.
//   probe(abs) -> fields | null: ffprobe by default (null when ffmpeg is not installed).
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, extname, join } from "node:path";
import { deriveFfprobeBin, parseFraction } from "./footage-sweep.mjs";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";

const HEX64 = /^[0-9a-f]{64}$/;
const FOURCC = /^[\x20-\x7e]{4}$/;
const HEAD_CAP = 64 * 1024 * 1024; // a moov beyond this is not read without ffprobe
const FIELDS = "container codec width height durationSec fps frameCount audio".split(" ");
const pairs = (s) => Object.fromEntries(s.split(" ").map((p) => p.split("=")));
const EXT_CONTAINER = pairs(".mp4=mp4 .m4v=mp4 .mov=mov .webm=webm .mkv=mkv");
// stsd sample-entry fourcc -> ffprobe's codec_name, so both bases name a codec the same way.
const CODEC = pairs(
  "avc1=h264 avc3=h264 hvc1=hevc hev1=hevc av01=av1 vp08=vp8 vp09=vp9 mp4v=mpeg4 jpeg=mjpeg " +
    "apch=prores apcn=prores apcs=prores apco=prores ap4h=prores",
);

const round3 = (n) => Math.round(n * 1000) / 1000;
const bad = () => {
  throw new RangeError("mp4: malformed box");
};

/** Child boxes of buf[start, end): [{ type, start (body), end }]; throws on any overrun. */
function children(buf, start, end) {
  const out = [];
  let p = start;
  while (p < end) {
    if (end - p < 8) bad();
    let size = buf.readUInt32BE(p);
    const type = buf.toString("latin1", p + 4, p + 8);
    let hdr = 8;
    if (size === 1) {
      if (end - p < 16) bad();
      size = Number(buf.readBigUInt64BE(p + 8));
      hdr = 16;
    } else if (size === 0) size = end - p;
    if (!FOURCC.test(type) || size < hdr || p + size > end) bad();
    out.push({ type, start: p + hdr, end: p + size });
    p += size;
  }
  return out;
}

const find = (buf, parent, type) =>
  children(buf, parent.start, parent.end).find((b) => b.type === type);
const need = (b, n) => (b.end - b.start >= n ? b : bad());

/** { timescale, duration } of an mvhd / mdhd full box (version 0 or 1). */
function timing(buf, b) {
  if (!b) return null;
  const v1 = buf[need(b, 4).start] === 1;
  need(b, v1 ? 32 : 20);
  const timescale = buf.readUInt32BE(b.start + (v1 ? 20 : 12));
  const duration = v1 ? Number(buf.readBigUInt64BE(b.start + 24)) : buf.readUInt32BE(b.start + 16);
  return { timescale, duration };
}

function trackOf(buf, trak) {
  const mdia = find(buf, trak, "mdia");
  const hdlr = mdia && find(buf, mdia, "hdlr");
  if (!hdlr) return null;
  const handler = buf.toString("latin1", need(hdlr, 12).start + 8, hdlr.start + 12);
  const t = { handler, mdhd: timing(buf, find(buf, mdia, "mdhd")), width: 0, height: 0 };
  const tkhd = find(buf, trak, "tkhd");
  if (tkhd) {
    const off = buf[need(tkhd, 4).start] === 1 ? 88 : 76;
    need(tkhd, off + 8);
    t.width = buf.readUInt32BE(tkhd.start + off) >>> 16;
    t.height = buf.readUInt32BE(tkhd.start + off + 4) >>> 16;
  }
  const minf = find(buf, mdia, "minf");
  const stbl = minf && find(buf, minf, "stbl");
  const stsd = stbl && find(buf, stbl, "stsd");
  if (stsd && buf.readUInt32BE(need(stsd, 8).start + 4) > 0) {
    const entry = children(buf, stsd.start + 8, stsd.end)[0];
    t.fourcc = entry?.type ?? null;
    if (entry && entry.end - entry.start >= 28) {
      t.entryWidth = buf.readUInt16BE(entry.start + 24);
      t.entryHeight = buf.readUInt16BE(entry.start + 26);
    }
  }
  const stts = stbl && find(buf, stbl, "stts");
  if (stts) {
    const n = buf.readUInt32BE(need(stts, 8).start + 4);
    need(stts, 8 + n * 8);
    let frames = 0;
    let ticks = 0;
    for (let i = 0; i < n; i++) {
      const count = buf.readUInt32BE(stts.start + 8 + i * 8);
      frames += count;
      ticks += count * buf.readUInt32BE(stts.start + 12 + i * 8);
    }
    t.frames = n ? frames : null;
    t.ticks = ticks;
  }
  return t;
}

export function mp4Boxes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  try {
    const top = children(buf, 0, buf.length);
    const moov = top.find((b) => b.type === "moov");
    if (!moov) return null;
    const ftyp = top.find((b) => b.type === "ftyp");
    const brand = ftyp ? buf.toString("latin1", need(ftyp, 4).start, ftyp.start + 4) : "qt  ";
    const tracks = children(buf, moov.start, moov.end)
      .filter((b) => b.type === "trak")
      .map((b) => trackOf(buf, b))
      .filter(Boolean);
    const video = tracks.find((t) => t.handler === "vide");
    if (!video) return null;
    const movie = timing(buf, find(buf, moov, "mvhd"));
    const clock = movie?.timescale ? movie : video.mdhd;
    const ts = video.mdhd?.timescale;
    return {
      container: brand === "qt  " ? "mov" : "mp4",
      codec: video.fourcc ? (CODEC[video.fourcc] ?? video.fourcc.trim()) : null,
      width: video.width || video.entryWidth || null,
      height: video.height || video.entryHeight || null,
      durationSec: clock?.timescale ? round3(clock.duration / clock.timescale) : null,
      fps: video.frames && video.ticks && ts ? round3((video.frames * ts) / video.ticks) : null,
      frameCount: video.frames ?? null,
      audio: tracks.some((t) => t.handler === "soun"),
    };
  } catch {
    return null;
  }
}

function containerOf(formatName, ext) {
  const byExt = EXT_CONTAINER[ext] ?? null;
  const names = String(formatName ?? "")
    .split(",")
    .filter(Boolean);
  if (byExt && (names.length === 0 || names.includes(byExt) || names.length > 1)) return byExt;
  return names[0] ?? byExt;
}

/** ffprobe `-show_streams -show_format` JSON -> the metadata fields, or null with no video stream. */
export function parseFfprobeVideo(text, ext) {
  const j = JSON.parse(text);
  const streams = Array.isArray(j.streams) ? j.streams : [];
  const v = streams.find((s) => s.codec_type === "video");
  if (!v) return null;
  const num = (x) => (x != null && x !== "N/A" && Number.isFinite(Number(x)) ? Number(x) : null);
  const fpsRaw = parseFraction(v.avg_frame_rate) || parseFraction(v.r_frame_rate) || null;
  const durationSec = num(j.format?.duration) ?? num(v.duration);
  const frames =
    num(v.nb_frames) ?? (fpsRaw && durationSec ? Math.round(fpsRaw * durationSec) : null);
  return {
    container: containerOf(j.format?.format_name, ext),
    codec: v.codec_name ?? null,
    width: num(v.width),
    height: num(v.height),
    durationSec: durationSec == null ? null : round3(durationSec),
    fps: fpsRaw ? round3(fpsRaw) : null,
    frameCount: frames,
    audio: streams.some((s) => s.codec_type === "audio"),
  };
}

let ffprobeBin; // undefined = not looked up yet; null = ffmpeg missing
/** The default probe: ffprobe over one file, or null when ffmpeg is missing or the probe fails. */
export function ffprobeVideo(abs) {
  if (ffprobeBin === undefined) {
    const pre = ffmpegPreflight();
    ffprobeBin = pre.ok ? deriveFfprobeBin(pre.bin) : null;
  }
  if (!ffprobeBin) return null;
  try {
    const args = ["-v", "error", "-show_streams", "-show_format", "-of", "json", abs];
    const out = execFileSync(ffprobeBin, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      timeout: 15000,
    });
    return parseFfprobeVideo(out, extname(abs).toLowerCase());
  } catch {
    return null;
  }
}

/** The ftyp and moov boxes of a file (moov may sit after a large mdat), or null. */
function readHead(abs, fs) {
  let fd;
  try {
    fd = fs.openSync(abs, "r");
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const parts = [];
    const h = Buffer.alloc(16);
    for (let p = 0, i = 0; p + 8 <= size && i < 10000; i++) {
      const n = fs.readSync(fd, h, 0, 16, p);
      if (n < 8) break;
      let len = h.readUInt32BE(0);
      const type = h.toString("latin1", 4, 8);
      if (len === 1) len = n < 16 ? 0 : Number(h.readBigUInt64BE(8));
      else if (len === 0) len = size - p;
      if (len < 8 || p + len > size) break;
      if (type === "ftyp" || type === "moov") {
        if (len > HEAD_CAP) break;
        const b = Buffer.alloc(len);
        fs.readSync(fd, b, 0, len, p);
        parts.push(b);
        if (type === "moov") break;
      }
      p += len;
    }
    return parts.length ? Buffer.concat(parts) : null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function videoMetaPath(home, sha256) {
  if (!HEX64.test(String(sha256))) return null;
  return join(home, ".playdreams", "var", "art", "previews", "meta", `${sha256}.json`);
}

const pick = (src) => Object.fromEntries(FIELDS.map((k) => [k, src?.[k] ?? null]));

function readCache(path, fs) {
  if (!path || !fs.existsSync(path)) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(path, "utf8"));
    return doc && (doc.basis === "ffprobe" || doc.basis === "mp4-boxes") ? doc : null;
  } catch {
    return null;
  }
}

function writeCache(path, doc, fs) {
  try {
    fs.mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc));
    fs.renameSync(tmp, path);
  } catch {
    // A cache that cannot be written only costs a re-probe next time.
  }
}

export function videoMeta(home, abs, sha256, { probe = ffprobeVideo, fsLike = nodeFs } = {}) {
  const path = videoMetaPath(home, sha256);
  const hit = readCache(path, fsLike);
  if (hit) return hit;
  const container = EXT_CONTAINER[extname(String(abs)).toLowerCase()] ?? null;
  let probed = null;
  try {
    probed = probe?.(abs) ?? null;
  } catch {
    probed = null;
  }
  let doc;
  if (probed) doc = { ...pick({ container, ...probed }), basis: "ffprobe" };
  else {
    const head = readHead(abs, fsLike);
    const boxes = head && mp4Boxes(head);
    doc = boxes
      ? { ...pick(boxes), basis: "mp4-boxes" }
      : { ...pick({ container }), basis: "none" };
  }
  if (path && doc.basis !== "none") writeCache(path, doc, fsLike);
  return doc;
}
