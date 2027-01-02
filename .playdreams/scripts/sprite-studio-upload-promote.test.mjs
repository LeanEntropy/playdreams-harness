import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { putImage, readImage } from "./sprite-studio-collection.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore, readCharacter } from "./sprite-studio-store-core.mjs";
import { promoteUpload, receiveUpload, UPLOAD_LIMITS } from "./sprite-studio-upload.mjs";

const NOW = () => "2026-09-09T10:00:00.000Z";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

const tmpEntries = (root) => readdirSync(paths(root).tmp);

function req(body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const stream = Readable.from([buf]);
  stream.headers = {
    "content-type": "image/png",
    "content-length": String(buf.length),
    ...headers,
  };
  stream.method = "POST";
  return stream;
}

function rawChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(0, 8 + data.length);
  return out;
}

/** A well-formed IHDR claiming huge dimensions over an IDAT that cannot inflate. */
function fakePngWithClaimedDims(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    PNG_SIGNATURE,
    rawChunk("IHDR", ihdr),
    rawChunk("IDAT", Buffer.from([1, 2, 3, 4, 5])),
    rawChunk("IEND", Buffer.alloc(0)),
  ]);
}

const validPng = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });

/** Stage `bytes` the way receiveUpload would, without going through the wire. */
async function stage(root, bytes) {
  const { tmpPath } = await receiveUpload(req(bytes), { root });
  return tmpPath;
}

test("a decompression bomb that passes the byte cap fails the PIXEL cap", async () => {
  const root = store("ss-up-bomb-");
  const bomb = encodePng({ width: 600, height: 600, data: Buffer.alloc(600 * 600 * 4, 0) });
  assert.ok(bomb.length < 1024 * 1024, "it passes a byte cap comfortably");
  const tmpPath = await stage(root, bomb);
  assert.throws(
    () =>
      promoteUpload(root, {
        characterId: "goblin",
        tmpPath,
        label: "x",
        limits: { ...UPLOAD_LIMITS, maxPixels: 10_000 },
        now: NOW,
      }),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
  assert.equal(existsSync(tmpPath), false, "the staging file is removed on the over-pixel path");
});

test("the per-side cap binds independently of the pixel cap", async () => {
  const root = store("ss-up-dim-");
  const tmpPath = await stage(
    root,
    encodePng({ width: 64, height: 4, data: Buffer.alloc(64 * 4 * 4, 9) }),
  );
  assert.throws(
    () =>
      promoteUpload(root, {
        characterId: "goblin",
        tmpPath,
        limits: { ...UPLOAD_LIMITS, maxDim: 32 },
        now: NOW,
      }),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

// The control this pins is the ORDER, not the cap: a decoder that must never run proves the
// header was read first. Delete the IHDR pre-check and this test fails with BAD_IMAGE, while
// the bomb test above would still pass on the post-decode check alone.
test("the claimed dimensions are rejected BEFORE the decoder is ever called", async () => {
  const root = store("ss-up-order-");
  const tmpPath = await stage(root, fakePngWithClaimedDims(50_000, 50_000));
  let decodeCalls = 0;
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath, limits: { ...UPLOAD_LIMITS, maxPixels: 100 }, now: NOW },
        {
          decode: () => {
            decodeCalls += 1;
            throw new Error("decode must not run");
          },
        },
      ),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(decodeCalls, 0, "the decoder was called despite an over-cap header");
  assert.equal(existsSync(tmpPath), false);
});

test("a header that lies small is still caught by the decoded dimensions", async () => {
  const root = store("ss-up-liar-");
  const real = encodePng({ width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 3) });
  const tmpPath = await stage(root, real);
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath, limits: { ...UPLOAD_LIMITS, maxPixels: 100 }, now: NOW },
        // A decoder reporting the TRUE size while the header claimed something under the cap.
        { peek: () => ({ width: 1, height: 1 }) },
      ),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

test("a body that is not a PNG is refused honestly and its staging file cleared", async () => {
  const root = store("ss-up-jpeg-");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 7)]);
  const { tmpPath } = await receiveUpload(req(jpeg, { "content-type": "image/jpeg" }), { root });
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath, now: NOW }),
    (e) => e.code === "BAD_IMAGE" && /png/i.test(e.message),
  );
  assert.equal(existsSync(tmpPath), false);
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

