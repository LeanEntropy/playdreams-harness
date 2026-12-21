// Shared fixtures for the media-handler suites. Kept out of the .test.mjs files so the
// traversal suite can reuse them without importing (and therefore re-registering) the other
// suite's tests.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { encodePng } from "../png-codec.mjs";
import { TOKEN_HEADER } from "../sprite-studio-auth.mjs";
import { allocateImageIds, putImage } from "../sprite-studio-collection.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { bindReference } from "../sprite-studio-references.mjs";
import { createCharacter, initStore } from "../sprite-studio-store-core.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const PORT = 4178;
export const TOKEN = "t".repeat(64);
const NOW = () => "2026-09-09T10:00:00.000Z";

/**
 * A store on disk with one character carrying one bound reference. The reference is created the
 * CURRENT way — a collection image is allocated, its bytes are committed, and the subject binds
 * that image id — so the media resolver serves the bytes exactly as it does in production.
 */
export function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  const {
    imageIds: [imageId],
  } = allocateImageIds(root, 1, { now: NOW });
  putImage(root, {
    imageId,
    pngBytes: encodePng({ width: 4, height: 4, data: Buffer.alloc(64, 128) }),
    slug: "a",
    displayName: "a",
    source: "uploaded",
    billing: {},
    w: 4,
    h: 4,
    now: NOW,
  });
  bindReference(root, "goblin", { imageId, label: "a", makePrimary: true, now: NOW });
  return root;
}

export function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(code, headers) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(b) {
      this.body = b;
    },
  };
}

/** A fully authorised read — every attack case differs from this in exactly one way. */
export const get = (url) => ({
  method: "GET",
  url,
  headers: { host: `127.0.0.1:${PORT}`, [TOKEN_HEADER]: TOKEN },
});

export const ctx = (root) => ({ root, port: PORT, token: TOKEN });
