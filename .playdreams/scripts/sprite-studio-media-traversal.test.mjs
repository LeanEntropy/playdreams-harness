// The negative half of the media handler: every shape that must NOT resolve to a file, plus
// the two controls that only a filesystem can exercise — a symlinked path that leaves the
// store, and a file that disappears between resolve and read.
import assert from "node:assert/strict";
import { renameSync, rmSync, symlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";
import { ctx, fakeRes, get, store, TOKEN } from "./lib/sprite-studio-media-fixture.mjs";
import { handleMedia, mediaSegments, parseMediaUrl, resolveMedia } from "./sprite-studio-media.mjs";
import { paths } from "./sprite-studio-paths.mjs";

// Each entry is [attack form, URL]. All of them are sent WITH a valid token, so nothing here
// is refused by authentication — only by parsing, containment or the allowlist.
const ATTACKS = [
  ["plain traversal", "/media/art-studio/../../.env"],
  ["traversal mid-path", "/media/art-studio/goblin/../../ledger/events.jsonl"],
  ["percent-encoded traversal", "/media/art-studio/%2e%2e%2f%2e%2e%2fetc/passwd"],
  ["double-encoded traversal", "/media/art-studio/%252e%252e%252fsecret/1.png"],
  ["encoded separator smuggling", "/media/art-studio/goblin%2f..%2freference/1.png"],
  ["encoded separator only", "/media/art-studio/goblin%2freference%2f1.png"],
  ["windows backslash", "/media/art-studio/goblin\\reference\\1.png"],
  ["encoded backslash traversal", "/media/art-studio/goblin%5c..%5c1.png"],
  ["absolute posix path", "/media/art-studio//etc/passwd"],
  ["UNC share", "/media/art-studio/%5c%5cserver%5cshare%5cx.png"],
  ["drive letter", "/media/art-studio/C:/Windows/win.ini"],
  ["encoded drive letter", "/media/art-studio/C%3a%2fWindows%2fwin.ini"],
  ["null byte in leaf", "/media/art-studio/goblin/reference/1.png%00.txt"],
  ["null byte in id", "/media/art-studio/goblin%00/reference/1.png"],
  ["trailing newline", "/media/art-studio/goblin/reference/1.png%0a"],
  ["fullwidth unicode id", "/media/art-studio/%EF%BD%87oblin/reference/1.png"],
  ["overlong utf-8 dot", "/media/art-studio/goblin/reference/%C0%AE%C0%AE"],
  ["malformed percent escape", "/media/art-studio/goblin/reference/%.png"],
  ["non-media extension", "/media/art-studio/goblin/reference/1.exe"],
  ["media extension as infix", "/media/art-studio/goblin/reference/1.png.env"],
  ["dot segment", "/media/art-studio/./goblin/reference/1.png"],
  ["dot segment mid-path", "/media/art-studio/goblin/./reference/1.png"],
  ["extra segment", "/media/art-studio/goblin/reference/sub/1.png"],
  ["missing segment", "/media/art-studio/goblin/1.png"],
  ["prefix confusion", "/media/sprite-studio-evil/goblin/reference/1.png"],
  ["prefix without separator", "/media/art-studio"],
  ["uppercased prefix", "/MEDIA/SPRITE-STUDIO/goblin/reference/1.png"],
  ["reserved device name", "/media/art-studio/con/reference/1.png"],
  ["uppercase id", "/media/art-studio/Goblin/reference/1.png"],
  ["unknown kind", "/media/art-studio/goblin/clip/1.png"],
];

// Pinned directly: with today's strict id shape these two checks are unreachable through
// parseMediaUrl (ID_RE and the segment count reject the same inputs first), so without a test
// at this level a refactor could delete them and leave the suite green.
test("a decoded segment may never carry a separator or a control character", () => {
  assert.deepEqual(mediaSegments("/media/art-studio/a/b/c"), ["a", "b", "c"]);
  assert.deepEqual(mediaSegments("/media/art-studio/go%62lin/reference/1.png"), [
    "goblin",
    "reference",
    "1.png",
  ]);
  for (const bad of [
    // An encoded separator must not manufacture or erase a segment boundary, even when the
    // resulting segment count would otherwise be right.
    "/media/art-studio/goblin%2freference/reference/1.png",
    "/media/art-studio/goblin%5creference/reference/1.png",
    "/media/art-studio/goblin%00/reference/1.png",
    "/media/art-studio/goblin%0a/reference/1.png",
    "/media/art-studio/goblin%7f/reference/1.png",
    "/media/art-studio/a/%2e%2e/c",
    "/media/art-studio/a/%2e/c",
    "/media/art-studio/a//c",
  ])
    assert.equal(mediaSegments(bad), null, bad);
});

test("no attack form parses into a media reference", () => {
  for (const [form, url] of ATTACKS) assert.equal(parseMediaUrl(url), null, `${form}: ${url}`);
});

test("no attack form is served, even holding a valid token", async () => {
  const root = store("ss-media-attack-");
  for (const [form, url] of ATTACKS) {
    const res = fakeRes();
    await handleMedia(get(url), res, ctx(root));
    assert.equal(res.statusCode, 404, `${form}: ${url}`);
    assert.equal(res.headers["X-Content-Type-Options"], "nosniff", form);
  }
});

test("a refusal leaks neither a filesystem path nor the token", async () => {
  const root = store("ss-media-leak-");
  // Bodies this module authors itself must be one of two fixed strings — a resolver message
  // (which does carry the id and, via assertContained, a real path) must never reach the wire.
  const OURS = new Set(["not found", "method not allowed"]);
  const ours = [];
  const all = [];
  for (const [, url] of ATTACKS) {
    const res = fakeRes();
    await handleMedia(get(url), res, ctx(root));
    ours.push(res.body);
  }
  for (const mutate of [
    // The token gate, the method gate, and a resolver failure on a real but absent revision.
    (r) => {
      r.headers = { host: r.headers.host };
    },
    (r) => {
      r.method = "POST";
    },
    (r) => {
      r.url = "/media/art-studio/goblin/reference/4242.png";
    },
  ]) {
    const req = get("/media/art-studio/goblin/reference/1.png");
    mutate(req);
    const res = fakeRes();
    await handleMedia(req, res, ctx(root));
    assert.notEqual(res.statusCode, 200);
    all.push(res.body);
  }
  for (const body of ours) assert.ok(OURS.has(String(body)), String(body));
  // Whoever authored it, no refusal body may carry a path, an id or the secret.
  for (const body of [...ours, ...all]) {
    const text = String(body);
    assert.ok(!text.includes(root), text);
    assert.ok(!text.includes(sep), text);
    assert.ok(!text.includes(TOKEN), text);
    assert.ok(!text.includes("goblin"), text);
    assert.ok(!text.includes("references"), text);
  }
});

// The built-in `reference` kind builds its path through `paths()` (already contained) and always
// ends `.png`, so neither of resolveMedia's own two checks is reachable through it — the symlink
// test above pins only the CONJUNCTION of this module's check and the one inside paths(). An
// injected kind bypasses paths() entirely, which is exactly the position plan 2's kinds could end
// up in, and turns "this module enforces it for every kind" from an intention into a test.
test("resolveMedia contains a path an injected kind built outside the store", () => {
  const root = store("ss-media-kind-escape-");
  assert.throws(
    () =>
      resolveMedia(
        root,
        { kind: "rogue" },
        { kinds: { rogue: (r) => join(r, "..", "outside.png") } },
      ),
    (e) => e.code === "PATH_ESCAPE",
  );
});

test("resolveMedia refuses a contained path whose extension is not on the allowlist", () => {
  const root = store("ss-media-kind-ext-");
  assert.throws(
    () => resolveMedia(root, { kind: "rogue" }, { kinds: { rogue: (r) => join(r, "notes.txt") } }),
    (e) => e.code === "NOT_FOUND",
  );
});

test("containment holds AFTER resolution: a symlinked images dir leaving the store is refused", async () => {
  const root = store("ss-media-symlink-");
  // The bytes live in the store-level collection now; escaping THAT dir is the equivalent attack.
  const inside = paths(root).imagesDir;
  const outside = join(root, "..", "escaped-images");
  renameSync(inside, outside);
  try {
    // A junction on Windows, a plain symlink elsewhere — neither needs elevation.
    symlinkSync(outside, inside, "junction");
  } catch (e) {
    // If the box forbids links entirely there is nothing to prove here; do not fake a pass.
    assert.ok(["EPERM", "EACCES", "ENOSYS"].includes(e.code), `unexpected: ${e.code}`);
    return;
  }
  // The binding is still indexed and the bytes still exist — only the RESOLVED location moved.
  const ref = { characterId: "goblin", kind: "reference", index: 1 };
  assert.throws(
    () => resolveMedia(root, ref),
    (e) => e.code === "PATH_ESCAPE",
  );
  const res = fakeRes();
  await handleMedia(get("/media/art-studio/goblin/reference/1.png"), res, ctx(root));
  assert.equal(res.statusCode, 404);
  assert.ok(!String(res.body).includes("escaped-images"));
});

test("a file that vanishes between resolve and read is a 404, never an unhandled rejection", async () => {
  const root = store("ss-media-vanish-");
  // The bound image's bytes: indexed in images.json, gone from disk. The resolver still succeeds
  // (the record is present), the read cannot. i-001/"a" is what the fixture bound.
  const file = paths(root).imageFile("i-001", "a");
  rmSync(file);
  const res = fakeRes();
  await handleMedia(get("/media/art-studio/goblin/reference/1.png"), res, ctx(root));
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers["Cache-Control"], "no-store");
});
