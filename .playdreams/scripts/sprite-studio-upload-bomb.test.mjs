// The two payload shapes that defeated the first version of this handler. Both are the brief's
// named threat - "a small PNG that decodes to an enormous bitmap" - and both got past a suite
// that was green, because every fixture built its input the way the code expected to receive it.
// These build it the way an attacker would: one structural detail violated each time.
//
//   C1  a 13-byte chunk placed BEFORE IHDR. The pre-check read IHDR at a fixed offset 12; the
//       decoder found it anywhere. The decoy made the pre-check see "nothing claimed" and fall
//       through to the full decode it existed to prevent (51ms -> 3883ms, 488MB).
//   C2  an IDAT that inflates far past the image its own IHDR declares. A 1x1 header passed every
//       dimension and pixel cap, and the unbounded inflate behind it was ACCEPTED and promoted
//       (1.6MB on the wire, 1.6GB allocated).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import zlib from "node:zlib";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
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

function req(buf) {
  const stream = Readable.from([buf]);
  stream.headers = { "content-type": "image/png", "content-length": String(buf.length) };
  stream.method = "POST";
  return stream;
}

function rawChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(0, 8 + data.length); // this codec does not verify CRCs
  return out;
}

function ihdrChunk(width, height) {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(width, 0);
  d.writeUInt32BE(height, 4);
  d[8] = 8; // bit depth
  d[9] = 6; // colorType RGBA
  return rawChunk("IHDR", d);
}

/**
 * A PNG whose IHDR claims `width` x `height` over an IDAT that really inflates to `rawBytes`.
 * `decoy` prepends a 13-byte tEXt chunk before IHDR - the C1 payload.
 */
function craftedPng(width, height, rawBytes, { decoy = false } = {}) {
  const parts = [PNG_SIGNATURE];
  if (decoy) parts.push(rawChunk("tEXt", Buffer.from("a")));
  parts.push(
    ihdrChunk(width, height),
    rawChunk("IDAT", zlib.deflateSync(Buffer.alloc(rawBytes, 0), { level: 9 })),
    rawChunk("IEND", Buffer.alloc(0)),
  );
  return Buffer.concat(parts);
}

const stage = async (root, bytes) => (await receiveUpload(req(bytes), { root })).tmpPath;

// C1. The decoy is the whole test: with IHDR at offset 12 this same payload is refused with the
// decoder untouched, which is why the original suite passed. `decode` counts calls rather than
// timing the run, so the assertion is on the ORDER and not on a machine-dependent duration.
test("a decoy chunk before IHDR cannot bypass the header pre-check", async () => {
  const root = store("ss-up-decoy-");
  const payload = craftedPng(8000, 8000, 4096, { decoy: true });
  let decodeCalls = 0;
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath: undefined, now: NOW },
        {
          decode: () => {
            decodeCalls += 1;
            throw new Error("decode must not run");
          },
        },
      ),
    (e) => e.code === "BAD_UPLOAD_PATH",
    "guard: an absent path must be refused before anything else",
  );
  const tmpPath = await stage(root, payload);
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath, now: NOW },
        {
          decode: () => {
            decodeCalls += 1;
            throw new Error("decode must not run");
          },
        },
      ),
    // Refused for its structure, before any dimension arithmetic: a PNG whose first chunk is not
    // IHDR is malformed, and refusing it is what keeps the pre-check and the decoder in step.
    (e) => e.code === "BAD_IMAGE" && /IHDR/.test(e.message),
  );
  assert.equal(decodeCalls, 0, "the decoy reached the decoder");
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

// The same payload WITHOUT the decoy must still be refused on its declared size - proof the decoy
// test above is testing the decoy and not simply a cap that rejects everything.
test("the same oversized payload without a decoy is refused on its declared dimensions", async () => {
  const root = store("ss-up-nodecoy-");
  const tmpPath = await stage(root, craftedPng(8000, 8000, 4096));
  let decodeCalls = 0;
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath, now: NOW },
        {
          decode: () => {
            decodeCalls += 1;
            throw new Error("decode must not run");
          },
        },
      ),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(decodeCalls, 0);
});

