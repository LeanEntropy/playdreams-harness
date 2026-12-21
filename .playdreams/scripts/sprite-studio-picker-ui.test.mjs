import assert from "node:assert/strict";
import { test } from "node:test";
import {
  renderError,
  renderTakeList,
  renderUploadForm,
  renderUploadState,
} from "./sprite-studio-assets/list-view.js";
import {
  parseTakeKey,
  renderAnimColumn,
  renderClipPlayer,
  renderExportResult,
  renderExportSlot,
  renderMatteReport,
  renderMatteState,
  renderSaveState,
  renderSeamReadout,
  renderSequence,
  renderSheetJson,
  renderSheetSummary,
  renderStageActions,
  renderStride,
  renderStrip,
  renderTakeChips,
  renderWorkspace,
  takeKey,
} from "./sprite-studio-assets/picker-view.js";
import { apiFetch, esc, requestInit } from "./sprite-studio-assets/ss-common.js";

test("apiFetch returns GLB bytes and forwards the page generation and model ticket", async () => {
  const previous = globalThis.SS_PAGE;
  globalThis.SS_PAGE = { generation: "host-42" };
  try {
    const fetch = async (_url, init) => {
      assert.equal(init.headers["X-PD-Generation"], "host-42");
      assert.equal(init.headers["X-Project-Ticket"], "ticket");
      return new Response(new Uint8Array([0, 255]), {
        headers: { "Content-Type": "model/gltf-binary" },
      });
    };
    const data = await apiFetch("characters/model", { ticket: "ticket" }, { fetch, token: "tk" });
    assert.ok(data instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(data)], [0, 255]);
  } finally {
    if (previous === undefined) delete globalThis.SS_PAGE;
    else globalThis.SS_PAGE = previous;
  }
});

const FRAMES = [1, 2, 3, 4].map((index) => ({
  index,
  url: `/media/art-studio/hero/frame/walk/t-001/clean/${index}.png`,
}));
const TAKE = {
  characterId: "hero",
  actionId: "walk",
  takeId: "t-001",
  displayName: "Hero",
  kind: "loop",
  sourceFps: 24,
  frames: FRAMES,
  rev: 3,
};

test("a take key round-trips and refuses anything that is not three ids", () => {
  assert.equal(takeKey(TAKE), "hero/walk/t-001");
  assert.deepEqual(parseTakeKey("hero/walk/t-001"), {
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
  });
  for (const bad of ["hero/walk", "hero/walk/t-1", "../walk/t-001", "Hero/walk/t-001", null])
    assert.equal(parseTakeKey(bad), null, String(bad));
});

test("the clip list escapes what it shows and emits media as data-src only", () => {
  assert.match(renderTakeList([]), /No clips yet/);
  const html = renderTakeList([
    { ...TAKE, displayName: '<img src=x onerror="1">', frameCount: 4, thumbUrl: FRAMES[0].url },
  ]);
  assert.equal(html.includes("<img src=x"), false);
  assert.match(html, /class="tile"[^>]*data-take="hero\/walk\/t-001"/);
  assert.equal(
    /<img[^>]*\ssrc=/.test(`${html}${renderStrip({ frames: FRAMES, order: [], focus: 1 })}`),
    false,
  );
});

test("a broken clip row renders as a non-clickable broken tile carrying its error", () => {
  const html = renderTakeList([
    {
      characterId: "hero",
      actionId: "walk",
      takeId: "t-001",
      displayName: "Hero",
      error: "BAD_TAKE_RECORD",
    },
  ]);
  assert.match(html, /broken/i);
  assert.match(html, /BAD_TAKE_RECORD/);
  assert.equal(/data-take=/.test(html), false, "a broken clip is not clickable into the picker");
});

test("the strip marks the focus and numbers picked frames by first play position", () => {
  const html = renderStrip({ frames: FRAMES, order: [3, 1, 3], focus: 2 });
  assert.equal((html.match(/data-index=/g) ?? []).length, 4);
  assert.match(html, /class="cell pick" data-index="1"[^>]*>.*?<i class="pos">2<\/i>/s);
  assert.match(html, /class="cell mark" data-index="2"/);
  assert.match(html, /class="cell pick" data-index="3"[^>]*>.*?<i class="pos">1<\/i>/s);
});

