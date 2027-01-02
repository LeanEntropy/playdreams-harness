// .playdreams/cloudflare/companion-auth-worker/mime.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { contentTypeFor } from "./src/mime.mjs";

test("contentTypeFor maps known extensions and falls back to octet-stream", () => {
  assert.equal(contentTypeFor("maj/.playdreams/var/companion/index.html"), "text/html; charset=utf-8");
  assert.equal(contentTypeFor("maj/art/hero.PNG"), "image/png");
  assert.equal(contentTypeFor("maj/.export/web/index.wasm"), "application/wasm");
  assert.equal(contentTypeFor("maj/x.unknownext"), "application/octet-stream");
});

test("contentTypeFor maps .mjs to a JS content-type (client ES module import)", () => {
  assert.equal(contentTypeFor("maj/.playdreams/var/companion/assets/companion-reply-queue.mjs"), "text/javascript; charset=utf-8");
});
