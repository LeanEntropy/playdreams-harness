// The declared caps, the magic-byte sniffer and the rate limiter - the pure half of the upload
// surface, testable without a store or a socket. The streaming handler's own negative cases are
// in sprite-studio-upload.test.mjs; promotion's are in sprite-studio-upload-promote.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodePng } from "./png-codec.mjs";
import {
  limitsFromEnv,
  rateLimiter,
  sniffImage,
  UPLOAD_LIMITS,
  UPLOAD_TIMEOUTS,
} from "./sprite-studio-upload.mjs";

const validPng = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });

test("the documented limits, and the env keys that override them", () => {
  assert.deepEqual(UPLOAD_LIMITS, {
    maxBytes: 8 * 1024 * 1024,
    maxDim: 4096,
    maxPixels: 16_777_216,
    maxPerHour: 60,
    maxPerCharacter: 200,
  });
  const l = limitsFromEnv({
    SPRITE_STUDIO_MAX_UPLOAD_BYTES: "1024",
    SPRITE_STUDIO_MAX_UPLOADS_PER_HOUR: "3",
  });
  assert.equal(l.maxBytes, 1024);
  assert.equal(l.maxPerHour, 3);
});

test("limitsFromEnv refuses a junk, fractional, negative or over-ceiling override", () => {
  const cases = ["", "abc", "-1", "0", "1.5", "1e9", "0x400", String(2 ** 40)];
  for (const v of cases)
    assert.equal(
      limitsFromEnv({ SPRITE_STUDIO_MAX_UPLOAD_BYTES: v }).maxBytes,
      UPLOAD_LIMITS.maxBytes,
      `"${v}" must not widen the byte cap`,
    );
});

test("magic bytes are checked independently of the header", () => {
  assert.equal(sniffImage(validPng), "png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0x00])), "jpeg");
  assert.equal(sniffImage(Buffer.from("GIF89a")), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  assert.equal(sniffImage("not a buffer"), null);
});

test("the default timeouts are finite", () => {
  assert.ok(Number.isInteger(UPLOAD_TIMEOUTS.idleMs) && UPLOAD_TIMEOUTS.idleMs > 0);
  assert.ok(Number.isInteger(UPLOAD_TIMEOUTS.totalMs) && UPLOAD_TIMEOUTS.totalMs > 0);
});

test("uploads are rate-limited per hour", () => {
  const limiter = rateLimiter({ ...UPLOAD_LIMITS, maxPerHour: 2 });
  limiter.check("goblin", 0);
  limiter.check("goblin", 1_000);
  assert.throws(
    () => limiter.check("goblin", 2_000),
    (e) => e.code === "RATE_LIMITED",
  );
  limiter.check("goblin", 3_600_001, "the window rolled over");
});

test("the rate limit is per character, and its bookkeeping does not grow without bound", () => {
  const limiter = rateLimiter({ ...UPLOAD_LIMITS, maxPerHour: 1 });
  limiter.check("goblin", 0);
  assert.throws(
    () => limiter.check("goblin", 10),
    (e) => e.code === "RATE_LIMITED",
  );
  limiter.check("orc", 10, "a different character has its own window");
  assert.equal(limiter.size(), 2);
  // Every window has rolled over: the keys must be swept, not retained forever.
  limiter.check("troll", 7_200_000);
  assert.equal(limiter.size(), 1, "expired characters are dropped from the map");
});

test("a rate-limit rejection names the limit, not the caller's identity or a path", () => {
  const limiter = rateLimiter({ ...UPLOAD_LIMITS, maxPerHour: 1 });
  limiter.check("goblin", 0);
  assert.throws(
    () => limiter.check("goblin", 10),
    (e) => e.code === "RATE_LIMITED" && !e.message.includes("goblin"),
  );
});