// C2. The dimensions are legal and tiny, so no dimension or pixel cap can refuse this - only a
// bound on the inflate itself can. 64MB of zeros deflates to ~64KB, well under maxBytes.
test("an IDAT that inflates far past its declared image is refused, not promoted", async () => {
  const root = store("ss-up-zbomb-");
  const bomb = craftedPng(1, 1, 64 * 1024 * 1024);
  assert.ok(bomb.length < 1024 * 1024, `it passes the byte cap comfortably (${bomb.length}B)`);
  const tmpPath = await stage(root, bomb);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath, now: NOW }),
    (e) => e.code === "BAD_IMAGE",
  );
  assert.equal(
    readCharacter(root, "goblin").identity.references.length,
    0,
    "the zlib bomb was promoted into the store",
  );
});

// A 1x1 image whose IDAT inflates to exactly the 5 bytes a 1x1 RGBA row needs must still decode:
// the bound has to be the declared image's real size, not an arbitrary small number.
test("a legitimate image at the bound still decodes and promotes", async () => {
  const root = store("ss-up-atbound-");
  const tmpPath = await stage(root, craftedPng(1, 1, 1 * (1 * 4 + 1)));
  const out = promoteUpload(root, { characterId: "goblin", tmpPath, now: NOW });
  assert.equal(out.imageId, "i-001");
  assert.equal(readImage(root, out.imageId).w, 1);
  assert.equal(readCharacter(root, "goblin").identity.references[0].imageId, out.imageId);
});

test("a bomb behind a large-but-legal header is still refused by the pixel cap first", async () => {
  const root = store("ss-up-both-");
  const tmpPath = await stage(root, craftedPng(2000, 2000, 64 * 1024 * 1024));
  assert.throws(
    () =>
      promoteUpload(root, {
        characterId: "goblin",
        tmpPath,
        limits: { ...UPLOAD_LIMITS, maxPixels: 10_000 },
        now: NOW,
      }),
    (e) => e.code === "IMAGE_TOO_LARGE",
  );
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

// N4: a SHORT IHDR let the fixed-offset peek read eight bytes that ran past the IHDR body into the
// next chunk's header, so the cap was compared against a number from the wrong field.
test("a short IHDR chunk is refused rather than read past", async () => {
  const root = store("ss-up-shortihdr-");
  const shortIhdr = rawChunk("IHDR", Buffer.alloc(5));
  const payload = Buffer.concat([
    PNG_SIGNATURE,
    shortIhdr,
    rawChunk("IDAT", zlib.deflateSync(Buffer.alloc(64, 0))),
    rawChunk("IEND", Buffer.alloc(0)),
  ]);
  const tmpPath = await stage(root, payload);
  let decodeCalls = 0;
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath, now: NOW },
        {
          decode: () => {
            decodeCalls += 1;
            throw new Error("decode must not run");
          },
        },
      ),
    (e) => e.code === "BAD_IMAGE" && /13 bytes/.test(e.message),
  );
  assert.equal(decodeCalls, 0);
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

// N2: the wire accepts image/jpeg by design, so its refusal must be a sentence about the upload,
// not the decoder's internal "png: bad signature (not a PNG)" reaching an HTTP body.
test("a jpeg is refused by name, without the codec's internal message", async () => {
  const root = store("ss-up-jpegname-");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 7)]);
  const r = Readable.from([jpeg]);
  r.headers = { "content-type": "image/jpeg", "content-length": String(jpeg.length) };
  r.method = "POST";
  const { tmpPath } = await receiveUpload(r, { root });
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath, now: NOW }),
    (e) =>
      e.code === "BAD_IMAGE" &&
      /only a PNG upload can be stored/.test(e.message) &&
      !/bad signature/.test(e.message),
  );
});
