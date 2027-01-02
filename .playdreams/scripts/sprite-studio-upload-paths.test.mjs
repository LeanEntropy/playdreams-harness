// Which staging paths promoteUpload will act on at all. Containment is not enough: a path
// inside the store still names sprite-set.json, a reference PNG or the session token, so the
// parent directory and the extension are pinned too - and a REFUSED path is never unlinked.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore, readCharacter } from "./sprite-studio-store-core.mjs";
import { promoteUpload, receiveUpload, UPLOAD_LIMITS } from "./sprite-studio-upload.mjs";

const NOW = () => "2026-09-09T10:00:00.000Z";

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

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

const validPng = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });

/** Stage `bytes` the way receiveUpload would, without going through the wire. */
async function stage(root, bytes) {
  const { tmpPath } = await receiveUpload(req(bytes), { root });
  return tmpPath;
}

test("a staging path outside the store is refused and nothing outside is read", async () => {
  const root = store("ss-up-escape-");
  const outside = join(makeTempDir("ss-up-outside-"), "secret.png");
  writeFileSync(outside, validPng);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath: outside, now: NOW }),
    (e) => e.code === "PATH_ESCAPE" || e.code === "BAD_UPLOAD_PATH",
  );
  assert.equal(existsSync(outside), true, "a refused path must not be deleted");
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
});

test("a path INSIDE the store but outside tmp/ is refused", async () => {
  const root = store("ss-up-instore-");
  const inside = paths(root).imageFile("i-001", "");
  mkdirSync(dirname(inside), { recursive: true });
  writeFileSync(inside, validPng);
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath: inside, now: NOW }),
    (e) => e.code === "BAD_UPLOAD_PATH",
  );
  assert.equal(existsSync(inside), true, "a refused path must not be deleted");
});

test("a traversal staging path is refused", async () => {
  const root = store("ss-up-traverse-");
  const evil = join(paths(root).tmp, "..", "goblin", "sprite-set.json");
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath: evil, now: NOW }),
    (e) => e.code === "BAD_UPLOAD_PATH",
  );
  assert.ok(existsSync(paths(root).spriteSet("goblin")), "the traversal target survives");
});

test("an absent staging file is refused as BAD_IMAGE without leaking the path", async () => {
  const root = store("ss-up-gone-");
  const ghost = join(paths(root).tmp, "00000000-0000-4000-8000-000000000000.part");
  assert.throws(
    () => promoteUpload(root, { characterId: "goblin", tmpPath: ghost, now: NOW }),
    (e) => e.code === "BAD_IMAGE" && !e.message.includes(root) && !e.message.includes(".part"),
  );
});

test("no promotion rejection leaks the store root or the staging file name", async () => {
  const root = store("ss-up-noleak-");
  const messages = [];
  const collect = (fn) => {
    try {
      fn();
    } catch (e) {
      messages.push(`${e.message}`);
    }
  };
  const bomb = await stage(
    root,
    encodePng({ width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4) }),
  );
  collect(() =>
    promoteUpload(root, {
      characterId: "goblin",
      tmpPath: bomb,
      limits: { ...UPLOAD_LIMITS, maxPixels: 4 },
      now: NOW,
    }),
  );
  const jpeg = await receiveUpload(
    req(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 7)]), {
      "content-type": "image/jpeg",
    }),
    { root },
  );
  collect(() => promoteUpload(root, { characterId: "goblin", tmpPath: jpeg.tmpPath, now: NOW }));
  collect(() =>
    promoteUpload(root, { characterId: "goblin", tmpPath: join(root, "..", "x.png"), now: NOW }),
  );
  assert.equal(messages.length, 3);
  for (const m of messages) {
    assert.ok(!m.includes(root), `leaks the store root: ${m}`);
    assert.ok(!m.includes(".part"), `leaks the staging file: ${m}`);
  }
});
