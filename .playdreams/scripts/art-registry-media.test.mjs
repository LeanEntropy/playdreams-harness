import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  classifyLocation,
  isMediaPath,
  locationContext,
  MEDIA_EXT,
  probeMedia,
  toRepoRel,
} from "./art-registry-media.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const dir = makeTempDir("art-media-");
const put = (name, buf) => {
  const p = join(dir, name);
  writeFileSync(p, buf);
  return p;
};

function jpegSof0(w, h) {
  const app0 = Buffer.from([
    0xff,
    0xe0,
    0x00,
    0x10,
    ...Buffer.from("JFIF\0"),
    1,
    1,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
  ]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 3]);
  const comps = Buffer.from([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, comps, Buffer.from([0xff, 0xd9])]);
}

function gif(w, h) {
  const b = Buffer.alloc(13);
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}

function webpVp8x(w, h) {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(22, 4);
  b.write("WEBP", 8, "latin1");
  b.write("VP8X", 12, "latin1");
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
}

test("MEDIA_EXT and isMediaPath cover the image, video and model kinds", () => {
  for (const e of ["png", "jpg", "jpeg", "webp", "gif", "svg"])
    assert.equal(MEDIA_EXT[e]?.kind, "image", e);
  for (const e of ["mp4", "webm", "mov"]) assert.equal(MEDIA_EXT[e]?.kind, "video", e);
  assert.equal(MEDIA_EXT.png.mediaType, "image/png");
  assert.equal(isMediaPath("a/B.PNG"), true);
  assert.equal(isMediaPath("clip.mov"), true);
  assert.equal(isMediaPath("model.glb"), true);
  assert.equal(isMediaPath("model.bin"), false);
  assert.equal(isMediaPath("noext"), false);
});

test("probeMedia reads PNG dims from IHDR and hashes the bytes", () => {
  const png = encodePng({ width: 37, height: 19, data: Buffer.alloc(37 * 19 * 4, 200) });
  const p = put("a.png", png);
  const r = probeMedia(p);
  assert.equal(r.w, 37);
  assert.equal(r.h, 19);
  assert.equal(r.kind, "image");
  assert.equal(r.mediaType, "image/png");
  assert.equal(r.bytes, png.length);
  assert.equal(r.sha256, createHash("sha256").update(readFileSync(p)).digest("hex"));
});

test("probeMedia reads JPEG SOF0, GIF and WEBP VP8X dims", () => {
  assert.deepEqual(pick(probeMedia(put("a.jpg", jpegSof0(640, 480)))), [640, 480, "image/jpeg"]);
  assert.deepEqual(pick(probeMedia(put("a.gif", gif(12, 34)))), [12, 34, "image/gif"]);
  assert.deepEqual(pick(probeMedia(put("a.webp", webpVp8x(300, 200)))), [300, 200, "image/webp"]);
});
const pick = (r) => [r.w, r.h, r.mediaType];

