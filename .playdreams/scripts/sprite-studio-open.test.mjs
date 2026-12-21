// "Open from gallery": the catalog the picker lists, a gallery clip loaded as a take (read in
// place, lineage recorded), and the containment refusals. No ffmpeg, no provider: extraction is
// injected, the import queue's child is a fake spawn.
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { callPicker, makeRepo, NOW, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { openClip } from "./sprite-studio-api-open.mjs";
import { writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { enqueueImport, idle } from "./sprite-studio-import-queue.mjs";
import { containedFile, pickCatalog, resolvePick, spritesModeFor } from "./sprite-studio-open.mjs";
import { readTakeRecord } from "./sprite-studio-takes.mjs";

const png = (w = 4, h = 4, v = 9) =>
  encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, v) });

function put(repo, rel, bytes) {
  mkdirSync(join(repo, rel, ".."), { recursive: true });
  writeFileSync(join(repo, rel), bytes);
  return recordArt(repo, { files: [join(repo, rel)], origin: "hand-authored" }).artId;
}

function gallery() {
  const { repo, root } = makeRepo("ss-open-");
  writeFileSync(
    join(repo, ".playdreams", "config.json"),
    JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }),
  );
  const ids = {
    clip: put(repo, "art/clips/walk.mp4", Buffer.from("stub mp4 bytes")),
    sheet: put(repo, "art/sheets/run.png", png(8, 4)),
    still: put(repo, "art/hero.png", png()),
    f1: put(repo, "art/fx/spark_001.png", png(2, 2, 1)),
    f2: put(repo, "art/fx/spark_002.png", png(2, 2, 2)),
    f3: put(repo, "art/fx/spark_003.png", png(2, 2, 3)),
  };
  writeFileSync(
    join(repo, "art/sheets/run.sheet.json"),
    JSON.stringify({ columns: 2, rows: 1, cellWidth: 4, cellHeight: 4 }),
  );
  return { repo, root, ctx: pickerCtx(root, repo), ids };
}

test("the catalog lists clips, sheets and numbered frame sets for Sprites, stills for a frame slot", () => {
  const g = gallery();
  const motion = pickCatalog(g.ctx, { accept: "motion" }).items.map((i) => `${i.kind}:${i.path}`);
  assert.ok(motion.includes("clip:art/clips/walk.mp4"), motion.join());
  assert.ok(motion.includes("sheet:art/sheets/run.png"));
  assert.ok(motion.includes("sequence:art/fx/spark_001.png"), "numbered PNGs form one frame set");
  assert.ok(!motion.some((m) => m.startsWith("image:")), "no stills in the Sprites picker");
  const seq = pickCatalog(g.ctx, { accept: "motion" }).items.find((i) => i.kind === "sequence");
  assert.equal(seq.frameCount, 3);
  const stills = pickCatalog(g.ctx, { accept: "image", text: "hero" }).items;
  assert.deepEqual(
    stills.map((i) => [i.kind, i.artId]),
    [["image", g.ids.still]],
  );
  assert.equal(
    pickCatalog(g.ctx, { accept: "motion", where: "game" }).total,
    0,
    "Where filters by category",
  );
  assert.equal(spritesModeFor(g.ctx, { id: g.ids.clip }), "clip");
  assert.equal(
    spritesModeFor(g.ctx, { id: g.ids.sheet }),
    "adopt",
    "a PNG with sheet metadata opens the adopt form (plan 2026-11-20 §6.5)",
  );
  assert.equal(
    spritesModeFor(g.ctx, { id: g.ids.still }),
    "start",
    "a still becomes the start frame",
  );
});

test("the catalog's Where uses the gallery's four categories; legacy build means In Game", () => {
  const g = gallery();
  put(g.repo, "Game/sprites/bird.png", png(8, 4));
  put(g.repo, "art/marketing/promo.png", png(8, 4));
  const where = (w) =>
    pickCatalog(g.ctx, { accept: "sheet", where: w })
      .items.map((i) => i.path)
      .sort();
  assert.deepEqual(where("game"), ["Game/sprites/bird.png"]);
  assert.deepEqual(where("build"), ["Game/sprites/bird.png"]);
  assert.deepEqual(where("marketing"), ["art/marketing/promo.png"]);
  assert.deepEqual(where("progress"), [], "nothing in a worktree or branch");
  assert.ok(where("").length > 2);
  assert.deepEqual(where("wip"), where(""), "a retired location is All");
});