test("the play order row has one draggable cell per position with nudge, hold and remove", () => {
  const html = renderSequence({ frames: FRAMES, order: [3, 1, 1], focus: 1 });
  assert.equal((html.match(/data-pos=/g) ?? []).length, 3);
  assert.match(html, /data-pos="0"[^>]*draggable="true"[^>]*>.*?<b>3<\/b>/s);
  for (const act of ['data-move="-1"', 'data-move="1"', "data-hold", "data-remove"])
    assert.equal(html.split(act).length - 1, 3, act);
  assert.match(renderSequence({ frames: FRAMES, order: [], focus: 1 }), /class="empty"/);
});

test("the workspace is the design's three columns, class names only", () => {
  const html = renderWorkspace(TAKE);
  for (const s of [
    'class="ws"',
    'class="ws-rail"',
    'class="ws-anim"',
    'class="ws-src"',
    'id="strip"',
    'id="seq"',
    'id="focus-img"',
    'id="select-all"',
    'id="clear"',
    'id="stride-start"',
    'id="stride-skip"',
    'id="stride-select"',
  ])
    assert.ok(html.includes(s), s);
  assert.equal(/\sstyle="/.test(html), false);
});

test("take chips render one per take, mark the selected one, and warn what an approval restales", () => {
  const html = renderTakeChips({
    takes: [
      { takeId: "t-001", current: false },
      { takeId: "t-002", current: true },
    ],
    selectedTakeId: "t-002",
  });
  // One clickable chip per take, each carrying its take id as the approval target.
  assert.equal((html.match(/data-approve-take=/g) ?? []).length, 2);
  assert.match(html, /data-approve-take="t-001"/);
  // The selected chip is marked (class + aria) and t-001 is not.
  assert.match(
    html,
    /class="chip take-chip sel"[^>]*data-approve-take="t-002"[^>]*aria-current="true"/,
  );
  assert.equal(/data-approve-take="t-001"[^>]*aria-current/.test(html), false);
  // The warning names EXACTLY the four things approval restales.
  for (const target of [/selection/, /matte/, /sheet/, /export/]) assert.match(html, target);
  assert.equal(/\sstyle="/.test(html), false);
  // The workspace mounts the chip row (empty takes list is tolerated — the warning still renders).
  assert.match(renderWorkspace(TAKE), /id="take-chips"/);
  assert.equal(
    renderTakeChips({ takes: [{ takeId: '"><b>x', current: false }] }).includes("<b>x"),
    false,
  );
});

test("the clip player renders only for a servable clip, as a token-fetched <video> with no src", () => {
  assert.equal(renderClipPlayer(TAKE), "", "no clipUrl means no player");
  const url = "/media/art-studio/hero/walk/t-001.mp4?v=abc123";
  const html = renderClipPlayer({ ...TAKE, clipUrl: url });
  assert.match(html, /<video[^>]*id="clip-video"/);
  assert.match(
    html,
    /class="clip-viewer" data-kind="take"[\s\S]*role="separator"/,
    "the shared clip viewer",
  );
  // The media url rides on data-clip, never a bare src the browser would fetch without the token.
  assert.match(html, new RegExp(`data-clip="${url.replace(/[.?/]/g, "\\$&")}"`));
  assert.equal(/<video[^>]*\ssrc=/.test(html), false);
  assert.equal(/\sstyle="/.test(html), false);
  // A hostile clipUrl is escaped, not reflected raw into the attribute.
  assert.equal(renderClipPlayer({ ...TAKE, clipUrl: '"><script>x' }).includes("<script>x"), false);
  // The workspace shows the player when the take carries a clip, and omits it otherwise.
  assert.equal(/id="clip-video"/.test(renderWorkspace(TAKE)), false);
  assert.match(renderWorkspace({ ...TAKE, clipUrl: url }), /id="clip-video"/);
});

test("the stride control offers Start/Skip inputs bounded to the clip and a set button", () => {
  const html = renderStride(16);
  for (const s of ['id="stride-start"', 'id="stride-skip"', 'id="stride-select"'])
    assert.ok(html.includes(s), s);
  assert.match(html, /id="stride-start"[^>]*min="1"[^>]*max="16"/);
  assert.match(html, /id="stride-skip"[^>]*min="0"/);
  assert.equal(/\sstyle="/.test(html), false);
});

test("errors are escaped; a missing token says how to open the page", () => {
  const html = renderError({ code: "X", message: "<script>" });
  assert.equal(html.includes("<script>"), false);
  assert.match(renderError({ code: "BAD_TOKEN", message: "m" }), /link the studio server printed/);
});

test("apiFetch sends the token, JSON and If-Match, and throws the server's code", async () => {
  assert.deepEqual(requestInit({ method: "PUT", body: { a: 1 }, ifMatch: 4, token: "tk" }), {
    method: "PUT",
    headers: { "X-Sprite-Studio-Token": "tk", "Content-Type": "application/json", "If-Match": "4" },
    body: '{"a":1}',
    cache: "no-store",
  });
  const fetch = async () => ({
    ok: false,
    status: 409,
    json: async () => ({ ok: false, code: "REVISION_CONFLICT", error: "stale" }),
  });
  await assert.rejects(
    apiFetch("x", {}, { fetch, token: "tk" }),
    (e) => e.code === "REVISION_CONFLICT" && e.status === 409,
  );
  assert.equal(esc(`<"'&>`), "&lt;&quot;&#39;&amp;&gt;");
});

test("the animation column has the stage, playback controls and save", () => {
  const html = renderAnimColumn();
  for (const id of [
    "live-img",
    "live-empty",
    "live-pos",
    "live-len",
    "seam-read",
    "rng-fps",
    "v-fps",
    "pingpong",
    "play",
    "save",
    "save-state",
  ])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /min="1" max="60" value="12"/);
});

test("the save state names unsaved work and the last save, and escapes a notice", () => {
  assert.match(renderSaveState({ dirty: true, canSave: true }), /unsaved/);
  assert.match(
    renderSaveState({ dirty: false, savedAt: "2026-09-14T10:00:00.000Z" }),
    /saved 10:00:00/,
  );
  assert.match(renderSaveState({ dirty: true, canSave: false }), /at least 2 frames/);
  assert.equal(renderSaveState({ notice: "<x>" }).includes("<x>"), false);
});

test("the upload form takes ids and one video, and its state line is escaped", () => {
  const html = renderUploadForm();
  for (const s of [
    'id="upload-form"',
    'name="characterId"',
    'name="actionId"',
    'id="clip-file"',
    'accept="video/mp4,video/quicktime,video/webm"',
  ])
    assert.ok(html.includes(s), s);
  assert.match(renderUploadState({ state: "extracting" }), /extracting/);
  assert.equal(renderUploadState({ state: "failed", error: "<x>" }).includes("<x>"), false);
});

test("stage actions: approve, build and the sheet fold; summaries are exact and escaped", () => {
  for (const id of [
    "approve-clean",
    "matte-verdict",
    "matte-report",
    "matte-state",
    "build-sheet",
    "sheet-fold",
    "sheet-img",
    "sheet-sum",
    "sheet-json",
    "export-slot",
  ])
    assert.ok(renderStageActions().includes(`id="${id}"`), id);
  assert.match(renderMatteState(null), /not approved/);
  for (const verdict of ["keyed-accepted", "keyed-adjusted", "opaque"])
    assert.match(
      renderMatteState({ verdict, approvedAt: "2026-09-14T10:00:00.000Z" }),
      new RegExp(`${verdict}[\\s\\S]*approved 10:00:00`),
      verdict,
    );
  const meta = {
    sheetWidth: 202,
    sheetHeight: 106,
    columns: 2,
    rows: 1,
    fps: 8,
    loop: true,
    pivot: { x: 0.5, y: 0.875 },
    texture: { padding: 2, extrude: 1 },
    frames: [1, 2],
    order: [0, 1, 1],
  };
  assert.equal(
    renderSheetSummary(meta),
    "2 cells · 3 in order · 2×1 · 202×106 px · padding 2 · extrude 1 · 8 fps · loop · pivot 0.5, 0.875",
  );
  assert.equal(renderSheetJson({ name: "<x>" }).includes("<x>"), false);
});

test("the matte report surfaces worst frames first as jump chips, flags disappearances informationally, and has NO re-include control", () => {
  assert.match(renderMatteReport(null), /No clean frames/);
  assert.match(renderMatteReport({ frameCount: 0 }), /No clean frames/);
  const report = {
    frameCount: 3,
    trackCount: 2,
    disappearances: [{ trackId: 1, lastFrame: 1, goneAt: 2 }],
    perFrame: [
      { index: 0, score: 0.1, componentCount: 1, tinyComponents: 0 },
      { index: 1, score: 0.1, componentCount: 2, tinyComponents: 0 },
      { index: 2, score: 0.7, componentCount: 1, tinyComponents: 0 },
    ],
    worstFirst: [2, 0, 1],
  };
  const html = renderMatteReport(report);
  // Worst-first: the first frame chip is frame 3 (index 2, the disappearance frame), not frame 1.
  const first = html.indexOf('data-review-frame="3"');
  const second = html.indexOf('data-review-frame="1"');
  assert.ok(first >= 0 && first < second, "the worst frame is listed first");
  assert.match(html, /vanished at frame 3/); // goneAt 2 shown 1-based
  assert.match(html, /drop them if the matte failed/); // informational guidance, not a restore control
  // No control that claims to restore pixels it cannot (the review round-1 ruling).
  assert.equal(html.includes("data-include"), false, "there is no re-include control");
  assert.equal(html.includes("re-include"), false);
  // A stable, disappearance-free report says so rather than inventing a flag.
  assert.match(
    renderMatteReport({ frameCount: 2, disappearances: [], perFrame: [], worstFirst: [] }),
    /temporally stable/,
  );
});

test("the export result names the resource, the node, each animation and its offset, or the refusal", () => {
  assert.ok(renderExportSlot().includes('id="export-godot"'));
  const ok = renderExportResult({
    ok: true,
    resPath: "res://art/sprites/hero/hero.tres",
    animations: [{ name: "walk", frames: 5, fps: 8, loop: true, offset: { x: -2, y: -36 } }],
  });
  assert.match(ok, /res:\/\/art\/sprites\/hero\/hero\.tres/);
  assert.match(ok, /AnimatedSprite2D/);
  assert.match(ok, /walk: 5 frames, 8 fps, loop, offset \(-2, -36\)/);
  assert.equal(renderExportResult({ ok: false, error: "<b>" }).includes("<b>"), false);
});

test("a 200 whose body will not parse is BAD_JSON, not a silent empty success", async () => {
  const fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected end of JSON input");
    },
  });
  await assert.rejects(
    apiFetch("takes", {}, { fetch, token: "tk" }),
    (e) => e.code === "BAD_JSON" && e.status === 200,
  );
});

test("renderSeamReadout: bands follow the spec thresholds and never fabricate a score", () => {
  assert.match(renderSeamReadout(0), /seam 0\.0% <b>good<\/b>/);
  assert.match(renderSeamReadout(0.049), /class="seam good"/);
  assert.match(renderSeamReadout(0.05), /class="seam visible"/); // 5% is already visible
  assert.match(renderSeamReadout(0.12), /class="seam visible"/); // 12% is the top of visible
  assert.match(renderSeamReadout(0.1201), /class="seam bad"/);
  assert.match(renderSeamReadout(null), /seam &mdash;/);
  assert.doesNotMatch(renderSeamReadout(null), /class="seam (good|visible|bad)"/);
});
