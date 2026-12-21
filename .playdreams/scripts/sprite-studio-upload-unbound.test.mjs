// An upload with no subject, and the order an upload with one is stored and bound in. Split from
// sprite-studio-upload-promote.test.mjs, which is at the 300-line cap.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { putImage, readImage } from "./sprite-studio-collection.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore, readCharacter } from "./sprite-studio-store-core.mjs";
import { promoteUpload, receiveUpload, UPLOAD_LIMITS } from "./sprite-studio-upload.mjs";

const NOW = () => "2026-09-09T10:00:00.000Z";
const validPng = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

async function stage(root, bytes) {
  const stream = Readable.from([bytes]);
  stream.headers = { "content-type": "image/png", "content-length": String(bytes.length) };
  stream.method = "POST";
  return (await receiveUpload(stream, { root })).tmpPath;
}

test("with NO characterId the upload is stored unbound, and no per-subject cap applies", async () => {
  const root = store("ss-up-unbound-");
  const limits = { ...UPLOAD_LIMITS, maxPerCharacter: 0 };
  const out = promoteUpload(root, { tmpPath: await stage(root, validPng), limits, now: NOW });
  assert.equal(out.bound, null);
  assert.equal(readImage(root, out.imageId).source, "uploaded");
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

test("with a characterId the per-subject cap counts that subject's BINDINGS", async () => {
  const root = store("ss-up-bindcap-");
  const limits = { ...UPLOAD_LIMITS, maxPerCharacter: 1 };
  // An unbound image in the collection is not one of goblin's references.
  promoteUpload(root, { tmpPath: await stage(root, validPng), limits, now: NOW });
  const out = promoteUpload(root, {
    characterId: "goblin",
    tmpPath: await stage(root, validPng),
    limits,
    now: NOW,
  });
  assert.equal(out.bound, "goblin");
  const third = await stage(root, validPng);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath: third, limits, now: NOW }),
    (e) => e.code === "REFERENCE_LIMIT",
  );
});

test("the upload is stored FIRST and bound SECOND: a refused bind leaves an unbound image", async () => {
  const root = store("ss-up-order-bind-");
  const seen = [];
  const tmpPath = await stage(root, validPng);
  assert.throws(
    () =>
      promoteUpload(
        root,
        { characterId: "goblin", tmpPath, ifMatchRev: 999, now: NOW },
        {
          put: (r, o) => {
            seen.push("put");
            return putImage(r, o);
          },
          bind: () => {
            seen.push("bind");
            throw Object.assign(new Error("conflict"), { code: "REVISION_CONFLICT" });
          },
        },
      ),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.deepEqual(seen, ["put", "bind"]);
  assert.equal(readImage(root, "i-001").source, "uploaded", "the stored image stands, unbound");
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});