test("pick video -> frames: the gallery clip is queued in place, with lineage, and becomes a take", async () => {
  const g = gallery();
  const seen = [];
  const out = openClip(
    g.ctx,
    { id: g.ids.clip },
    { characterId: "hero", actionId: "walk", fps: 12 },
    {
      enqueue: (_ctx, job) => {
        seen.push(job);
        return { uploadId: "u-1" };
      },
    },
  );
  const clipAbs = join(g.repo, "art/clips/walk.mp4");
  assert.equal(out.uploadId, "u-1");
  assert.equal(
    seen[0].sourcePath.toLowerCase(),
    clipAbs.toLowerCase(),
    "read in place, no staging copy",
  );
  assert.deepEqual(seen[0].lineage, {
    from: "gallery",
    artId: g.ids.clip,
    path: "art/clips/walk.mp4",
  });
  assert.equal(seen[0].fps, 12);
  // The same importer an upload runs (extraction injected): frames, keying, and the lineage.
  const deps = {
    preflight: () => ({ ok: true, bin: "ffmpeg" }),
    probe: () => ({ avgFrameRate: 24, width: 32, height: 32, durationS: 0.25 }),
    extract: ({ outDir }) =>
      listFrames(writeFrameFolder(outDir, 5, { ground: [255, 0, 255, 255] })),
  };
  const r = importClip(g.root, {
    characterId: "hero",
    actionId: "walk",
    video: seen[0].sourcePath,
    lineage: seen[0].lineage,
    now: NOW,
    deps,
  });
  assert.equal(r.cleanCount, 5);
  const rec = readTakeRecord(g.root, "hero", "walk", r.takeId);
  assert.equal(rec.lineage.artId, g.ids.clip);
  assert.equal(rec.lineage.sha256, rec.clip.sha256, "pinned by the imported bytes");
  assert.equal(readFileSync(clipAbs, "utf8"), "stub mp4 bytes", "the gallery file is untouched");
});

test("a queued gallery clip passes --video <repo file> and --lineage to the importer and is never removed", async () => {
  const g = gallery();
  const calls = [];
  const spawn = (_cmd, args) => {
    calls.push(args);
    const handlers = {};
    const child = {
      stdout: { on: (_e, f) => (handlers.out = f) },
      stderr: { on: () => {} },
      on: (e, f) => (handlers[e] = f),
    };
    setImmediate(() => {
      handlers.out?.(JSON.stringify({ ok: true, takeId: "t-001" }));
      handlers.close?.(0);
    });
    return child;
  };
  const clipAbs = join(g.repo, "art/clips/walk.mp4");
  const { uploadId } = enqueueImport(
    g.ctx,
    {
      characterId: "hero",
      actionId: "walk",
      sourcePath: clipAbs,
      kind: "mp4",
      lineage: { from: "gallery", artId: g.ids.clip, path: "art/clips/walk.mp4" },
    },
    { spawn },
  );
  await idle();
  const args = calls[0];
  assert.equal(args[args.indexOf("--video") + 1], clipAbs);
  assert.deepEqual(JSON.parse(args[args.indexOf("--lineage") + 1]).artId, g.ids.clip);
  assert.ok(existsSync(clipAbs), "a gallery source is never removed after import");
  const status = await callPicker(g.ctx, "GET", `upload/${uploadId}`);
  assert.equal(status.json.state, "done");
});

test("the HTTP routes: catalog, clip open and refusals answer through the picker gate", async () => {
  const g = gallery();
  const cat = await callPicker(g.ctx, "GET", "open/catalog?accept=motion");
  assert.equal(cat.status, 200);
  assert.ok(cat.json.items.length >= 3);
  const bad = await callPicker(g.ctx, "POST", "open/clip/hero/walk", { id: g.ids.still });
  assert.equal(bad.status, 400, "a still is not a clip");
  const missing = await callPicker(g.ctx, "POST", "open/image", { id: "nope-not-here" });
  assert.equal(missing.status, 404);
  const extra = await callPicker(g.ctx, "POST", "open/image", {
    id: g.ids.still,
    path: "art/hero.png",
  });
  assert.equal(extra.status, 400, "a path field is refused outright");
});

test("containment refusals: paths, escapes, absolute paths, links and tampered records", () => {
  const g = gallery();
  assert.throws(() => resolvePick(g.ctx, { path: "art/hero.png" }, "image"), { code: "BAD_FIELD" });
  assert.throws(() => resolvePick(g.ctx, { id: "../../etc" }, "image"), { code: "BAD_ID" });
  assert.throws(() => containedFile(g.repo, "../outside.png"), { code: "BAD_PATH" });
  assert.throws(() => containedFile(g.repo, join(g.repo, "art/hero.png")), { code: "BAD_PATH" });
  assert.throws(() => containedFile(g.repo, "C:/Windows/win.ini"), { code: "BAD_PATH" });
  // A registry record whose path was edited to leave the repo is refused at open time.
  const events = registryPaths(g.repo).events;
  const last = JSON.parse(readFileSync(events, "utf8").trim().split("\n").at(-1));
  const forged = { ...last, artId: "art-forged-1", file: { ...last.file, path: "../outside.png" } };
  appendFileSync(events, `${JSON.stringify(forged)}\n`);
  writeFileSync(join(g.repo, "..", "outside.png"), png());
  assert.throws(
    () => resolvePick(g.ctx, { id: "art-forged-1" }, "image"),
    (e) => ["BAD_PATH", "NOT_FOUND"].includes(e.code),
  );
  // A link inside the repo that points outside it.
  const outside = makeTempDir("ss-open-outside-");
  writeFileSync(join(outside, "x.png"), png());
  let linked = false;
  try {
    symlinkSync(outside, join(g.repo, "art", "linked"), "junction");
    linked = true;
  } catch {}
  if (linked) assert.throws(() => containedFile(g.repo, "art/linked/x.png"), { code: "BAD_PATH" });
});
