import assert from "node:assert/strict";
import { test } from "node:test";
import { PayloadError, validatePayload } from "./overlay-payload.mjs";

const textLayer = (over = {}) => ({
  text_template: "{{line}}",
  variables: [{ key: "line", value: "EPA-estimated 310 mi." }],
  font_family: "Inter",
  size: 34,
  bbox: [{ x: 86, y: 1560, w: 908, h: 120 }],
  canvas_width: 1080,
  canvas_height: 1920,
  ...over,
});

test("a text layer gets its defaults and keeps its fields", () => {
  const { kind, data } = validatePayload(textLayer());
  assert.equal(kind, "text");
  assert.equal(data.font_weight, 400);
  assert.equal(data.overflow, "wrap");
  assert.equal(data.color, "#000000");
  assert.deepEqual(data.bbox, [{ x: 86, y: 1560, w: 908, h: 120 }]);
});

test("exactly one template kind and exactly one font source", () => {
  assert.throws(() => validatePayload({ ...textLayer(), html_template: "<b>x</b>" }), PayloadError);
  const twoFonts = textLayer({ font_url: "https://x/f.ttf" });
  assert.throws(() => validatePayload(twoFonts), /exactly one of font_family/);
  assert.throws(() => validatePayload(textLayer({ font_family: undefined })), /exactly one/);
  const badPath = textLayer({ font_family: undefined, font_path: "f.png" });
  assert.throws(() => validatePayload(badPath), /font_path/);
});

test("the bbox must fit the canvas and values must be in range", () => {
  const wide = textLayer({ bbox: [{ x: 1000, y: 0, w: 200, h: 10 }] });
  assert.throws(() => validatePayload(wide), /does not fit/);
  assert.throws(() => validatePayload(textLayer({ size: 3 })), /size/);
  assert.throws(() => validatePayload(textLayer({ color: "red" })), /color/);
  assert.throws(() => validatePayload(textLayer({ font_weight: 450 })), /font_weight/);
});

test("a rich layer validates its scale and url prefixes", () => {
  const rich = {
    html_template: "<h1>{{t}}</h1>",
    variables: [{ key: "t", value: "x" }],
    canvas_width: 10,
    canvas_height: 10,
  };
  assert.equal(validatePayload(rich).data.device_scale_factor, 1);
  assert.throws(() => validatePayload({ ...rich, device_scale_factor: 5 }), /device_scale_factor/);
  assert.throws(() => validatePayload({ ...rich, allowed_url_prefixes: ["http://x/"] }), /https/);
  assert.throws(() => validatePayload({ ...rich, allowed_url_prefixes: ["https://a@b/"] }), /@/);
});

test("variables must be strings, booleans, lists or objects; unpaired surrogates fail", () => {
  const num = textLayer({ variables: [{ key: "line", value: 3 }] });
  assert.throws(() => validatePayload(num), /stringify numbers/);
  const lone = textLayer({ variables: [{ key: "line", value: "\ud800" }] });
  assert.throws(() => validatePayload(lone), /surrogate/);
  const noKey = textLayer({ variables: [{ key: "", value: "x" }] });
  assert.throws(() => validatePayload(noKey), /non-empty string key/);
});