test("a corrupt PNG is refused as BAD_IMAGE and its staging file cleared", async () => {
  const root = store("ss-up-corrupt-");
  const broken = Buffer.from(validPng);
  const idat = broken.indexOf("IDAT", 0, "latin1");
  assert.ok(idat > 0, "the fixture must contain an IDAT chunk");
  broken.fill(0, idat + 4, idat + 12); // clobber the zlib header inside IDAT
  const tmpPath = await stage(root, broken);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath, now: NOW }),
    (e) => e.code === "BAD_IMAGE",
  );
  assert.equal(existsSync(tmpPath), false);
});

test("the per-character reference cap is enforced and burns nothing", async () => {
  const root = store("ss-up-percap-");
  const limits = { ...UPLOAD_LIMITS, maxPerCharacter: 1 };
  promoteUpload(root, {
    characterId: "goblin",
    tmpPath: await stage(root, validPng),
    limits,
    now: NOW,
  });
  const second = await stage(root, validPng);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath: second, limits, now: NOW }),
    (e) => e.code === "REFERENCE_LIMIT",
  );
  assert.equal(readCharacter(root, "goblin").identity.references.length, 1);
  assert.equal(existsSync(second), false, "the staging file is cleared on the cap path");
});

test("a store rejection during promotion still clears the staging file", async () => {
  const root = store("ss-up-conflict-");
  const tmpPath = await stage(root, validPng);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath, ifMatchRev: 999, now: NOW }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.equal(existsSync(tmpPath), false);
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

test("promotion re-encodes: a trailing polyglot payload does not survive", async () => {
  const root = store("ss-up-polyglot-");
  const polyglot = Buffer.concat([validPng, Buffer.from("<?php system($_GET[0]); ?>")]);
  const tmpPath = await stage(root, polyglot);
  const out = promoteUpload(root, { characterId: "goblin", tmpPath, now: NOW });
  const stored = readFileSync(paths(root).imageFile(out.imageId, out.image.slug));
  assert.ok(!stored.includes("php"), "the appended payload survived re-encoding");
  assert.deepEqual({ w: decodePng(stored).width, h: decodePng(stored).height }, { w: 8, h: 8 });
});

test("a promoted upload is recorded as uploaded and not charged", async () => {
  const root = store("ss-up-record-");
  const out = promoteUpload(root, {
    characterId: "goblin",
    tmpPath: await stage(root, validPng),
    label: "front",
    now: NOW,
  });
  assert.equal(out.image.source, "uploaded");
  assert.deepEqual(out.image.billing, { status: "not-charged", usd: 0, basis: "none" });
  assert.equal(out.image.generation, null);
  assert.equal(out.image.displayName, "front");
  assert.equal(out.image.slug, "front");
  assert.deepEqual(readImage(root, out.imageId), out.image, "the record is in the collection");
  const [binding] = readCharacter(root, "goblin").identity.references;
  assert.deepEqual([binding.imageId, binding.label], [out.imageId, "front"]);
});

test("promotion goes through the store's allocator, never a hand-built path", async () => {
  const root = store("ss-up-alloc-");
  let seen = null;
  promoteUpload(
    root,
    { characterId: "goblin", tmpPath: await stage(root, validPng), now: NOW },
    {
      put: (r, o) => {
        seen = { r, o };
        return putImage(r, o);
      },
    },
  );
  assert.equal(seen.o.imageId, "i-001", "the id came from the allocator");
  assert.equal(seen.o.source, "uploaded");
  assert.ok(Buffer.isBuffer(seen.o.pngBytes));
  assert.equal(seen.o.tmpPath, undefined, "no filesystem path reaches the store");
});

test("every failure path leaves tmp/ empty", async () => {
  const root = store("ss-up-tmpclean-");
  const attempts = [
    async () => {
      const t = await stage(
        root,
        encodePng({ width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4) }),
      );
      promoteUpload(root, {
        characterId: "goblin",
        tmpPath: t,
        limits: { ...UPLOAD_LIMITS, maxDim: 8 },
        now: NOW,
      });
    },
    async () => {
      const t = await stage(root, fakePngWithClaimedDims(50_000, 50_000));
      promoteUpload(root, { characterId: "goblin", tmpPath: t, now: NOW });
    },
    async () => {
      const t = await stage(root, validPng);
      promoteUpload(root, { characterId: "goblin", tmpPath: t, ifMatchRev: 42, now: NOW });
    },
  ];
  for (const a of attempts) await assert.rejects(a);
  assert.deepEqual(tmpEntries(root), [], "a failure path left a staging file behind");
});
