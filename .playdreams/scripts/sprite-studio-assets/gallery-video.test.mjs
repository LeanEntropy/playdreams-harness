// Video in the Gallery (plan 2026-11-20 G6): the card's poster and duration, the drawer's player
// (the shared clip viewer on a ticket URL, never the session token, never autoplay), the video
// details with and without metadata, the sidecar block under "not verified", escaped untrusted
// text, and the player's ticket refresh and failure lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaList, renderAssetDetail } from "./gallery-versions-view.js";
import {
  createStreamPlayer,
  durationText,
  failureText,
  renderVideoBlock,
  videoErrorStep,
  videoPlayer,
  videoTileMedia,
} from "./gallery-video.js";
import { renderDetail, renderGrid } from "./gallery-view.js";

const S1 = "1".repeat(64);
const S2 = "2".repeat(64);
const R1 = "a".repeat(64);
const R2 = "b".repeat(64);
const PID = `p-${"0".repeat(24)}`;
const META = {
  container: "mp4",
  codec: "h264",
  width: 480,
  height: 832,
  durationSec: 5.04,
  fps: 16,
  frameCount: 81,
  audio: false,
  basis: "ffprobe",
};
const clipItem = (over = {}) => ({
  artId: "a1",
  path: "art/ui/wip/fly.mp4",
  kind: "video",
  mediaType: "video/mp4",
  origin: "unknown",
  actor: "unknown",
  location: "wip",
  pathId: PID,
  sha256: S1,
  rev: R1,
  versionCount: 1,
  ...over,
});
const clipRecord = (over = {}) => ({
  artId: "a1",
  file: { path: "art/ui/wip/fly.mp4", kind: "video", mediaType: "video/mp4", sha256: S1 },
  origin: "unknown",
  actor: { type: "unknown" },
  refs: [],
  ...over,
});
const itemMeta = (over = {}) => ({
  location: "wip",
  missing: false,
  changed: false,
  pathId: PID,
  rev: R1,
  video: META,
  untrusted: {},
  ...over,
});

test("durationText: m:ss, h:mm:ss, empty when unknown", () => {
  assert.equal(durationText(5.04), "0:05");
  assert.equal(durationText(65), "1:05");
  assert.equal(durationText(3725), "1:02:05");
  assert.equal(durationText(0.4), "0:01");
  for (const v of [null, undefined, 0, -1, Number.NaN, "5"]) assert.equal(durationText(v), "");
});

test("a video card: poster from the preview route plus its duration, never a player", () => {
  const html = renderGrid([clipItem({ durationSec: 5.04 })]);
  assert.match(
    html,
    new RegExp(`data-src="/api/art-studio/gallery/preview/${PID}/${S1}\\?s=256&amp;r=${R1}"`),
  );
  assert.match(html, /class="g-dur"[^>]*>0:05</);
  assert.doesNotMatch(html, /<video|autoplay|onmouse|mouseenter|data-hover/);
});

