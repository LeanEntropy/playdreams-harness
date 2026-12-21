import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildPickerHtml, framesToDataUris } from "./jen-frame-picker-html.mjs";
import {
  buildPickerSession,
  pickerQuestions,
  publishPicker,
  readPick,
  sessionIdFor,
} from "./jen-frame-picker-publish.mjs";
import { writeSequence } from "./jen-video-to-frames.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function solidFrame(w, h, rgb) {
  const data = Buffer.alloc(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    data[p * 4] = rgb[0];
    data[p * 4 + 1] = rgb[1];
    data[p * 4 + 2] = rgb[2];
    data[p * 4 + 3] = 255;
  }
  return { data, width: w, height: h };
}

test("frames are embedded as PNG data URIs — never re-encoded to JPEG", () => {
  const uris = framesToDataUris([{ name: "f_001.png", buffer: Buffer.from([1, 2, 3]) }]);
  assert.equal(uris[0], "data:image/png;base64,AQID");
  assert.ok(!uris[0].includes("jpeg"));
});

test("the player is self-contained: no external script, style or image reference", () => {
  const html = buildPickerHtml({
    title: "t",
    context: "c",
    fps: 12,
    dataUris: ["data:image/png;base64,AA"],
  });
  assert.doesNotMatch(html, /<script[^>]+src=/, "no external script");
  assert.doesNotMatch(html, /<link[^>]+stylesheet/, "no external stylesheet");
  assert.doesNotMatch(html, /https?:\/\//, "no network reference at all");
  assert.match(html, /window\.__FRAMES__=/);
  assert.throws(() => buildPickerHtml({ dataUris: [] }), /no frames/);
});

test("the player escapes its title and context", () => {
  const html = buildPickerHtml({
    title: '<img src=x onerror="1">',
    context: "a & b",
    dataUris: ["data:image/png;base64,AA"],
  });
  assert.match(html, /&lt;img src=x onerror=&quot;1&quot;&gt;/);
  assert.match(html, /a &amp; b/);
});

test("the session is Jen-owned (art-*), playtest mode, and carries the play block", () => {
  assert.equal(sessionIdFor("hunger_gibber"), "art-frame-picker-hunger_gibber");
  const s = buildPickerSession({
    clipId: "hunger_gibber",
    playSrc: ".playdreams/var/jen/companion/frame-picker/hunger_gibber.html",
    fps: 12,
    frameCount: 60,
  });
  assert.equal(s.agent, "jen");
  assert.ok(s.id.startsWith("art-"), "Jen owns the art-* companion filename partition");
  assert.equal(
    s.mode,
    "playtest",
    "the one mode whose renderer emits a play block beside questions",
  );
  assert.ok(s.play.src.endsWith(".html"));
  assert.ok(s.question.length <= 140);
});

test("questions are structured per number, and the event frame only appears for an attack", () => {
  assert.deepEqual(
    pickerQuestions().map((q) => q.id),
    ["loop-in", "loop-out", "pingpong"],
  );
  assert.ok(pickerQuestions({ attack: true }).some((q) => q.id === "event-frame"));
});

test("publishPicker writes a gitignored player plus a session file", () => {
  const root = makeTempDir("pd-pick-");
  const framesDir = join(root, "frames");
  writeSequence(framesDir, [solidFrame(2, 2, [255, 0, 0]), solidFrame(2, 2, [0, 255, 0])]);
  const r = publishPicker({
    framesDir,
    clipId: "hover",
    root,
    fps: 8,
    context: "hover -> enemy.tscn",
  });
  assert.match(
    r.htmlPath.replaceAll("\\", "/"),
    /\.playdreams\/var\/jen\/companion\/frame-picker\/hover\.html$/,
  );
  assert.equal(r.frameCount, 2);
  assert.match(
    r.session.play.src,
    /^\.playdreams\/var\/jen\/companion\/frame-picker\/hover\.html$/,
  );
  assert.ok(
    !r.session.play.src.includes("\\"),
    "companion asset refs are forward-slash project-relative",
  );
  assert.match(readFileSync(r.sessionPath, "utf8"), /"mode": "playtest"/);
  assert.throws(() => publishPicker({ framesDir: join(root, "empty"), root }), /no PNG frames/);
});

test("readPick pulls the answer out of the reply inbox, latest reply wins", () => {
  const scope = "session:art-frame-picker-hover";
  const pick = readPick("art-frame-picker-hover", {
    replies: [
      { scope, ref: "loop-in", comment: "5" },
      { scope, ref: "loop-in", comment: "12" }, // they corrected themselves
      { scope, ref: "loop-out", comment: "frame 48 looks right" },
      { scope, ref: "pingpong", verdict: "yes" },
      { scope: "session:other", ref: "loop-in", comment: "999" },
    ],
  });
  assert.deepEqual(pick, {
    answered: true,
    inFrame: 12,
    outFrame: 48,
    pingpong: true,
    eventFrame: null,
  });
});

test("readPick reports unanswered rather than inventing a window", () => {
  const pick = readPick("art-frame-picker-hover", { replies: [] });
  assert.equal(pick.answered, false);
  assert.equal(pick.inFrame, null);
  assert.equal(pick.pingpong, false);
});
