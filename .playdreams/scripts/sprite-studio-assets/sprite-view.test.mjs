// S6 (plan 2026-11-20 §6.5): the sprite workspace markup shows every source's prompts, model,
// service and cost, the current sheet, one video per state with its in/out marks, the frames with
// their durations; a source clip missing on this machine says so; the adopt form is pre-filled
// from its recorded source and names it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { adoptBody, columnsOf, renderAdoptForm } from "./sprite-adopt.js";
import { renderSpriteView, renderUnmapped } from "./sprite-view.js";
import { addStateBody, renderPending } from "./sprite-view-clip.js";

const F = (n) => `f-${String(n).repeat(16)}`;
const frame = (n) => ({
  file: `frames/${F(n)}.png`,
  sha256: String(n).repeat(64),
  w: 4,
  h: 4,
  from: null,
  trim: null,
});
const gen = {
  service: "fal",
  provider: "fal-ai",
  model: "wan-ai/wan-2-2/image-to-video",
  prompt: { user: "a sparrow <flaps>", sent: "a sparrow <flaps>" },
  negativePrompt: "blur",
  seed: 7,
  costUsd: 0.13,
  basis: "sidecar",
};
const src = (path, g) => ({
  kind: "video",
  path,
  sha256: "a".repeat(64),
  width: 720,
  height: 1280,
  durationSec: 5,
  fps: 30,
  codec: "h264",
  generation: g,
});

function view() {
  return {
    characterId: "sparrow",
    jsonRel: "art/sprites/sparrow/sparrow.sprite.json",
    role: "record",
    state: "fly",
    missingSources: ["s2"],
    doc: {
      id: "sparrow",
      rev: 2,
      displayName: "Café sparrow",
      kind: "character",
      cost: { totalUsd: 0.13 },
      sources: {
        s1: src("art/ui/wip/fly/clip.mp4", gen),
        s2: src("art/ui/wip/hop/clip.mp4", null),
      },
      frames: { [F(1)]: frame(1), [F(2)]: frame(2), [F(3)]: frame(3) },
      states: [
        {
          name: "fly",
          loop: true,
          repeat: null,
          direction: "pingpong",
          fps: 24,
          source: { ref: "s1", inSec: 1.733, outSec: 2.7, sampledFps: 30 },
          frames: [
            { frame: F(1), durationMs: 20 },
            { frame: F(2), durationMs: 30 },
          ],
          events: [{ name: "flap", pos: 1 }],
          pivot: null,
        },
        {
          name: "hop",
          loop: false,
          repeat: null,
          direction: "forward",
          fps: 12,
          source: { ref: "s2", inSec: 0, outSec: 1, sampledFps: 12 },
          frames: [{ frame: F(3), durationMs: 83 }],
          events: [],
          pivot: null,
        },
      ],
      exports: [],
      adoptedFrom: [],
    },
    media: {
      sheet: "/api/art-studio/sprite/file?path=x&sheet=1",
      frames: { [F(1)]: "/f1", [F(2)]: "/f2", [F(3)]: "/f3" },
      states: [
        { name: "fly", actionId: "fly", takeId: "t-001", rev: 3, clipUrl: "/media/clip-fly.mp4" },
        { name: "hop", actionId: "hop", takeId: "t-001", rev: 1, clipUrl: null },
      ],
    },
  };
}

test("the workspace shows prompts, model, service, seed and cost, escaped", () => {
  const html = renderSpriteView(view());
  for (const want of [
    "wan-ai/wan-2-2/image-to-video",
    "fal",
    "a sparrow &lt;flaps&gt;",
    "blur",
    ">7<",
    "$0.13",
    "not verified",
  ])
    assert.ok(html.includes(want), want);
  assert.ok(!html.includes("<flaps>"), "record text is escaped");
  assert.ok(html.includes("Caf&eacute;") || html.includes("Café"));
});