test("probeMedia: svg has null dims, mp4 is a video with null dims", () => {
  const s = probeMedia(put("a.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')));
  assert.equal(s.kind, "image");
  assert.equal(s.w, null);
  assert.equal(s.h, null);
  const v = probeMedia(put("a.mp4", Buffer.from("....ftypisom")));
  assert.equal(v.kind, "video");
  assert.equal(v.mediaType, "video/mp4");
  assert.equal(v.w, null);
  assert.equal(v.bytes, 12);
});

test("probeMedia accepts an injected fsLike", () => {
  const buf = gif(5, 6);
  const r = probeMedia("/virtual/x.gif", { fsLike: { readFileSync: () => buf } });
  assert.deepEqual(pick(r), [5, 6, "image/gif"]);
});

const cases = {
  subdir: [
    { gameDir: "Game", gameDirMode: "subdir" },
    [
      ["Game/art/a.png", "build"],
      ["art/a.png", "wip"],
      ["art/marketing/i.png", "marketing"],
      ["fastlane/metadata/android/en-US/images/icon.png", "marketing"],
      ["store-bundle/x.png", "marketing"],
      ["docs/marketing/x.png", "marketing"],
      [".playdreams/var/jen/sprite-studio/images/x.png", "studio"],
      [".playdreams/var/jen/other/x.png", "excluded"],
      [".playdreams/var/figma-review/x.png", "excluded"],
      [".playdreams/var/tmp/studio-chrome/x.png", "excluded"],
      [".playdreams/var/companion/x.png", "excluded"],
      [".playdreams/var/some-new-dir/x.png", "excluded"],
      ["Game/.godot/imported/x.png", "excluded"],
      ["Game/screenshots/s.png", "screenshot"], // the Screenshots chip (owner request 2026-12-16)
      ["node_modules/p/x.png", "excluded"],
      ["Game/Library/x.png", "excluded"],
      ["Game/Assets/x.png", "build"],
      [".claude/x.png", "excluded"],
      [".playdreams/skills/x.png", "excluded"],
      [".worktrees/x/art/a.png", "excluded"],
      [".worktrees/x/Game/a.png", "excluded"],
      ["art/.worktrees/a.png", "wip"],
      [".tmp/test-run-x/art/a.png", "excluded"],
      ["art/.tmp/a.png", "wip"],
    ],
  ],
  "repo-root": [
    { gameDir: ".", gameDirMode: "repo-root" },
    [
      ["art/a.png", "build"],
      ["docs/a.png", "wip"],
      [".playdreams/var/jen/x.png", "excluded"],
      [".playdreams/var/jen/sprite-studio/x.png", "studio"],
      [".playdreams/var/art/registry/blobs/x.png", "excluded"],
      ["fastlane/x.png", "marketing"],
      ["dist/x.png", "excluded"],
    ],
  ],
  "prototypes-workspace": [
    { gameDir: ".", gameDirMode: "prototypes-workspace" },
    [
      ["prototypes/p1/assets/x.png", "build"],
      ["prototypes/p1/node_modules/x.png", "excluded"],
      ["prototypes/x.png", "wip"],
      ["art/x.png", "wip"],
    ],
  ],
  "unset-root": [{ gameDir: ".", gameDirMode: "unset" }, [["art/a.png", "wip"]]],
  "unset-subdir": [
    { gameDir: "Game", gameDirMode: "unset" },
    [
      ["Game/a.png", "build"],
      ["art/a.png", "wip"],
    ],
  ],
};

for (const [name, [ctx, rows]] of Object.entries(cases)) {
  test(`classifyLocation table: ${name}`, () => {
    for (const [rel, want] of rows)
      assert.equal(classifyLocation(rel, ctx), want, `${name}: ${rel}`);
  });
}

test("locationContext reads gameDir and gameDirMode from config.json", () => {
  const root = makeTempDir("art-media-cfg-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ gameDir: "Game/", gameDirMode: "subdir" }),
  );
  // The fields this test owns; other context fields (e.g. excludeDirs) are tested where they live.
  const pick = ({ gameDir, gameDirMode, devRepo, godotRoot }) => ({
    gameDir,
    gameDirMode,
    devRepo,
    godotRoot,
  });
  assert.deepEqual(pick(locationContext(root)), {
    gameDir: "Game",
    gameDirMode: "subdir",
    devRepo: false,
    godotRoot: null,
  });
  writeFileSync(join(root, "project.godot"), ""); // not the game dir: no res:// there
  assert.equal(locationContext(root).godotRoot, null);
  mkdirSync(join(root, "Game"), { recursive: true });
  writeFileSync(join(root, "Game/project.godot"), "");
  assert.equal(locationContext(root).godotRoot, "Game");
  const bare = makeTempDir("art-media-bare-");
  assert.deepEqual(pick(locationContext(bare)), {
    gameDir: ".",
    gameDirMode: "unset",
    devRepo: false,
    godotRoot: null,
  });
});

test("engine build output is excluded: android/build under res://, .gradle and intermediates anywhere", () => {
  const ctx = { gameDir: "Game", gameDirMode: "subdir", godotRoot: "Game" };
  assert.equal(classifyLocation("Game/android/build/res/icon.png", ctx), "excluded");
  assert.equal(classifyLocation("Game/android/icon.png", ctx), "build");
  assert.equal(classifyLocation("Game/android/build-4.7.1.stable/icon.png", ctx), "excluded");
  assert.notEqual(classifyLocation("Game/android/build-icons/icon.png", ctx), "excluded");
  assert.equal(classifyLocation("android/build/x.png", ctx), "wip", "outside res://");
  assert.equal(classifyLocation("Game/android/build/x.png", { ...ctx, godotRoot: null }), "build");
  assert.equal(classifyLocation("android/build/x.png", { godotRoot: "." }), "excluded");
  assert.equal(classifyLocation("art/a/.gradle/x.png", ctx), "excluded");
  assert.equal(classifyLocation("Game/x/intermediates/y.png", ctx), "excluded");
});

test("toRepoRel normalises and refuses paths outside the repo", () => {
  const root = makeTempDir("art-media-root-");
  assert.equal(toRepoRel(root, join(root, "art", "a.png")), "art/a.png");
  assert.equal(toRepoRel(root, "art\\sub\\a.png"), "art/sub/a.png");
  assert.equal(toRepoRel(root, "./art/a.png"), "art/a.png");
  assert.throws(
    () => toRepoRel(root, join(root, "..", "elsewhere.png")),
    (e) => e.code === "OUTSIDE_REPO",
  );
  assert.throws(
    () => toRepoRel(root, "../x.png"),
    (e) => e.code === "OUTSIDE_REPO",
  );
});

// Fix 1 (plan 2026-12-13 gallery flood): a gitignored path is excluded, after studio and marketing.
const ignoredUnder = (...dirs) => ({
  ok: true,
  reason: null,
  ignoredDirs: dirs,
  statusOf: (r) => (dirs.some((d) => r.startsWith(`${d}/`)) ? "ignored" : "tracked"),
});
test("classifyLocation: gitignored paths are excluded unless allowed, studio or marketing", () => {
  const ws = { gameDir: ".", gameDirMode: "prototypes-workspace" };
  const git = ignoredUnder("prototypes/x/renders", ".playdreams/var", "art/marketing");
  const rel = "prototypes/x/renders/a.png";
  assert.equal(classifyLocation(rel, ws), "build", "no ctx.git: today's class");
  assert.equal(classifyLocation(rel, { ...ws, git }), "excluded");
  assert.equal(classifyLocation("prototypes/x/renders/_", { ...ws, git }), "excluded", "dir probe");
  const allowed = { ...ws, git, gitAllow: ["prototypes/x/renders"] };
  assert.ok(["build", "wip"].includes(classifyLocation(rel, allowed)));
  assert.equal(
    classifyLocation(".playdreams/var/jen/sprite-studio/a.png", { ...ws, git }),
    "studio",
  );
  assert.equal(classifyLocation("art/marketing/a.png", { ...ws, git }), "marketing");
  assert.equal(classifyLocation("prototypes/x/public/a.png", { ...ws, git }), "build", "tracked");
});

test("locationContext: respectGitignore false leaves git facts off", () => {
  const root = makeTempDir("art-media-nogit-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({
      engine: "web",
      artStudio: { respectGitignore: false, gitignoredArt: ["gen/", "../x"] },
    }),
  );
  const ctx = locationContext(root);
  assert.equal(ctx.git?.ok, false);
  assert.equal(ctx.git?.statusOf?.("a/b.png"), "unknown");
  assert.deepEqual(ctx.gitAllow, ["gen"]);
  assert.equal(ctx.engine, "web", "the engine rides the context (served-dir In Game)");
});