test("a video card without ffmpeg: the neutral tile, its install hint, no poster request", () => {
  const poster = { none: "ffmpeg-missing", hint: "winget install ffmpeg <x>" };
  const html = videoTileMedia(clipItem({ poster, durationSec: 2 }));
  assert.doesNotMatch(html, /<img|data-src/);
  assert.match(html, /title="No poster: install ffmpeg \(winget install ffmpeg &lt;x&gt;\)"/);
  assert.match(html, /0:02/);
  const legacy = videoTileMedia(clipItem({ pathId: undefined, sha256: undefined, rev: undefined }));
  assert.doesNotMatch(legacy, /<img|gallery\/file\//, "never the whole file as a thumbnail");
});

test("the drawer player is the shared clip viewer bound to one version, with no src or token", () => {
  const html = videoPlayer({ pathId: PID, sha256: S1, rev: R1, video: META });
  assert.match(html, /class="clip-viewer"/);
  assert.match(html, /data-kind="gallery"/);
  assert.match(html, /data-w="480" data-h="832"/);
  assert.match(html, new RegExp(`data-stream-path="${PID}"`));
  assert.match(html, new RegExp(`data-stream-sha="${S1}"`));
  assert.match(html, new RegExp(`data-poster-rev="${R1}"`));
  assert.doesNotMatch(html, /\ssrc=|autoplay|token|ssToken|gallery\/file\//i);
});

test("the record drawer: player, video details with full meta", () => {
  const html = renderDetail(clipRecord(), itemMeta());
  assert.match(html, /class="g-preview g-vplayer"/);
  assert.doesNotMatch(html, /data-preview=|gallery\/file\//, "no whole-file fetch for a clip");
  for (const re of [/mp4/, /h264/, /0:05/, /16 fps/, /480&times;832/, /81/, /no audio/])
    assert.match(html, re);
});

test("the record drawer with no meta: unknown fields, the player still there", () => {
  const html = renderVideoBlock({ video: null, untrusted: {} });
  assert.match(html, /Video/);
  assert.match(html, /unknown/);
  const none = renderVideoBlock({
    video: { container: "webm", basis: "none", codec: null, width: null, height: null },
  });
  assert.match(none, /webm/);
  assert.match(none, /unknown/);
  const drawer = renderDetail(clipRecord(), itemMeta({ video: undefined, rev: undefined }));
  assert.match(drawer, /class="clip-viewer"/);
  assert.doesNotMatch(drawer, /data-poster-rev/);
});

test("sidecar provenance renders under 'not verified', escaped, with its file name only", () => {
  const sidecar = {
    from: "run.json",
    fields: {
      model: "wan <b>2.2</b>",
      service: "model-api.runcomfy.net",
      prompt: '<script>alert("x")</script> a sparrow',
      negativePrompt: "zoom & pan",
      seed: 101,
      costUsd: 0.13,
    },
  };
  const html = renderVideoBlock({ video: META, untrusted: { sidecar } });
  assert.match(html, /Recorded beside the file \(not verified\)/);
  assert.match(html, /run\.json/);
  assert.doesNotMatch(html, /<script>|<b>2\.2/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /zoom &amp; pan/);
  assert.match(html, /101/);
  assert.match(html, /\$0\.13/);
  assert.match(html, /model-api\.runcomfy\.net/);
  assert.doesNotMatch(renderVideoBlock({ video: META, untrusted: {} }), /not verified/);
});

test("the version viewer uses the same player and never fetches a clip whole", () => {
  const v = (sha, rev, kind) => ({ sha256: sha, rev, kind, record: null, detail: [] });
  const asset = {
    path: "art/ui/wip/fly.mp4",
    pathId: PID,
    default: S1,
    versions: [v(S1, R1, "current"), v(S2, R2, "modified")],
    deletedIn: [],
    moved: null,
  };
  const html = renderAssetDetail(asset);
  assert.match(html, /class="clip-viewer"/);
  assert.match(html, new RegExp(`data-stream-sha="${S1}"`));
  const media = mediaList(asset, { selected: S2, standalone: true, touched: true, compare: true });
  assert.equal(
    media.find((m) => m.slot === "main"),
    undefined,
    "the player streams instead",
  );
  for (const m of media) assert.match(m.url, /\/preview\//, `${m.slot} is a poster`);
});

test("videoErrorStep: an expired ticket refreshes; a fresh one that fails probes once", () => {
  const exp = 1_000_000;
  assert.equal(videoErrorStep({ code: 2, now: exp + 1, expiresAt: exp, retries: 0 }), "refresh");
  assert.equal(videoErrorStep({ code: 4, now: exp + 1, expiresAt: exp, retries: 1 }), "refresh");
  assert.equal(videoErrorStep({ code: 4, now: 0, expiresAt: exp, retries: 0 }), "refresh");
  assert.equal(videoErrorStep({ code: 4, now: 0, expiresAt: exp, retries: 1 }), "probe");
  assert.equal(videoErrorStep({ code: 2, now: exp + 1, expiresAt: exp, retries: 3 }), "probe");
});

test("failureText names what happened, never a raw code", () => {
  assert.equal(
    failureText(200, "prores"),
    "This browser cannot play prores; poster and details only",
  );
  assert.equal(
    failureText(206, ""),
    "This browser cannot play this format; poster and details only",
  );
  assert.match(failureText(409), /changed/);
  assert.match(failureText(404), /could not be loaded/);
  assert.match(failureText(0), /could not be loaded/);
});

function fakeVideo() {
  const on = new Map();
  return {
    src: "",
    currentTime: 0,
    paused: true,
    error: null,
    plays: 0,
    addEventListener: (t, f) => on.set(t, [...(on.get(t) ?? []), f]),
    emit: async (t) => {
      for (const f of on.get(t) ?? []) await f();
    },
    play() {
      this.plays += 1;
      this.paused = false;
      return Promise.resolve();
    },
  };
}

test("the player loads a ticket URL, never plays by itself, and refreshes an expired ticket", async () => {
  let clock = 0;
  const tickets = [];
  const fetchTicket = async (path, sha) => {
    const n = tickets.push([path, sha]);
    return { url: `/api/art-studio/gallery/stream/t${n}`, expiresAt: clock + 600_000 };
  };
  const video = fakeVideo();
  const msgs = [];
  const p = createStreamPlayer({
    video,
    fetchTicket,
    now: () => clock,
    onMessage: (t) => msgs.push(t),
  });
  await p.load(PID, S1);
  assert.deepEqual(tickets, [[PID, S1]]);
  assert.equal(video.src, "/api/art-studio/gallery/stream/t1");
  assert.equal(video.plays, 0, "no autoplay");
  video.currentTime = 42;
  video.paused = false;
  clock = 700_000;
  video.error = { code: 2 };
  await video.emit("error");
  assert.equal(video.src, "/api/art-studio/gallery/stream/t2");
  await video.emit("loadedmetadata");
  assert.equal(video.currentTime, 42, "resumes where it was");
  assert.equal(video.plays, 1, "keeps playing only because it was playing");
  assert.deepEqual(msgs, []);
});

test("the player probes a fresh ticket that still fails and shows the reason", async () => {
  for (const [status, re] of [
    [206, /cannot play hevc/],
    [409, /changed/],
  ]) {
    const video = fakeVideo();
    const msgs = [];
    const p = createStreamPlayer({
      video,
      codec: "hevc",
      fetchTicket: async () => ({ url: "/api/art-studio/gallery/stream/t", expiresAt: 600_000 }),
      probe: async () => status,
      now: () => 0,
      onMessage: (t) => msgs.push(t),
    });
    await p.load(PID, S1);
    video.error = { code: 4 };
    await video.emit("error");
    await video.emit("error");
    assert.equal(msgs.length, 1, String(status));
    assert.match(msgs[0], re);
  }
});

test("a failed ticket fetch shows a line instead of a broken player", async () => {
  const video = fakeVideo();
  const msgs = [];
  const err = Object.assign(new Error("nope"), { status: 404 });
  const p = createStreamPlayer({
    video,
    fetchTicket: async () => {
      throw err;
    },
    now: () => 0,
    onMessage: (t) => msgs.push(t),
  });
  await p.load(PID, S1);
  assert.equal(video.src, "");
  assert.match(msgs[0], /could not be loaded/);
});

test("an unloaded poster is hidden by visibility, never display:none (its lazy loader could not see it)", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("./sprite-studio-gallery.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]*g-vposter[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length > 0);
  for (const [, sel, body] of rules) assert.doesNotMatch(body, /display:\s*none/, sel.trim());
  assert.match(css, /\.g-vposter:not\(\[src\]\)\{visibility:hidden\}/);
});