test("the current sheet, one video per state with in/out, frames with durations", () => {
  const html = renderSpriteView(view());
  assert.match(html, /data-src="\/api\/art-studio\/sprite\/file\?path=x&amp;sheet=1"/);
  assert.equal(
    (html.match(/<video /g) ?? []).length,
    1,
    "a clip on this machine plays; the other cannot",
  );
  assert.ok(html.includes('data-clip="/media/clip-fly.mp4"'));
  assert.ok(html.includes("in 1.733 s &middot; out 2.700 s &middot; sampled 30 fps"));
  assert.ok(html.includes("Source clip not available on this machine"));
  for (const ms of ["20 ms", "30 ms", "83 ms"]) assert.ok(html.includes(ms), ms);
  assert.equal((html.match(/class="sv-frame"/g) ?? []).length, 3);
  assert.ok(html.includes('data-src="/f2"'));
  assert.ok(html.includes("flap @ 2"));
  assert.ok(html.includes("pingpong"));
  assert.ok(html.includes('href="?take=sparrow/fly/t-001"'));
  assert.ok(html.includes('data-action="studio_sprite_save"'));
});

test("the adopt form is pre-filled from its source and names it", () => {
  const rects = Array.from({ length: 29 }, (_, i) => ({
    x: (i % 6) * 4,
    y: Math.floor(i / 6) * 4,
    w: 4,
    h: 4,
  }));
  const mode = {
    id: "a-1",
    mode: "adopt",
    path: "Game/assets/sparrow_fly_sheet.png",
    untrusted: {
      hints: {
        source: "config",
        from: "Game/config/sparrow_sheet_config.tres",
        rects,
        states: [
          { name: "sparrow_fly_sheet", frames: rects.map((_, i) => i), fps: 24, loop: true },
        ],
      },
    },
  };
  assert.equal(columnsOf(rects), 6);
  const html = renderAdoptForm(mode);
  assert.ok(
    html.includes(
      "29 frames &middot; 6 columns &middot; 24 fps &middot; from <b>Game/config/sparrow_sheet_config.tres</b>",
    ),
  );
  assert.ok(html.includes('value="sparrow-fly"'), "the sprite id is derived from the sheet name");
  const body = adoptBody(
    mode,
    { spriteId: "sparrow", kind: "character", fps: "12", inSec: "1.733", outSec: "" },
    { id: "a-2" },
  );
  assert.equal(body.hints.states[0].fps, 12);
  assert.deepEqual(body.sourceClip, {
    id: "a-2",
    inSec: 1.733,
    outSec: undefined,
    sampledFps: undefined,
  });
  assert.equal(mode.untrusted.hints.states[0].fps, 24, "the answer is not mutated");
});

test("a picked clip opens in the editor: its body, the pending progress, re-sample, what no longer maps (S8)", () => {
  const body = addStateBody("sparrow", "a-9", { inSec: 0, outSec: 34.1, sampledFps: Number.NaN });
  assert.deepEqual(body, { clipId: "a-9", characterId: "sparrow", inSec: 0, outSec: 34.1 });
  assert.deepEqual(addStateBody(null, "a-9"), { clipId: "a-9" }, "no sprite open: a new one");
  const status = { state: "extracting", raw: 40, clean: 12, total: 40 };
  const pending = renderPending({ state: "before_climb", status });
  assert.ok(pending.includes("before_climb"));
  assert.ok(pending.includes("raw 40/40") && pending.includes("clean 12/40"), pending);
  const html = renderSpriteView(view());
  assert.ok(html.includes('id="sv-rs-fps-0" value="30"'), "re-sample starts at the sampled rate");
  assert.ok(html.includes('data-rs="0"'));
  assert.ok(!html.includes('data-rs="1"'), "a state whose clip is not here cannot re-sample");
  const lost = renderUnmapped([{ pos: 1, frame: 15, timeSec: 0.467 }], [{ name: "flap", pos: 1 }]);
  assert.ok(lost.includes("1 selected frame(s) no longer map"));
  assert.ok(lost.includes("frame 15 at 0.467 s") && lost.includes("flap"));
  assert.ok(renderUnmapped([]).includes("every selected frame still maps"));
});
