import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng, encodePng } from "./png-codec.mjs";
import { embedTextChunk, readTextChunks, stableJson } from "./png-text-chunk.mjs";

const tiny = () =>
  encodePng({ width: 2, height: 1, data: Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]) });

test("a payload with non-ASCII text round-trips and the PNG still decodes", () => {
  const payload = { variables: [{ key: "t", value: "Café 🎉 日本" }], canvas_width: 2 };
  const out = embedTextChunk(tiny(), "playdreams-text-overlay:payload", payload);
  const [chunk] = readTextChunks(out);
  assert.equal(chunk.keyword, "playdreams-text-overlay:payload");
  assert.deepEqual(JSON.parse(chunk.text), payload);
  assert.ok(/^[\x20-\x7e]*$/.test(chunk.text), "tEXt value is pure printable ASCII");
  assert.equal(decodePng(out).width, 2);
});

test("stableJson sorts keys so the same payload always yields the same bytes", () => {
  assert.equal(stableJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  const a = embedTextChunk(tiny(), "k", { b: 1, a: 2 });
  const b = embedTextChunk(tiny(), "k", { a: 2, b: 1 });
  assert.ok(a.equals(b));
});

test("not a PNG, or a bad keyword, is refused", () => {
  assert.throws(() => embedTextChunk(Buffer.from("nope"), "k", {}), /not a PNG/);
  assert.throws(() => embedTextChunk(tiny(), "", {}), /keyword/);
});
